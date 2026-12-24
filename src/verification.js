import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export function createVerificationCode() {
  return String(randomInt(100_000, 1_000_000));
}

export function hashVerificationCode(secret, userId, email, purpose, code) {
  return createHmac("sha256", secret)
    .update(`${userId}:${email}:${purpose}:${code}`)
    .digest("hex");
}

export function matchesVerificationCode(secret, verification, code) {
  const actual = Buffer.from(hashVerificationCode(
    secret,
    verification.user_id,
    verification.email,
    verification.purpose,
    code,
  ), "hex");
  const expected = Buffer.from(verification.code_hash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function issueVerificationCode(pool, emailService, secret, user, purpose) {
  const code = createVerificationCode();
  const email = purpose === "email_change" ? user.pending_email : user.email;
  await pool.query(
    `INSERT INTO email_verification_codes
       (user_id, email, purpose, code_hash, expires_at, attempt_count, updated_at)
     VALUES ($1, $2, $3, $4, now() + interval '10 minutes', 0, now())
     ON CONFLICT (user_id) DO UPDATE SET
       email = EXCLUDED.email,
       purpose = EXCLUDED.purpose,
       code_hash = EXCLUDED.code_hash,
       expires_at = EXCLUDED.expires_at,
       attempt_count = 0,
       updated_at = now()`,
    [user.id, email, purpose, hashVerificationCode(secret, user.id, email, purpose, code)],
  );
  await emailService.sendVerificationCode({ to: email, name: user.name, code });
}
