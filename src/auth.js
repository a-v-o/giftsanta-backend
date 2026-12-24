import jwt from "jsonwebtoken";
import { AppError } from "./errors.js";

const TOKEN_ISSUER = "giftsanta-api";
const TOKEN_AUDIENCE = "giftsanta-mobile";

export function createAccessToken(userId, secret) {
  return jwt.sign({}, secret, {
    algorithm: "HS256",
    subject: userId,
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
    expiresIn: "8h",
  });
}

export function authenticate(pool, secret) {
  return async (request, response, next) => {
    const authorization = request.get("authorization");
    if (!authorization?.startsWith("Bearer ")) {
      return next(new AppError(401, "UNAUTHORIZED", "Sign in to continue"));
    }

    let payload;
    try {
      payload = jwt.verify(authorization.slice(7), secret, {
        algorithms: ["HS256"],
        issuer: TOKEN_ISSUER,
        audience: TOKEN_AUDIENCE,
      });
    } catch {
      return next(new AppError(401, "UNAUTHORIZED", "Your session is invalid or expired"));
    }

    if (typeof payload === "string" || typeof payload.sub !== "string") {
      return next(new AppError(401, "UNAUTHORIZED", "Your session is invalid or expired"));
    }

    const { rows } = await pool.query(
      "SELECT id, name, email, email_verified_at FROM users WHERE id = $1",
      [payload.sub],
    );
    if (!rows[0]) {
      return next(new AppError(401, "UNAUTHORIZED", "Your account is no longer available"));
    }
    if (!rows[0].email_verified_at) {
      return next(new AppError(403, "EMAIL_NOT_VERIFIED", "Verify your email address before continuing.", { email: rows[0].email }));
    }
    request.user = { id: rows[0].id, name: rows[0].name, email: rows[0].email };
    return next();
  };
}
