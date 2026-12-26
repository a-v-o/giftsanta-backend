import express from "express";
import cors from "cors";
import helmet from "helmet";
import { createGmailEmailService } from "./email.js";
import { AppError } from "./errors.js";
import { createAuthRouter } from "./routes/auth.js";
import { createExchangesRouter } from "./routes/exchanges.js";
import { createGiftsRouter } from "./routes/gifts.js";
import { createProductsRouter } from "./routes/products.js";
import { createProfileRouter } from "./routes/profile.js";
import { createWishlistRouter } from "./routes/wishlist.js";

export function createApp({
  pool,
  jwtSecret,
  corsOrigins = [],
  emailService = createGmailEmailService(),
}) {
  if (!pool || !jwtSecret) {
    throw new Error("createApp requires a database pool and JWT secret");
  }
  const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 1);
  if (!Number.isSafeInteger(trustProxyHops) || trustProxyHops < 0) {
    throw new Error("TRUST_PROXY_HOPS must be a non-negative integer");
  }

  const app = express();
  app.set("trust proxy", trustProxyHops);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || corsOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new AppError(403, "ORIGIN_NOT_ALLOWED", "This origin is not allowed"));
    },
  }));
  app.use(express.json({
    limit: "32kb",
    verify(request, response, buffer) {
      request.rawBody = Buffer.from(buffer);
    },
  }));

  app.get("/api/health", async (request, response) => {
    await pool.query("SELECT 1");
    response.json({ status: "ok" });
  });
  app.use("/api/auth", createAuthRouter(pool, jwtSecret, emailService));
  app.use("/api/products", createProductsRouter(pool, jwtSecret));
  app.use("/api/gifts", createGiftsRouter(pool, jwtSecret, emailService));
  app.use("/api/users", createProfileRouter(pool, jwtSecret, emailService));
  app.use("/api/wishlist", createWishlistRouter(pool, jwtSecret));
  app.use("/api/exchanges", createExchangesRouter(pool, jwtSecret, emailService));

  app.use((request, response, next) => {
    next(new AppError(404, "NOT_FOUND", "API route not found"));
  });

  app.use((error, request, response, next) => {
    if (response.headersSent) {
      return next(error);
    }
    if (error instanceof AppError) {
      return response.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.details ? { details: error.details } : {}),
      });
    }
    if (error.status === 400 && error.type === "entity.parse.failed") {
      return response.status(400).json({
        error: "Request body must contain valid JSON",
        code: "INVALID_JSON",
      });
    }
    console.error("Unhandled API error", error);
    return response.status(500).json({
      error: "An unexpected server error occurred",
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  return app;
}
