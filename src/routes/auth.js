import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import { authenticate, createAccessToken } from "../auth.js";
import { AppError } from "../errors.js";
import {
  emailSchema,
  emailVerificationSchema,
  loginSchema,
  parse,
  registerSchema,
} from "../validation.js";
import { issueVerificationCode, matchesVerificationCode } from "../verification.js";

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

const resendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 3,
  standardHeaders: true,
  legacyHeaders: false,
});

const verificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

function authResponse(user, secret) {
  return {
    token: createAccessToken(user.id, secret),
    user: { id: user.id, name: user.name, email: user.email },
  };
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
      console.error("Failed to roll back email verification transaction", rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}

export function createAuthRouter(pool, secret, emailService) {
  const router = Router();

  router.post("/register", authLimiter, async (request, response) => {
    const input = parse(registerSchema, request.body);
    const existing = await pool.query(
      `SELECT id, name, email, pending_email, email_verified_at
       FROM users
       WHERE lower(email) = $1 OR lower(pending_email) = $1
       LIMIT 1`,
      [input.email],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].email.toLowerCase() !== input.email) {
        throw new AppError(409, "EMAIL_IN_USE", "An account already uses this email");
      }
      if (existing.rows[0].email_verified_at) {
        throw new AppError(409, "EMAIL_IN_USE", "An account already uses this email");
      }
      await issueVerificationCode(pool, emailService, secret, existing.rows[0], "signup");
      return response.status(202).json({ verificationRequired: true, email: existing.rows[0].email });
    }

    const passwordHash = await bcrypt.hash(input.password, 12);
    let user;
    try {
      const result = await pool.query(
        `INSERT INTO users (name, email, password_hash)
         VALUES ($1, $2, $3)
         RETURNING id, name, email, email_verified_at`,
        [input.name, input.email, passwordHash],
      );
      user = result.rows[0];
    } catch (error) {
      if (error.code === "23505") {
        throw new AppError(409, "EMAIL_IN_USE", "An account already uses this email");
      }
      throw error;
    }

    await issueVerificationCode(pool, emailService, secret, user, "signup");
    return response.status(202).json({ verificationRequired: true, email: user.email });
  });

  router.post("/resend-verification", resendLimiter, async (request, response) => {
    const input = parse(emailSchema, request.body);
    const { rows } = await pool.query(
      `SELECT id, name, email, pending_email, email_verified_at
       FROM users
       WHERE lower(email) = $1 OR lower(pending_email) = $1
       LIMIT 1`,
      [input.email],
    );
    const user = rows[0];
    if (user) {
      const isEmailChange = user.pending_email?.toLowerCase() === input.email;
      if (isEmailChange || !user.email_verified_at) {
        await issueVerificationCode(
          pool,
          emailService,
          secret,
          user,
          isEmailChange ? "email_change" : "signup",
        );
      }
    }
    response.status(202).json({ message: "If this address needs verification, a code has been sent." });
  });

  router.post("/verify-email", verificationLimiter, async (request, response) => {
    const input = parse(emailVerificationSchema, request.body);
    let result;
    try {
      result = await withTransaction(pool, async client => {
        const { rows } = await client.query(
          `SELECT code.user_id, code.email, code.purpose, code.code_hash,
                  code.expires_at, code.attempt_count, users.name, users.email AS current_email,
                  users.pending_email
           FROM email_verification_codes code
           JOIN users ON users.id = code.user_id
           WHERE lower(code.email) = $1
           FOR UPDATE OF code`,
          [input.email],
        );
        const verification = rows[0];
        if (!verification) {
          return { error: "INVALID_VERIFICATION_CODE" };
        }
        if (verification.expires_at <= new Date() || verification.attempt_count >= 5) {
          await client.query("DELETE FROM email_verification_codes WHERE user_id = $1", [verification.user_id]);
          return { error: "INVALID_VERIFICATION_CODE" };
        }
        if (!matchesVerificationCode(secret, verification, input.code)) {
          await client.query(
            `UPDATE email_verification_codes
             SET attempt_count = attempt_count + 1, updated_at = now()
             WHERE user_id = $1 AND attempt_count < 5`,
            [verification.user_id],
          );
          return { error: "INVALID_VERIFICATION_CODE" };
        }

        let updatedUser;
        if (verification.purpose === "email_change") {
          const updated = await client.query(
            `UPDATE users
             SET email = pending_email, pending_email = NULL, email_verified_at = now(), updated_at = now()
             WHERE id = $1 AND lower(pending_email) = $2
             RETURNING id, name, email`,
            [verification.user_id, input.email],
          );
          updatedUser = updated.rows[0];
        } else {
          const updated = await client.query(
            `UPDATE users
             SET email_verified_at = now(), updated_at = now()
             WHERE id = $1 AND lower(email) = $2
             RETURNING id, name, email`,
            [verification.user_id, input.email],
          );
          updatedUser = updated.rows[0];
        }
        if (!updatedUser) {
          await client.query("DELETE FROM email_verification_codes WHERE user_id = $1", [verification.user_id]);
          return { error: "INVALID_VERIFICATION_CODE" };
        }
        await client.query("DELETE FROM email_verification_codes WHERE user_id = $1", [verification.user_id]);
        return { user: updatedUser };
      });
    } catch (error) {
      if (error.code === "23505") {
        throw new AppError(409, "EMAIL_IN_USE", "An account already uses this email");
      }
      throw error;
    }

    if (result.error) {
      throw new AppError(400, result.error, "That verification code is invalid or expired. Request a new code and try again.");
    }
    response.json(authResponse(result.user, secret));
  });

  router.post("/login", authLimiter, async (request, response) => {
    const input = parse(loginSchema, request.body);
    const { rows } = await pool.query(
      "SELECT id, name, email, password_hash, email_verified_at FROM users WHERE lower(email) = $1",
      [input.email],
    );
    const user = rows[0];
    const validPassword = user && await bcrypt.compare(input.password, user.password_hash);
    if (!validPassword) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
    }
    if (!user.email_verified_at) {
      throw new AppError(403, "EMAIL_NOT_VERIFIED", "Verify your email address before signing in.", { email: user.email });
    }
    response.json(authResponse(user, secret));
  });

  router.get("/me", authenticate(pool, secret), (request, response) => {
    response.json({ user: request.user });
  });

  return router;
}
