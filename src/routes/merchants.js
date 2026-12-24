import { Router } from "express";
import { authenticate } from "../auth.js";
import { AppError } from "../errors.js";
import {
  idParamSchema,
  merchantApplicationSchema,
  merchantReviewSchema,
  parse,
} from "../validation.js";

function platformFeePercent() {
  const percent = Number(process.env.PLATFORM_FEE_PERCENT ?? 10);
  if (!Number.isFinite(percent) || percent < 0 || percent > 50) {
    throw new Error("PLATFORM_FEE_PERCENT must be between 0 and 50");
  }
  return percent;
}

export function createMerchantsRouter(pool, secret, paystack) {
  const router = Router();
  router.use(authenticate(pool, secret));

  router.get("/banks", async (request, response) => {
    const data = await paystack.listNigerianBanks();
    response.json({
      banks: data.map(bank => ({ name: bank.name, code: bank.code }))
        .filter(bank => typeof bank.name === "string" && typeof bank.code === "string"),
    });
  });

  router.get("/me", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT id, business_name, status, created_at
       FROM merchant_accounts WHERE user_id = $1`,
      [request.user.id],
    );
    response.json({ merchant: rows[0] ?? null });
  });

  router.post("/apply", async (request, response) => {
    const input = parse(merchantApplicationSchema, request.body);
    const existing = await pool.query(
      "SELECT id, status FROM merchant_accounts WHERE user_id = $1",
      [request.user.id],
    );
    if (existing.rows[0] && existing.rows[0].status !== "rejected") {
      throw new AppError(409, "MERCHANT_APPLICATION_EXISTS", "A merchant application already exists for this account.");
    }

    const subaccount = await paystack.createSubaccount({
      businessName: input.businessName,
      settlementBank: input.settlementBank,
      accountNumber: input.accountNumber,
      email: request.user.email,
      contactName: request.user.name,
      contactPhone: input.contactPhone,
      merchantSharePercent: 100 - platformFeePercent(),
    });
    if (typeof subaccount.subaccount_code !== "string" || !subaccount.subaccount_code.startsWith("ACCT_")) {
      throw new AppError(502, "PAYMENT_PROVIDER_ERROR", "The payment provider did not return a valid merchant account.");
    }

    const { rows } = await pool.query(
      `INSERT INTO merchant_accounts (user_id, business_name, paystack_subaccount_code, status)
       VALUES ($1, $2, $3, 'pending')
       ON CONFLICT (user_id) DO UPDATE SET
         business_name = EXCLUDED.business_name,
         paystack_subaccount_code = EXCLUDED.paystack_subaccount_code,
         status = 'pending',
         updated_at = now()
       WHERE merchant_accounts.status = 'rejected'
       RETURNING id, business_name, status, created_at`,
      [request.user.id, input.businessName, subaccount.subaccount_code],
    );
    if (!rows[0]) {
      throw new AppError(409, "MERCHANT_APPLICATION_EXISTS", "A merchant application already exists for this account.");
    }
    response.status(201).json({ merchant: rows[0] });
  });

  return router;
}

export function createAdminMerchantsRouter(pool, secret, adminEmails = []) {
  const router = Router();
  router.use(authenticate(pool, secret));
  router.use((request, response, next) => {
    if (!adminEmails.includes(request.user.email.toLowerCase())) {
      return next(new AppError(403, "ADMIN_REQUIRED", "Administrator access is required."));
    }
    return next();
  });

  router.get("/", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT merchant.id, merchant.business_name, merchant.status, merchant.created_at,
              users.id AS user_id, users.name AS contact_name, users.email AS contact_email
       FROM merchant_accounts merchant
       JOIN users ON users.id = merchant.user_id
       ORDER BY merchant.created_at DESC
       LIMIT 200`,
    );
    response.json({ merchants: rows });
  });

  router.patch("/:id", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const input = parse(merchantReviewSchema, request.body);
    const { rows } = await pool.query(
      `UPDATE merchant_accounts
       SET status = $2, updated_at = now()
       WHERE id = $1 AND status IN ('pending', 'rejected')
       RETURNING id, business_name, status, created_at`,
      [id, input.status],
    );
    if (!rows[0]) {
      throw new AppError(404, "MERCHANT_NOT_FOUND", "Pending merchant application was not found.");
    }
    response.json({ merchant: rows[0] });
  });

  return router;
}
