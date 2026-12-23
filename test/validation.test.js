import test from "node:test";
import assert from "node:assert/strict";
import { exchangeSchema, profileSchema } from "../src/validation.js";

const validExchange = {
  name: "The Christmas Crew",
  budget: 25000,
  date: "2030-12-25",
  invitees: [{ name: "Tobi", email: "Tobi@example.com" }],
};

test("normalizes invitee emails for account matching", () => {
  const result = exchangeSchema.safeParse(validExchange);
  assert.equal(result.success, true);
  assert.equal(result.data.invitees[0].email, "tobi@example.com");
});

test("rejects duplicate invitees after email normalization", () => {
  const result = exchangeSchema.safeParse({
    ...validExchange,
    invitees: [
      { name: "Tobi", email: "tobi@example.com" },
      { name: "Tobias", email: "TOBI@example.com" },
    ],
  });
  assert.equal(result.success, false);
});

test("rejects invalid calendar dates and empty profile updates", () => {
  assert.equal(exchangeSchema.safeParse({ ...validExchange, date: "2030-02-30" }).success, false);
  assert.equal(profileSchema.safeParse({}).success, false);
});
