import { Router } from "express";
import { authenticate } from "../auth.js";
import { AppError } from "../errors.js";
import { parse, profileSchema } from "../validation.js";
import { issueVerificationCode } from "../verification.js";

export function createProfileRouter(pool, secret, emailService) {
  const router = Router();
  router.use(authenticate(pool, secret));

  router.get("/me", (request, response) => {
    response.json({ user: request.user });
  });

  router.patch("/me", async (request, response) => {
    const input = parse(profileSchema, request.body);
    const changedEmail = input.email && input.email !== request.user.email
      ? input.email
      : null;
    try {
      if (changedEmail) {
        const conflict = await pool.query(
          `SELECT id FROM users
           WHERE id <> $1 AND (lower(email) = $2 OR lower(pending_email) = $2)
           LIMIT 1`,
          [request.user.id, changedEmail],
        );
        if (conflict.rows[0]) {
          throw new AppError(409, "EMAIL_IN_USE", "An account already uses this email");
        }
      }

      const { rows } = await pool.query(
        `UPDATE users SET
           name = COALESCE($2, name),
           pending_email = COALESCE($3, pending_email),
           updated_at = now()
         WHERE id = $1
         RETURNING id, name, email, pending_email`,
        [request.user.id, input.name ?? null, changedEmail],
      );
      if (changedEmail) {
        await issueVerificationCode(pool, emailService, secret, rows[0], "email_change");
      }
      response.json({
        user: { id: rows[0].id, name: rows[0].name, email: rows[0].email },
        emailVerificationRequired: Boolean(changedEmail),
        ...(changedEmail ? { pendingEmail: changedEmail } : {}),
      });
    } catch (error) {
      if (error.code === "23505") {
        throw new AppError(409, "EMAIL_IN_USE", "An account already uses this email");
      }
      throw error;
    }
  });

  return router;
}
