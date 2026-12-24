import test from "node:test";
import assert from "node:assert/strict";
import { createAccessToken } from "../src/auth.js";
import { createApp } from "../src/app.js";

test("sends exchange invitations and lets only the organizer retry failed delivery", async () => {
  const secret = "a".repeat(32);
  const organizerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherUserId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const exchangeId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const invitationId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const organizer = {
    id: organizerId,
    name: "Organizer",
    email: "organizer@example.com",
    email_verified_at: new Date(),
  };
  const otherUser = {
    id: otherUserId,
    name: "Other",
    email: "other@example.com",
    email_verified_at: new Date(),
  };
  const exchange = {
    id: exchangeId,
    name: "Holiday Crew",
    budget: 20000,
    exchange_date: "2030-12-25",
    status: "open",
    created_at: new Date(),
  };
  const invitee = {
    id: invitationId,
    invitee_name: "Ada",
    invitee_email: "ada@example.com",
    exchange_id: exchangeId,
    exchange_name: exchange.name,
    budget: exchange.budget,
    exchange_date: exchange.exchange_date,
    organizer_name: organizer.name,
    accepted_at: null,
    email_sent_at: null,
  };
  let shouldFailDelivery = true;
  const sentEmails = [];
  const pool = {
    async query(sql, values = []) {
      const statement = sql.trim();
      if (statement.startsWith("SELECT id, name, email, email_verified_at FROM users WHERE id = $1")) {
        const user = values[0] === organizerId ? organizer : values[0] === otherUserId ? otherUser : null;
        return { rows: user ? [{ ...user }] : [] };
      }
      if (statement.startsWith("SELECT invitation.id")) {
        return {
          rows: values[2] === organizerId && values[0] === invitationId && values[1] === exchangeId
            ? [{ ...invitee }]
            : [],
        };
      }
      if (statement.startsWith("UPDATE exchange_invitations SET email_sent_at")) {
        invitee.email_sent_at = new Date();
        return { rows: [] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
    async connect() {
      return {
        query: async (sql, values = []) => {
          const statement = sql.trim();
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
          if (statement.startsWith("INSERT INTO exchanges")) return { rows: [{ ...exchange }] };
          if (statement.startsWith("INSERT INTO exchange_members")) return { rows: [] };
          if (statement.startsWith("INSERT INTO exchange_invitations")) return { rows: [{ ...invitee }] };
          throw new Error(`Unexpected transaction query: ${statement}`);
        },
        release() {},
      };
    },
  };
  const emailService = {
    async sendVerificationCode() {},
    async sendExchangeInvitation(message) {
      sentEmails.push(message);
      if (shouldFailDelivery) {
        shouldFailDelivery = false;
        const error = new Error("SMTP delivery unavailable");
        error.code = "EMAIL_DELIVERY_FAILED";
        throw error;
      }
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
  const post = (path, userId, body = {}) => fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${createAccessToken(userId, secret)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  try {
    const created = await post("/exchanges", organizerId, {
      name: exchange.name,
      budget: exchange.budget,
      date: exchange.exchange_date,
      invitees: [{ name: invitee.invitee_name, email: invitee.invitee_email }],
    });
    assert.equal(created.status, 201);
    assert.deepEqual((await created.json()).invitationDelivery, { sent: 0, failed: 1 });
    assert.equal(invitee.email_sent_at, null);
    assert.equal(sentEmails[0].to, invitee.invitee_email);

    const forbiddenResend = await post(
      `/exchanges/${exchangeId}/invitations/${invitationId}/resend`,
      otherUserId,
    );
    assert.equal(forbiddenResend.status, 404);

    const retry = await post(`/exchanges/${exchangeId}/invitations/${invitationId}/resend`, organizerId);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { sent: true });
    assert.ok(invitee.email_sent_at);
    assert.equal(sentEmails.length, 2);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
