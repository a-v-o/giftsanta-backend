import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import { createAccessToken, authenticate } from "../auth.js";
import { AppError } from "../errors.js";
import { loginSchema, parse, registerSchema } from "../validation.js";

const authLimiter = rateLimit({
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

export function createAuthRouter(pool, secret) {
  const router = Router();

  router.post("/register", authLimiter, async (request, response) => {
    const input = parse(registerSchema, request.body);
    const passwordHash = await bcrypt.hash(input.password, 12);
    let user;
    try {
      const result = await pool.query(
        `INSERT INTO users (name, email, password_hash)
         VALUES ($1, $2, $3)
         RETURNING id, name, email`,
        [input.name, input.email, passwordHash],
      );
      user = result.rows[0];
    } catch (error) {
      if (error.code === "23505") {
        throw new AppError(409, "EMAIL_IN_USE", "An account already uses this email");
      }
      throw error;
    }
    response.status(201).json(authResponse(user, secret));
  });

  router.post("/login", authLimiter, async (request, response) => {
    const input = parse(loginSchema, request.body);
    const { rows } = await pool.query(
      "SELECT id, name, email, password_hash FROM users WHERE lower(email) = $1",
      [input.email],
    );
    const user = rows[0];
    const validPassword = user && await bcrypt.compare(input.password, user.password_hash);
    if (!validPassword) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
    }
    response.json(authResponse(user, secret));
  });

  router.get("/me", authenticate(pool, secret), (request, response) => {
    response.json({ user: request.user });
  });

  return router;
}
