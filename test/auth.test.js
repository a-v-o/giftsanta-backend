import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";

test("new accounts must verify their email before receiving an authenticated session", async () => {
  const user = {};
  const verification = {};
  const mail = {};
  const pool = {
    async query(sql, values = []) {
      const statement = sql.trim();
      if (statement.startsWith("SELECT id, name, email, pending_email")) {
        return { rows: user.email === values[0] ? [{ ...user, pending_email: null }] : [] };
      }
      if (statement.startsWith("INSERT INTO users")) {
        Object.assign(user, {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          name: values[0],
          email: values[1],
          password_hash: values[2],
          email_verified_at: null,
        });
        return { rows: [{ id: user.id, name: user.name, email: user.email, email_verified_at: null }] };
      }
      if (statement.startsWith("INSERT INTO email_verification_codes")) {
        Object.assign(verification, {
          user_id: values[0],
          email: values[1],
          purpose: values[2],
          code_hash: values[3],
          expires_at: new Date(Date.now() + 10 * 60 * 1000),
          attempt_count: 0,
        });
        return { rows: [] };
      }
      if (statement.startsWith("SELECT id, name, email, password_hash, email_verified_at FROM users")) {
        return { rows: user.email === values[0] ? [{ ...user }] : [] };
      }
      if (statement.startsWith("SELECT id FROM users")) {
        return { rows: [] };
      }
      if (statement.startsWith("UPDATE users SET")) {
        user.name = values[1] ?? user.name;
        user.pending_email = values[2] ?? user.pending_email;
        return { rows: [{ id: user.id, name: user.name, email: user.email, pending_email: user.pending_email ?? null }] };
      }
      if (statement.startsWith("SELECT id, name, email, email_verified_at FROM users WHERE id = $1")) {
        return { rows: user.id === values[0] ? [{ ...user }] : [] };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
    async connect() {
      return {
        query: async (sql, values = []) => {
          const statement = sql.trim();
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
          if (statement.startsWith("SELECT code.user_id")) {
            return { rows: verification.email === values[0] ? [{ ...verification, name: user.name, current_email: user.email, pending_email: user.pending_email ?? null }] : [] };
          }
          if (statement.startsWith("UPDATE email_verification_codes")) {
            verification.attempt_count += 1;
            return { rows: [] };
          }
          if (statement.startsWith("UPDATE users") && statement.includes("SET email_verified_at = now()")) {
            if (user.id !== values[0] || user.email !== values[1]) return { rows: [] };
            user.email_verified_at = new Date();
            return { rows: [{ id: user.id, name: user.name, email: user.email }] };
          }
          if (statement.startsWith("UPDATE users") && statement.includes("SET email = pending_email")) {
            if (user.id !== values[0] || user.pending_email !== values[1]) return { rows: [] };
            user.email = user.pending_email;
            user.pending_email = null;
            user.email_verified_at = new Date();
            return { rows: [{ id: user.id, name: user.name, email: user.email }] };
          }
          if (statement.startsWith("DELETE FROM email_verification_codes")) {
            Object.keys(verification).forEach(key => delete verification[key]);
            return { rows: [] };
          }
          throw new Error(`Unexpected transaction query: ${statement}`);
        },
        release() {},
      };
    },
  };
  const emailService = {
    async sendVerificationCode(message) {
      mail.verification = message;
    },
    async sendExchangeInvitation() {},
  };
  const jwtSecret = "a".repeat(32);
  const server = createApp({ pool, jwtSecret, emailService }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/api`;
  const post = (path, body) => fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  try {
    const registration = await post("/auth/register", {
      name: "Ada",
      email: "Ada@example.com",
      password: "a-very-long-password",
    });
    assert.equal(registration.status, 202);
    assert.deepEqual(await registration.json(), {
      verificationRequired: true,
      email: "ada@example.com",
    });
    assert.equal(mail.verification.to, "ada@example.com");
    assert.match(mail.verification.code, /^\d{6}$/);

    const resend = await post("/auth/resend-verification", { email: "ada@example.com" });
    assert.equal(resend.status, 202);
    assert.equal(mail.verification.to, "ada@example.com");

    const unverifiedLogin = await post("/auth/login", {
      email: "ada@example.com",
      password: "a-very-long-password",
    });
    assert.equal(unverifiedLogin.status, 403);
    assert.equal((await unverifiedLogin.json()).code, "EMAIL_NOT_VERIFIED");

    const invalidCode = mail.verification.code === "000000" ? "000001" : "000000";
    const rejectedVerification = await post("/auth/verify-email", { email: "ada@example.com", code: invalidCode });
    assert.equal(rejectedVerification.status, 400);
    assert.equal(verification.attempt_count, 1);

    const verified = await post("/auth/verify-email", {
      email: "ada@example.com",
      code: mail.verification.code,
    });
    assert.equal(verified.status, 200);
    const session = await verified.json();
    assert.equal(session.user.email, "ada@example.com");
    assert.equal(typeof session.token, "string");

    const profile = await fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${session.token}` },
    });
    assert.equal(profile.status, 200);
    assert.equal((await profile.json()).user.id, user.id);

    const emailChange = await fetch(`${baseUrl}/users/me`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${session.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: "new-ada@example.com" }),
    });
    assert.equal(emailChange.status, 200);
    assert.equal((await emailChange.json()).emailVerificationRequired, true);
    assert.equal(mail.verification.to, "new-ada@example.com");

    const confirmedEmailChange = await post("/auth/verify-email", {
      email: "new-ada@example.com",
      code: mail.verification.code,
    });
    assert.equal(confirmedEmailChange.status, 200);
    assert.equal((await confirmedEmailChange.json()).user.email, "new-ada@example.com");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
