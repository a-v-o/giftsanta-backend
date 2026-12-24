import { Router } from "express";
import { authenticate } from "../auth.js";
import { AppError, notFound } from "../errors.js";
import {
  idParamSchema,
  newProductSchema,
  parse,
  productQuerySchema,
  productSchema,
} from "../validation.js";

export function createProductsRouter(pool, secret) {
  const router = Router();

  router.get("/mine", authenticate(pool, secret), async (request, response) => {
    const { rows } = await pool.query(
      `SELECT product.id, product.name, product.price, product.category, product.emoji,
              product.description, product.created_at, product.stock_quantity,
              product.reserved_quantity
       FROM products product
       JOIN merchant_accounts merchant ON merchant.id = product.merchant_id
       WHERE merchant.user_id = $1
       ORDER BY product.created_at DESC
       LIMIT 100`,
      [request.user.id],
    );
    response.json({ products: rows });
  });

  router.get("/", async (request, response) => {
    const query = parse(productQuerySchema, request.query);
    const values = [];
    const conditions = [];
    if (query.category) {
      values.push(query.category);
      conditions.push(`category = $${values.length}`);
    }
    if (query.search) {
      values.push(`%${query.search}%`);
      conditions.push(`(name ILIKE $${values.length} OR description ILIKE $${values.length})`);
    }
    values.push(query.limit, query.offset);
    const result = await pool.query(
      `SELECT product.id, product.name, product.price, product.category, product.emoji,
              product.description, product.created_at, product.stock_quantity,
              product.merchant_id, merchant.business_name AS merchant_name,
              (merchant.status = 'approved' AND product.stock_quantity > 0) AS purchasable
       FROM products product
       LEFT JOIN merchant_accounts merchant ON merchant.id = product.merchant_id
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY product.created_at DESC, product.name ASC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    response.json({ products: result.rows });
  });

  router.get("/:id", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const { rows } = await pool.query(
      `SELECT product.id, product.name, product.price, product.category, product.emoji,
              product.description, product.created_at, product.stock_quantity,
              product.merchant_id, merchant.business_name AS merchant_name,
              (merchant.status = 'approved' AND product.stock_quantity > 0) AS purchasable
       FROM products product
       LEFT JOIN merchant_accounts merchant ON merchant.id = product.merchant_id
       WHERE product.id = $1`,
      [id],
    );
    if (!rows[0]) {
      throw notFound("Product not found");
    }
    response.json({ product: rows[0] });
  });

  router.post("/", authenticate(pool, secret), async (request, response) => {
    const input = parse(newProductSchema, request.body);
    const { rows: merchants } = await pool.query(
      "SELECT id FROM merchant_accounts WHERE user_id = $1 AND status = 'approved'",
      [request.user.id],
    );
    if (!merchants[0]) {
      throw new AppError(403, "APPROVED_MERCHANT_REQUIRED", "An approved merchant account is required to list products.");
    }
    const { rows } = await pool.query(
      `INSERT INTO products
         (name, price, category, emoji, description, created_by, merchant_id, stock_quantity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, name, price, category, emoji, description, created_at, stock_quantity, merchant_id`,
      [
        input.name,
        input.price,
        input.category,
        input.emoji,
        input.description,
        request.user.id,
        merchants[0].id,
        input.stockQuantity,
      ],
    );
    response.status(201).json({ product: rows[0] });
  });

  router.patch("/:id", authenticate(pool, secret), async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const input = parse(productSchema, request.body);
    const { rows: merchants } = await pool.query(
      "SELECT id FROM merchant_accounts WHERE user_id = $1 AND status = 'approved'",
      [request.user.id],
    );
    if (!merchants[0]) {
      throw new AppError(403, "APPROVED_MERCHANT_REQUIRED", "An approved merchant account is required to manage products.");
    }
    const { rows } = await pool.query(
      `UPDATE products SET
         name = $3, price = $4, category = $5, emoji = $6, description = $7,
         stock_quantity = $8
       WHERE id = $1 AND merchant_id = $2 AND reserved_quantity <= $8
       RETURNING id, name, price, category, emoji, description, created_at, stock_quantity, merchant_id`,
      [
        id,
        merchants[0].id,
        input.name,
        input.price,
        input.category,
        input.emoji,
        input.description,
        input.stockQuantity,
      ],
    );
    if (!rows[0]) {
      throw notFound("Product not found or requested stock is below reserved orders");
    }
    response.json({ product: rows[0] });
  });

  router.use((error, request, response, next) => {
    if (error.code === "23503") {
      return next(new AppError(404, "NOT_FOUND", "Related product or account was not found"));
    }
    return next(error);
  });

  return router;
}
