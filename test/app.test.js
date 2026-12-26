import test from "node:test";
import assert from "node:assert/strict";
import { createAccessToken } from "../src/auth.js";
import { createApp } from "../src/app.js";

test("serves health and rejects invalid or unauthenticated API requests", async () => {
  const pool = {
    async query(sql) {
      if (sql === "SELECT 1") {
        return { rows: [{ "?column?": 1 }] };
      }
      if (sql.includes("FROM products")) {
        return { rows: [] };
      }
      throw new Error(`Unexpected database query: ${sql}`);
    },
  };
  const server = createApp({ pool, jwtSecret: "a".repeat(32) }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/api`;

  try {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok" });

    const products = await fetch(`${baseUrl}/products?category=Home`);
    assert.equal(products.status, 200);
    assert.deepEqual(await products.json(), { products: [] });

    const removedCommerceRoutes = await Promise.all([
      fetch(`${baseUrl}/merchants/me`),
      fetch(`${baseUrl}/orders/mine`),
      fetch(`${baseUrl}/payments/paystack-webhook`, { method: "POST" }),
    ]);
    for (const response of removedCommerceRoutes) {
      assert.equal(response.status, 404);
    }

    const invalidRegistration = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada", email: "not-an-email", password: "short" }),
    });
    assert.equal(invalidRegistration.status, 400);

    const privateWishlist = await fetch(`${baseUrl}/wishlist`);
    assert.equal(privateWishlist.status, 401);
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});

test("trusts the configured single proxy hop for rate-limited signup requests", async () => {
  const app = createApp({
    pool: { async query() { return { rows: [] }; } },
    jwtSecret: "a".repeat(32),
  });
  assert.equal(app.get("trust proxy"), 1);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);

  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.23",
      },
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 400);
    assert.equal(errors.some(args => String(args[0]).includes("ERR_ERL_UNEXPECTED_X_FORWARDED_FOR")), false);
  } finally {
    console.error = originalError;
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});

test("returns a member's private assignment using the exchange member user id", async () => {
  const secret = "a".repeat(32);
  const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const exchangeId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const recipientId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const pool = {
    async query(sql, values) {
      if (sql === "SELECT id, name, email, email_verified_at FROM users WHERE id = $1") {
        return { rows: [{ id: userId, name: "Member", email: "member@example.test", email_verified_at: new Date() }] };
      }
      if (sql === "SELECT id, status FROM exchanges WHERE id = $1") {
        return { rows: [{ id: exchangeId, status: "matched" }] };
      }
      if (sql.includes("SELECT recipient.user_id AS id")) {
        assert.deepEqual(values, [exchangeId, userId]);
        return { rows: [{ id: recipientId, name: "Recipient" }] };
      }
      throw new Error(`Unexpected database query: ${sql}`);
    },
  };
  const server = createApp({ pool, jwtSecret: secret }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/exchanges/${exchangeId}/assignment`, {
      headers: { authorization: `Bearer ${createAccessToken(userId, secret)}` },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      assignment: { recipient: { id: recipientId, name: "Recipient" } },
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
