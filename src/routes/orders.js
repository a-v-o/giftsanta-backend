import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { authenticate } from "../auth.js";
import { AppError, conflict, notFound } from "../errors.js";
import { idParamSchema, orderSchema, orderStatusSchema, parse } from "../validation.js";

const checkoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

function platformFeePercent() {
  const percent = Number(process.env.PLATFORM_FEE_PERCENT ?? 10);
  if (!Number.isFinite(percent) || percent < 0 || percent > 50) {
    throw new Error("PLATFORM_FEE_PERCENT must be between 0 and 50");
  }
  return percent;
}

async function withTransaction(pool, action) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Failed to roll back gift order transaction", rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}

async function releaseReservation(pool, orderId, status) {
  await withTransaction(pool, async client => {
    const { rows } = await client.query(
      `UPDATE gift_orders SET status = $2, updated_at = now()
       WHERE id = $1 AND status = 'pending_payment'
       RETURNING product_id, quantity`,
      [orderId, status],
    );
    if (rows[0]) {
      await client.query(
        `UPDATE products
         SET reserved_quantity = GREATEST(0, reserved_quantity - $2)
         WHERE id = $1`,
        [rows[0].product_id, rows[0].quantity],
      );
    }
  });
}

async function sendOrderNotifications(emailService, order) {
  const results = await Promise.allSettled([
    emailService.sendOrderConfirmation({
      to: order.buyer_email,
      buyerName: order.buyer_name,
      productName: order.product_name,
      quantity: order.quantity,
      totalAmount: order.total_amount_kobo / 100,
    }),
    emailService.sendMerchantOrder({
      to: order.merchant_email,
      merchantName: order.business_name,
      buyerName: order.buyer_name,
      productName: order.product_name,
      quantity: order.quantity,
      recipientName: order.recipient_name,
      recipientEmail: order.recipient_email,
      deliveryAddress: order.delivery_address,
      deliveryNote: order.delivery_note,
    }),
  ]);
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      console.error("Could not send paid order notification", {
        orderId: order.id,
        recipient: index === 0 ? "buyer" : "merchant",
        code: result.reason?.code ?? "EMAIL_DELIVERY_FAILED",
      });
    }
  });
}

export async function confirmPaystackOrder(pool, paystack, emailService, reference, expectedOrderId) {
  const transaction = await paystack.verifyTransaction(reference);
  if (
    transaction.status !== "success" ||
    transaction.reference !== reference ||
    transaction.currency !== "NGN" ||
    !Number.isSafeInteger(Number(transaction.amount))
  ) {
    throw conflict("Payment has not been confirmed yet.", "PAYMENT_NOT_CONFIRMED");
  }
  if (expectedOrderId && transaction.metadata?.order_id !== expectedOrderId) {
    throw new AppError(400, "PAYMENT_REFERENCE_MISMATCH", "Payment reference does not match this order.");
  }

  const result = await withTransaction(pool, async client => {
    const { rows } = await client.query(
      `SELECT orders.*, product.name AS product_name, merchant.business_name,
              buyer.name AS buyer_name, buyer.email AS buyer_email,
              merchant_user.email AS merchant_email
       FROM gift_orders orders
       JOIN products product ON product.id = orders.product_id
       JOIN merchant_accounts merchant ON merchant.id = orders.merchant_id
       JOIN users buyer ON buyer.id = orders.buyer_user_id
       JOIN users merchant_user ON merchant_user.id = merchant.user_id
       WHERE orders.payment_reference = $1
       FOR UPDATE OF orders`,
      [reference],
    );
    const order = rows[0];
    if (!order) {
      throw notFound("Gift order not found.");
    }
    if (expectedOrderId && order.id !== expectedOrderId) {
      throw new AppError(400, "PAYMENT_REFERENCE_MISMATCH", "Payment reference does not match this order.");
    }
    if (transaction.metadata?.order_id !== order.id) {
      throw new AppError(400, "PAYMENT_REFERENCE_MISMATCH", "Payment metadata does not match this order.");
    }
    if (Number(order.total_amount_kobo) !== Number(transaction.amount)) {
      throw new AppError(400, "PAYMENT_AMOUNT_MISMATCH", "The confirmed payment amount does not match this order.");
    }
    if (order.status !== "pending_payment") {
      return { status: order.status, notificationOrder: null };
    }
    if (new Date(order.expires_at) <= new Date()) {
      await client.query(
        "UPDATE products SET reserved_quantity = GREATEST(0, reserved_quantity - $2) WHERE id = $1",
        [order.product_id, order.quantity],
      );
      await client.query(
        "UPDATE gift_orders SET status = 'refund_required', updated_at = now() WHERE id = $1",
        [order.id],
      );
      return { status: "refund_required", notificationOrder: null };
    }

    const { rows: products } = await client.query(
      `UPDATE products
       SET stock_quantity = stock_quantity - $2,
           reserved_quantity = reserved_quantity - $2
       WHERE id = $1 AND stock_quantity >= $2 AND reserved_quantity >= $2
       RETURNING id`,
      [order.product_id, order.quantity],
    );
    if (!products[0]) {
      throw new AppError(500, "ORDER_STOCK_RESERVATION_INVALID", "Paid order inventory reservation could not be completed.");
    }
    await client.query(
      "UPDATE gift_orders SET status = 'paid', updated_at = now() WHERE id = $1",
      [order.id],
    );
    return { status: "paid", notificationOrder: order };
  });

  if (result.notificationOrder) {
    await sendOrderNotifications(emailService, result.notificationOrder);
  }
  return { status: result.status };
}

