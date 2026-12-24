import test from "node:test";
import assert from "node:assert/strict";
import { createAccessToken } from "../src/auth.js";
import { createApp } from "../src/app.js";

test("applies the configured platform fee as the complementary merchant split", async () => {
  const previousFee = process.env.PLATFORM_FEE_PERCENT;
  process.env.PLATFORM_FEE_PERCENT = "10";
  const secret = "a".repeat(32);
  const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let merchantShare;
  const pool = {
    async query(sql) {
      if (sql.startsWith("SELECT id, name, email, email_verified_at FROM users")) {
        return { rows: [{
          id: userId,
          name: "Merchant",
          email: "merchant@example.test",
          email_verified_at: new Date(),
        }] };
      }
      if (sql.startsWith("SELECT id, status FROM merchant_accounts")) {
        return { rows: [] };
      }
      if (sql.startsWith("INSERT INTO merchant_accounts")) {
        return { rows: [{
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          business_name: "Gift shop",
          status: "pending",
        }] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const paystack = {
    async createSubaccount(input) {
      merchantShare = input.merchantSharePercent;
      return { subaccount_code: "ACCT_test" };
    },
  };
  const server = createApp({
    pool,
    jwtSecret: secret,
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
    const response = await fetch(`http://127.0.0.1:${address.port}/api/merchants/apply`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${createAccessToken(userId, secret)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        businessName: "Gift shop",
        settlementBank: "001",
        accountNumber: "1234567890",
        contactPhone: "+2348012345678",
      }),
    });
    assert.equal(response.status, 201);
    assert.equal(merchantShare, 90);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
    if (previousFee === undefined) {
      delete process.env.PLATFORM_FEE_PERCENT;
    } else {
      process.env.PLATFORM_FEE_PERCENT = previousFee;
    }
  }
});
