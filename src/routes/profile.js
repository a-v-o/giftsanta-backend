import { Router } from "express";
import { authenticate } from "../auth.js";
import { AppError } from "../errors.js";
import { parse, profileSchema } from "../validation.js";

export function createProfileRouter(pool, secret) {
  const router = Router();
  router.use(authenticate(pool, secret));

  router.get("/me", (request, response) => {
    response.json({ user: request.user });
  });

  router.patch("/me", async (request, response) => {
    const input = parse(profileSchema, request.body);
    try {
      const { rows } = await pool.query(
        `UPDATE users SET
           name = COALESCE($2, name),
           email = COALESCE($3, email),
           updated_at = now()
         WHERE id = $1
         RETURNING id, name, email`,
        [request.user.id, input.name ?? null, input.email ?? null],
      );
      response.json({ user: rows[0] });
    } catch (error) {
      if (error.code === "23505") {
        throw new AppError(409, "EMAIL_IN_USE", "An account already uses this email");
      }
      throw error;
    }
  });

  return router;
}