export function createOrdersRouter(pool, secret, paystack, emailService) {
  const router = Router();
  router.use(authenticate(pool, secret));

  router.post("/", checkoutLimiter, async (request, response) => {
    const input = parse(orderSchema, request.body);
    const feePercent = platformFeePercent();
    const order = await withTransaction(pool, async client => {
      const { rows: products } = await client.query(
        `SELECT product.id, product.name, product.price, product.stock_quantity,
                product.reserved_quantity, merchant.id AS merchant_id,
                merchant.paystack_subaccount_code, merchant.user_id AS merchant_user_id
         FROM products product
         JOIN merchant_accounts merchant ON merchant.id = product.merchant_id
         WHERE product.id = $1 AND merchant.status = 'approved'
         FOR UPDATE OF product`,
        [input.productId],
      );
      const product = products[0];
      if (!product) {
        throw notFound("This product is no longer available.");
      }
      if (product.merchant_user_id === request.user.id) {
        throw conflict("You cannot purchase your own product.", "OWN_PRODUCT_PURCHASE");
      }

      const { rows: expired } = await client.query(
        `UPDATE gift_orders
         SET status = 'expired', updated_at = now()
         WHERE product_id = $1 AND status = 'pending_payment' AND expires_at <= now()
         RETURNING quantity`,
        [product.id],
      );
      const expiredQuantity = expired.reduce((sum, item) => sum + item.quantity, 0);
      if (expiredQuantity) {
        const { rows } = await client.query(
          `UPDATE products
           SET reserved_quantity = GREATEST(0, reserved_quantity - $2)
           WHERE id = $1
           RETURNING stock_quantity, reserved_quantity`,
          [product.id, expiredQuantity],
        );
        product.stock_quantity = rows[0].stock_quantity;
        product.reserved_quantity = rows[0].reserved_quantity;
      }
      if (product.stock_quantity - product.reserved_quantity < input.quantity) {
        throw conflict("There is not enough stock available for this quantity.", "INSUFFICIENT_STOCK");
      }

      const amountKobo = product.price * input.quantity * 100;
      const feeKobo = Math.round(amountKobo * feePercent / 100);
      if (!Number.isSafeInteger(amountKobo) || !Number.isSafeInteger(feeKobo)) {
        throw new AppError(400, "ORDER_AMOUNT_TOO_LARGE", "This order total is too large to process.");
      }
      const id = randomUUID();
      const reference = `gift_${id.replace(/-/g, "")}`;
      await client.query(
        "UPDATE products SET reserved_quantity = reserved_quantity + $2 WHERE id = $1",
        [product.id, input.quantity],
      );
      const { rows } = await client.query(
        `INSERT INTO gift_orders
           (id, buyer_user_id, merchant_id, product_id, quantity, unit_price,
            total_amount_kobo, platform_fee_kobo, recipient_name, recipient_email,
            delivery_address, delivery_note, payment_reference)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id, payment_reference, total_amount_kobo, expires_at`,
        [
          id,
          request.user.id,
          product.merchant_id,
          product.id,
          input.quantity,
          product.price,
          amountKobo,
          feeKobo,
          input.recipientName,
          input.recipientEmail,
          input.deliveryAddress,
          input.deliveryNote,
          reference,
        ],
      );
      return { ...rows[0], subaccountCode: product.paystack_subaccount_code };
    });

    try {
      const checkout = await paystack.initializeTransaction({
        email: request.user.email,
        amountKobo: Number(order.total_amount_kobo),
        reference: order.payment_reference,
        subaccountCode: order.subaccountCode,
        callbackUrl: process.env.APP_URL,
        orderId: order.id,
      });
      if (!checkout.authorization_url) {
        throw new AppError(502, "PAYMENT_PROVIDER_ERROR", "The payment provider did not return a checkout link.");
      }
      await pool.query(
        "UPDATE gift_orders SET payment_url = $2 WHERE id = $1",
        [order.id, checkout.authorization_url],
      );
      response.status(201).json({
        order: {
          id: order.id,
          reference: order.payment_reference,
          amountKobo: Number(order.total_amount_kobo),
          expiresAt: order.expires_at,
          checkoutUrl: checkout.authorization_url,
        },
      });
    } catch (error) {
      await releaseReservation(pool, order.id, "failed");
      throw error;
    }
  });

  router.get("/mine", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT orders.id, orders.quantity, orders.total_amount_kobo, orders.status,
              orders.created_at, orders.updated_at, orders.recipient_name,
              product.name AS product_name, merchant.business_name
       FROM gift_orders orders
       JOIN products product ON product.id = orders.product_id
       JOIN merchant_accounts merchant ON merchant.id = orders.merchant_id
       WHERE orders.buyer_user_id = $1
       ORDER BY orders.created_at DESC
       LIMIT 100`,
      [request.user.id],
    );
    response.json({ orders: rows });
  });

  router.get("/merchant", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT orders.id, orders.quantity, orders.total_amount_kobo, orders.status,
              orders.created_at, orders.recipient_name, orders.recipient_email,
              orders.delivery_address, orders.delivery_note,
              product.name AS product_name, buyer.name AS buyer_name
       FROM gift_orders orders
       JOIN products product ON product.id = orders.product_id
       JOIN users buyer ON buyer.id = orders.buyer_user_id
       JOIN merchant_accounts merchant ON merchant.id = orders.merchant_id
       WHERE merchant.user_id = $1 AND orders.status IN ('paid', 'processing', 'shipped', 'delivered')
       ORDER BY orders.created_at DESC
       LIMIT 100`,
      [request.user.id],
    );
    response.json({ orders: rows });
  });

  router.get("/:id", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const { rows } = await pool.query(
      `SELECT orders.id, orders.quantity, orders.unit_price, orders.total_amount_kobo,
              orders.status, orders.created_at, orders.updated_at, orders.recipient_name,
              orders.recipient_email, orders.delivery_address, orders.delivery_note,
              product.name AS product_name, merchant.business_name
       FROM gift_orders orders
       JOIN products product ON product.id = orders.product_id
       JOIN merchant_accounts merchant ON merchant.id = orders.merchant_id
       WHERE orders.id = $1
         AND (orders.buyer_user_id = $2 OR merchant.user_id = $2)`,
      [id, request.user.id],
    );
    if (!rows[0]) {
      throw notFound("Gift order not found.");
    }
    response.json({ order: rows[0] });
  });

  router.post("/:id/verify", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const { rows } = await pool.query(
      "SELECT payment_reference FROM gift_orders WHERE id = $1 AND buyer_user_id = $2",
      [id, request.user.id],
    );
    if (!rows[0]) {
      throw notFound("Gift order not found.");
    }
    const result = await confirmPaystackOrder(
      pool,
      paystack,
      emailService,
      rows[0].payment_reference,
      id,
    );
    response.json({ order: { id, status: result.status } });
  });

  router.patch("/merchant/:id/status", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const input = parse(orderStatusSchema, request.body);
    const allowedFrom = {
      processing: "paid",
      shipped: "processing",
      delivered: "shipped",
    };
    const { rows } = await pool.query(
      `UPDATE gift_orders orders
       SET status = $3, updated_at = now()
       FROM merchant_accounts merchant
       WHERE orders.id = $1 AND merchant.user_id = $2
         AND orders.merchant_id = merchant.id AND orders.status = $4
       RETURNING orders.id, orders.status, orders.updated_at`,
      [id, request.user.id, input.status, allowedFrom[input.status]],
    );
    if (!rows[0]) {
      throw conflict("This order cannot be moved to that status.", "INVALID_ORDER_STATUS_TRANSITION");
    }
    response.json({ order: rows[0] });
  });

  return router;
}

export function createPaystackWebhookRouter(pool, paystack, emailService) {
  const router = Router();
  router.post("/paystack-webhook", async (request, response) => {
    const secretKey = process.env.PAYSTACK_SECRET_KEY;
    const signature = request.get("x-paystack-signature");
    if (!secretKey || !Buffer.isBuffer(request.rawBody) || !signature) {
      throw new AppError(401, "INVALID_WEBHOOK_SIGNATURE", "Webhook signature is invalid.");
    }
    const expected = createHmac("sha512", secretKey).update(request.rawBody).digest();
    const received = Buffer.from(signature, "hex");
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new AppError(401, "INVALID_WEBHOOK_SIGNATURE", "Webhook signature is invalid.");
    }
    const event = request.body;
    if (
      event.event === "charge.success" &&
      typeof event.data?.reference === "string" &&
      event.data.reference.startsWith("gift_")
    ) {
      const { rows } = await pool.query(
        "SELECT id FROM gift_orders WHERE payment_reference = $1",
        [event.data.reference],
      );
      if (rows[0]) {
        await confirmPaystackOrder(pool, paystack, emailService, event.data.reference, rows[0].id);
      }
    }
    response.sendStatus(200);
  });
  return router;
}
