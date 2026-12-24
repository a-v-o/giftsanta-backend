import express from "express";
import cors from "cors";
import helmet from "helmet";
import { createGmailEmailService } from "./email.js";
import { AppError } from "./errors.js";
import { createAuthRouter } from "./routes/auth.js";
import { createExchangesRouter } from "./routes/exchanges.js";
import { createAdminMerchantsRouter, createMerchantsRouter } from "./routes/merchants.js";
import { createOrdersRouter, createPaystackWebhookRouter } from "./routes/orders.js";
import { createProductsRouter } from "./routes/products.js";
import { createProfileRouter } from "./routes/profile.js";
import { createWishlistRouter } from "./routes/wishlist.js";
import { createPaystackService } from "./paystack.js";

export function createApp({
  pool,
  jwtSecret,
  corsOrigins = [],
  adminEmails = (process.env.ADMIN_EMAILS ?? "").split(",").map(email => email.trim().toLowerCase()).filter(Boolean),
  emailService = createGmailEmailService(),
  paystack = createPaystackService(),
}) {
  if (!pool || !jwtSecret) {
    throw new Error("createApp requires a database pool and JWT secret");
  }

  const app = express();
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

  app.use("/api/payments", createPaystackWebhookRouter(pool, paystack, emailService));
  app.get("/api/health", async (request, response) => {
    await pool.query("SELECT 1");
    response.json({ status: "ok" });
  });
  app.use("/api/auth", createAuthRouter(pool, jwtSecret, emailService));
  app.use("/api/products", createProductsRouter(pool, jwtSecret));
  app.use("/api/merchants", createMerchantsRouter(pool, jwtSecret, paystack));
  app.use("/api/admin/merchants", createAdminMerchantsRouter(pool, jwtSecret, adminEmails));
  app.use("/api/orders", createOrdersRouter(pool, jwtSecret, paystack, emailService));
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
