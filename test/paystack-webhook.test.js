import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApp } from "../src/app.js";

test("validates Paystack webhook signatures and acknowledges unrelated or unknown events", async () => {
  const previousSecret = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = "sk_test_webhook";
  const pool = {
    async query(sql) {
      assert.match(sql, /SELECT id FROM gift_orders WHERE payment_reference/);
      return { rows: [] };
    },
  };
  const paystack = {
    async verifyTransaction() {
      throw new Error("Unmatched webhook references must not be verified");
    },
  };
  const server = createApp({
    pool,
    jwtSecret: "a".repeat(32),
    paystack,
    emailService: {},
  }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  try {
    const body = JSON.stringify({ event: "charge.success", data: { reference: "gift_unknown" } });
    const response = await fetch(`http://127.0.0.1:${address.port}/api/payments/paystack-webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-paystack-signature": createHmac("sha512", process.env.PAYSTACK_SECRET_KEY).update(body).digest("hex"),
      },
      body,
    });
    assert.equal(response.status, 200);

    const invalid = await fetch(`http://127.0.0.1:${address.port}/api/payments/paystack-webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-paystack-signature": "invalid" },
      body,
    });
    assert.equal(invalid.status, 401);
    assert.equal((await invalid.json()).code, "INVALID_WEBHOOK_SIGNATURE");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
    if (previousSecret === undefined) {
      delete process.env.PAYSTACK_SECRET_KEY;
    } else {
      process.env.PAYSTACK_SECRET_KEY = previousSecret;
    }
  }
});
