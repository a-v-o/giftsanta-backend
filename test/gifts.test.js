import test from "node:test";
import assert from "node:assert/strict";
import { createAccessToken } from "../src/auth.js";
import { createApp } from "../src/app.js";

test("uploads products without merchant approval and records a gift for a verified account", async () => {
  const secret = "a".repeat(32);
  const giverId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const recipientId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const productId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const giftId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const users = {
    [giverId]: { id: giverId, name: "Giver", email: "giver@example.test", email_verified_at: new Date() },
  };
  let giftCreated = false;
  let giftNotification;
  const pool = {
    async query(sql, values = []) {
      const statement = sql.trim();
      if (statement === "SELECT id, name, email, email_verified_at FROM users WHERE id = $1") {
        return { rows: users[values[0]] ? [{ ...users[values[0]] }] : [] };
      }
      if (statement.startsWith("INSERT INTO products")) {
        assert.deepEqual(values, ["Gift basket", null, "Gift sets", "🎁", "A thoughtful basket", giverId]);
        return { rows: [{
          id: productId,
          name: values[0],
          price: values[1],
          category: values[2],
          emoji: values[3],
          description: values[4],
          created_by: values[5],
        }] };
      }
      if (statement.includes("SELECT id, name, email") && statement.includes("lower(email)")) {
        const recipient = Object.values(users).find(user => user.email === values[0] && user.email_verified_at);
        return { rows: recipient ? [{ ...recipient }] : [] };
      }
      if (statement.startsWith("SELECT id, name FROM products")) {
        return { rows: values[0] === productId ? [{ id: productId, name: "Gift basket" }] : [] };
      }
      if (statement.startsWith("INSERT INTO gifts")) {
        assert.deepEqual(values, [productId, giverId, recipientId]);
        giftCreated = true;
        return { rows: [{ id: giftId, created_at: new Date("2026-12-25T12:00:00Z") }] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
  };
  const emailService = {
    async sendVerificationCode() {},
    async sendExchangeInvitation() {},
    async sendGiftNotification(message) {
      giftNotification = message;
    },
  };
  const server = createApp({ pool, jwtSecret: secret, emailService }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/api`;
  const headers = {
    authorization: `Bearer ${createAccessToken(giverId, secret)}`,
    "content-type": "application/json",
  };

  try {
    const uploaded = await fetch(`${baseUrl}/products`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Gift basket",
        category: "Gift sets",
        description: "A thoughtful basket",
      }),
    });
    assert.equal(uploaded.status, 201);
    assert.equal((await uploaded.json()).product.price, null);

    users[recipientId] = {
      id: recipientId,
      name: "Recipient",
      email: "recipient@example.test",
      email_verified_at: new Date(),
    };
    const recorded = await fetch(`${baseUrl}/gifts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ productId, recipientEmail: "RECIPIENT@example.test" }),
    });
    assert.equal(recorded.status, 201);
    assert.deepEqual(await recorded.json(), {
      gift: { id: giftId, created_at: "2026-12-25T12:00:00.000Z", notificationSent: true },
    });
    assert.equal(giftCreated, true);
    assert.deepEqual(giftNotification, {
      to: "recipient@example.test",
      recipientName: "Recipient",
      giverName: "Giver",
      giverEmail: "giver@example.test",
      productName: "Gift basket",
    });

    const selfGift = await fetch(`${baseUrl}/gifts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ productId, recipientEmail: "giver@example.test" }),
    });
    assert.equal(selfGift.status, 400);
    assert.equal((await selfGift.json()).code, "CANNOT_GIFT_SELF");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
