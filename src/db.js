import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const { Pool } = pg;

export const seedProducts = [
  {
    key: "holiday-hamper",
    name: "Holiday hamper",
    price: 28000,
    category: "Food & treats",
    emoji: "🎁",
    description: "A festive selection of treats, snacks and little surprises.",
  },
  {
    key: "cozy-teddy-bear",
    name: "Cozy teddy bear",
    price: 18500,
    category: "Toys",
    emoji: "🧸",
    description: "A soft companion for cosy evenings and happy memories.",
  },
  {
    key: "scented-candle-set",
    name: "Scented candle set",
    price: 12500,
    category: "Home",
    emoji: "🕯️",
    description: "A warm, comforting scent set for the holiday season.",
  },
  {
    key: "chocolate-collection",
    name: "Chocolate collection",
    price: 9500,
    category: "Food & treats",
    emoji: "🍫",
    description: "A beautifully wrapped assortment of chocolate treats.",
  },
  {
    key: "festive-gift-box",
    name: "Festive gift box",
    price: 22000,
    category: "Gift sets",
    emoji: "🎀",
    description: "A ready-to-gift box with thoughtful seasonal details.",
  },
  {
    key: "mini-self-care-kit",
    name: "Mini self-care kit",
    price: 16000,
    category: "Wellness",
    emoji: "🧴",
    description: "A small collection of everyday self-care essentials.",
  },
];

export function createPool(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    throw new Error("DATABASE_URL is required");
  }
  const options = { connectionString, max: 10, idleTimeoutMillis: 30_000 };
  const caPath = process.env.DATABASE_SSL_CA_PATH;
  if (caPath) {
    const url = new URL(connectionString);
    for (const parameter of ["sslmode", "sslrootcert", "sslcert", "sslkey", "sslpassword"]) {
      url.searchParams.delete(parameter);
    }
    options.connectionString = url.toString();
    options.ssl = {
      ca: readFileSync(resolve(caPath), "utf8"),
      rejectUnauthorized: true,
    };
  }
  return new Pool(options);
}

export async function initializeDatabase(pool) {
  const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  await pool.query(schema);
  for (const product of seedProducts) {
    await pool.query(
      `INSERT INTO products (seed_key, name, price, category, emoji, description)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (seed_key) DO NOTHING`,
      [product.key, product.name, product.price, product.category, product.emoji, product.description],
    );
  }
}
