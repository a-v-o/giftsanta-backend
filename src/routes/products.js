import { Router } from "express";
import { authenticate } from "../auth.js";
import { AppError, notFound } from "../errors.js";
import { idParamSchema, parse, productQuerySchema, productSchema } from "../validation.js";

export function createProductsRouter(pool, secret) {
  const router = Router();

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
      `SELECT id, name, price, category, emoji, description, created_at
       FROM products
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY created_at DESC, name ASC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    response.json({ products: result.rows });
  });

  router.get("/:id", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const { rows } = await pool.query(
      `SELECT id, name, price, category, emoji, description, created_at
       FROM products WHERE id = $1`,
      [id],
    );
    if (!rows[0]) {
      throw notFound("Product not found");
    }
    response.json({ product: rows[0] });
  });

  router.post("/", authenticate(pool, secret), async (request, response) => {
    const input = parse(productSchema, request.body);
    const { rows } = await pool.query(
      `INSERT INTO products (name, price, category, emoji, description, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, price, category, emoji, description, created_at`,
      [input.name, input.price, input.category, input.emoji, input.description, request.user.id],
    );
    response.status(201).json({ product: rows[0] });
  });

  router.use((error, request, response, next) => {
    if (error.code === "23503") {
      return next(new AppError(404, "NOT_FOUND", "Related product or account was not found"));
    }
    return next(error);
  });

  return router;
}
