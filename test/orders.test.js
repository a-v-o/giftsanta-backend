import test from "node:test";
import assert from "node:assert/strict";
import { createAccessToken } from "../src/auth.js";
import { createApp } from "../src/app.js";

test("reserves merchant stock, initializes checkout, and fulfills only a provider-verified payment", async () => {
  const secret = "a".repeat(32);
  const buyerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const merchantUserId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const productId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const orderId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const buyer = {
    id: buyerId,
    name: "Buyer",
    email: "buyer@example.test",
    email_verified_at: new Date(),
  };
  const product = {
    id: productId,
    name: "Gift box",
    price: 2500,
    stock_quantity: 3,
    reserved_quantity: 0,
    merchant_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    merchant_user_id: merchantUserId,
    paystack_subaccount_code: "ACCT_test",
  };
  let order;
  let verifiedAmount = 500000;
  let verifiedOrderId = orderId;
  const sent = { buyer: 0, merchant: 0 };
  const pool = {
    async query(sql, values = []) {
      const statement = sql.trim();
      if (statement.startsWith("SELECT id, name, email, email_verified_at FROM users WHERE id = $1")) {
        return { rows: values[0] === buyerId ? [{ ...buyer }] : [] };
      }
      if (statement.startsWith("UPDATE gift_orders SET payment_url")) {
        order.payment_url = values[1];
        return { rows: [] };
      }
      if (statement.startsWith("SELECT payment_reference FROM gift_orders")) {
        return { rows: order?.id === values[0] && order.buyer_user_id === values[1] ? [{ payment_reference: order.payment_reference }] : [] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
    async connect() {
      return {
        query: async (sql, values = []) => {
          const statement = sql.trim();
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
          if (statement.startsWith("SELECT product.id")) {
            return { rows: values[0] === productId ? [{ ...product }] : [] };
          }
          if (statement.startsWith("UPDATE gift_orders") && statement.includes("expires_at <= now()")) {
            return { rows: [] };
          }
          if (statement.startsWith("UPDATE products SET reserved_quantity = reserved_quantity +")) {
            product.reserved_quantity += values[1];
            return { rows: [] };
          }
          if (statement.startsWith("INSERT INTO gift_orders")) {
            order = {
              id: values[0],
              buyer_user_id: values[1],
              merchant_id: values[2],
              product_id: values[3],
              quantity: values[4],
              unit_price: values[5],
              total_amount_kobo: values[6],
              platform_fee_kobo: values[7],
              recipient_name: values[8],
              recipient_email: values[9],
              delivery_address: values[10],
              delivery_note: values[11],
              payment_reference: values[12],
              status: "pending_payment",
              expires_at: new Date(Date.now() + 30 * 60 * 1000),
            };
            return {
              rows: [{
                id: order.id,
                payment_reference: order.payment_reference,
                total_amount_kobo: order.total_amount_kobo,
                expires_at: order.expires_at,
              }],
            };
          }
          if (statement.startsWith("SELECT orders.*")) {
            assert.equal(values[0], order.payment_reference);
            return { rows: [{
              ...order,
              product_name: "Gift box",
              business_name: "Gift shop",
              buyer_name: buyer.name,
              buyer_email: buyer.email,
              merchant_email: "seller@example.test",
            }] };
          }
          if (statement.startsWith("UPDATE products") && statement.includes("stock_quantity = stock_quantity -")) {
            assert.ok(product.stock_quantity >= values[1]);
            assert.ok(product.reserved_quantity >= values[1]);
            product.stock_quantity -= values[1];
            product.reserved_quantity -= values[1];
            return { rows: [{ id: productId }] };
          }
          if (statement.startsWith("UPDATE gift_orders SET status = 'paid'")) {
            order.status = "paid";
            return { rows: [] };
          }
          throw new Error(`Unexpected transaction query: ${statement}`);
        },
        release() {},
      };
    },
  };
  const paystack = {
    async initializeTransaction(input) {
      assert.equal(input.amountKobo, 500000);
      assert.equal(input.subaccountCode, "ACCT_test");
      return { authorization_url: "https://checkout.paystack.com/test" };
    },
    async verifyTransaction(reference) {
      return {
        status: "success",
        reference,
        amount: verifiedAmount,
        currency: "NGN",
        metadata: { order_id: verifiedOrderId },
      };
    },
  };
  const emailService = {
    async sendVerificationCode() {},
    async sendExchangeInvitation() {},
    async sendOrderConfirmation() {
      sent.buyer += 1;
    },
    async sendMerchantOrder() {
      sent.merchant += 1;
    },
  };
  const server = createApp({ pool, jwtSecret: secret, paystack, emailService }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/api`;
  const headers = {
    authorization: `Bearer ${createAccessToken(buyerId, secret)}`,
    "content-type": "application/json",
  };

  try {
    const checkout = await fetch(`${baseUrl}/orders`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId,
        quantity: 2,
        recipientName: "Recipient",
        recipientEmail: "recipient@example.test",
        deliveryAddress: "1 Gift Street, Lagos, Lagos",
        deliveryNote: "Happy holidays",
      }),
    });
    assert.equal(checkout.status, 201);
    const checkoutResponse = await checkout.json();
    verifiedOrderId = order.id;
    assert.equal(checkoutResponse.order.amountKobo, 500000);
    assert.equal(product.reserved_quantity, 2);
    assert.equal(order.status, "pending_payment");

    verifiedAmount = 499999;
    const wrongAmount = await fetch(`${baseUrl}/orders/${order.id}/verify`, {
      method: "POST",
      headers,
    });
    assert.equal(wrongAmount.status, 400);
    assert.equal((await wrongAmount.json()).code, "PAYMENT_AMOUNT_MISMATCH");
    assert.equal(order.status, "pending_payment");
    assert.equal(product.stock_quantity, 3);

    verifiedOrderId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const wrongMetadata = await fetch(`${baseUrl}/orders/${order.id}/verify`, {
      method: "POST",
      headers,
    });
    assert.equal(wrongMetadata.status, 400);
    assert.equal((await wrongMetadata.json()).code, "PAYMENT_REFERENCE_MISMATCH");
    assert.equal(order.status, "pending_payment");

    verifiedOrderId = order.id;
    verifiedAmount = 500000;
    const verified = await fetch(`${baseUrl}/orders/${order.id}/verify`, {
      method: "POST",
      headers,
    });
    assert.equal(verified.status, 200);
    assert.deepEqual(await verified.json(), { order: { id: order.id, status: "paid" } });
    assert.equal(product.stock_quantity, 1);
    assert.equal(product.reserved_quantity, 0);
    assert.deepEqual(sent, { buyer: 1, merchant: 1 });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
