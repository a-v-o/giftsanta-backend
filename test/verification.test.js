import test from "node:test";
import assert from "node:assert/strict";
import { createVerificationCode, hashVerificationCode, matchesVerificationCode } from "../src/verification.js";

test("verification codes are six digits and hashes are bound to account, address, and purpose", () => {
  const code = createVerificationCode();
  const verification = {
    user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    email: "ada@example.com",
    purpose: "signup",
    code_hash: hashVerificationCode(
      "secret".repeat(6),
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "ada@example.com",
      "signup",
      code,
    ),
  };

  assert.match(code, /^\d{6}$/);
  assert.equal(matchesVerificationCode("secret".repeat(6), verification, code), true);
  assert.equal(matchesVerificationCode("secret".repeat(6), verification, "000000" === code ? "000001" : "000000"), false);
  assert.equal(
    matchesVerificationCode(
      "secret".repeat(6),
      { ...verification, purpose: "email_change" },
      code,
    ),
    false,
  );
});
