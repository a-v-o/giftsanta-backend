import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { authenticate } from "../auth.js";
import { AppError, notFound } from "../errors.js";
import { giftSchema, parse } from "../validation.js";

const giftLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

export function createGiftsRouter(pool, secret, emailService) {
  const router = Router();
  router.use(authenticate(pool, secret));

  router.get("/sent", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT gifts.id, gifts.created_at, product.id AS product_id, product.name AS product_name,
              product.emoji, recipient.id AS recipient_id, recipient.name AS recipient_name
       FROM gifts
       JOIN products product ON product.id = gifts.product_id
       JOIN users recipient ON recipient.id = gifts.recipient_user_id
       WHERE gifts.giver_user_id = $1
       ORDER BY gifts.created_at DESC
       LIMIT 100`,
      [request.user.id],
    );
    response.json({ gifts: rows });
  });

  router.get("/received", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT gifts.id, gifts.created_at, product.id AS product_id, product.name AS product_name,
              product.emoji, giver.id AS giver_id, giver.name AS giver_name
       FROM gifts
       JOIN products product ON product.id = gifts.product_id
       JOIN users giver ON giver.id = gifts.giver_user_id
       WHERE gifts.recipient_user_id = $1
       ORDER BY gifts.created_at DESC
       LIMIT 100`,
      [request.user.id],
    );
    response.json({ gifts: rows });
  });

  router.post("/", giftLimiter, async (request, response) => {
    const input = parse(giftSchema, request.body);
    const { rows: recipients } = await pool.query(
      `SELECT id, name, email
       FROM users
       WHERE lower(email) = $1 AND email_verified_at IS NOT NULL`,
      [input.recipientEmail],
    );
    const recipient = recipients[0];
    if (!recipient) {
      throw notFound("No verified GiftSanta account was found for that email.");
    }
    if (recipient.id === request.user.id) {
      throw new AppError(400, "CANNOT_GIFT_SELF", "Choose another GiftSanta member to receive this gift.");
    }

    const { rows: products } = await pool.query(
      "SELECT id, name FROM products WHERE id = $1",
      [input.productId],
    );
    const product = products[0];
    if (!product) {
      throw notFound("Product not found.");
    }

    let gift;
    try {
      const { rows } = await pool.query(
        `INSERT INTO gifts (product_id, giver_user_id, recipient_user_id)
         SELECT product.id, $2, $3
         FROM products product
         WHERE product.id = $1
         RETURNING id, created_at`,
        [input.productId, request.user.id, recipient.id],
      );
      gift = rows[0];
    } catch (error) {
      if (error.code === "23505") {
        throw new AppError(409, "GIFT_ALREADY_RECORDED", "You already recorded this product as a gift for that person.");
      }
      throw error;
    }
    if (!gift) {
      throw notFound("Product not found.");
    }

    let notificationSent = true;
    try {
      await emailService.sendGiftNotification({
        to: recipient.email,
        recipientName: recipient.name,
        giverName: request.user.name,
        giverEmail: request.user.email,
        productName: product.name,
      });
    } catch (error) {
      notificationSent = false;
      console.error("Could not notify gift recipient", {
        giftId: gift.id,
        code: error.code ?? "EMAIL_DELIVERY_FAILED",
      });
    }
    response.status(201).json({ gift: { ...gift, notificationSent } });
  });

  return router;
}
