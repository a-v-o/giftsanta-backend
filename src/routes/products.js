import { Router } from "express";
import { authenticate } from "../auth.js";
import { AppError, notFound } from "../errors.js";
import {
  idParamSchema,
  parse,
  productQuerySchema,
  productSchema,
} from "../validation.js";

export function createProductsRouter(pool, secret) {
  const router = Router();

  router.get("/mine", authenticate(pool, secret), async (request, response) => {
    const { rows } = await pool.query(
      `SELECT product.id, product.name, product.price, product.category, product.emoji,
              product.description, product.created_at
       FROM products product
       WHERE product.created_by = $1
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
              product.description, product.created_at, product.created_by,
              creator.name AS creator_name
       FROM products product
       LEFT JOIN users creator ON creator.id = product.created_by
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
              product.description, product.created_at, product.created_by,
              creator.name AS creator_name
       FROM products product
       LEFT JOIN users creator ON creator.id = product.created_by
       WHERE product.id = $1`,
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
      `INSERT INTO products
         (name, price, category, emoji, description, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, price, category, emoji, description, created_at, created_by`,
      [
        input.name,
        input.price ?? null,
        input.category,
        input.emoji,
        input.description,
        request.user.id,
      ],
    );
    response.status(201).json({ product: rows[0] });
  });

  router.patch("/:id", authenticate(pool, secret), async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const input = parse(productSchema, request.body);
    const { rows } = await pool.query(
      `UPDATE products SET
         name = $3, price = $4, category = $5, emoji = $6, description = $7
       WHERE id = $1 AND created_by = $2
       RETURNING id, name, price, category, emoji, description, created_at, created_by`,
      [
        id,
        request.user.id,
        input.name,
        input.price ?? null,
        input.category,
        input.emoji,
        input.description,
      ],
    );
    if (!rows[0]) {
      throw notFound("Product not found");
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
