import { Router } from "express";
import { authenticate } from "../auth.js";
import { AppError, notFound } from "../errors.js";
import { idParamSchema, parse } from "../validation.js";

export function createWishlistRouter(pool, secret) {
  const router = Router();
  router.use(authenticate(pool, secret));

  router.get("/", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT p.id, p.name, p.price, p.category, p.emoji, p.description,
              p.created_by, creator.name AS creator_name, w.created_at AS saved_at
       FROM wishlist_items w
       JOIN products p ON p.id = w.product_id
       LEFT JOIN users creator ON creator.id = p.created_by
       WHERE w.user_id = $1
       ORDER BY w.created_at DESC`,
      [request.user.id],
    );
    response.json({ products: rows });
  });

  router.put("/:id", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const product = await pool.query("SELECT id FROM products WHERE id = $1", [id]);
    if (!product.rows[0]) {
      throw notFound("Product not found");
    }
    await pool.query(
      `INSERT INTO wishlist_items (user_id, product_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, product_id) DO NOTHING`,
      [request.user.id, id],
    );
    response.status(204).end();
  });

  router.delete("/:id", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    try {
      await pool.query(
        "DELETE FROM wishlist_items WHERE user_id = $1 AND product_id = $2",
        [request.user.id, id],
      );
    } catch (error) {
      if (error.code === "23503") {
        throw new AppError(404, "NOT_FOUND", "Product not found");
      }
      throw error;
    }
    response.status(204).end();
  });

  return router;
}
