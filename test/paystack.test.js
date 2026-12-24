import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../src/errors.js";
import { createPaystackService } from "../src/paystack.js";

test("sends authenticated Paystack subaccount and checkout requests", async () => {
  const requests = [];
  const responses = [
    { status: true, data: { subaccount_code: "ACCT_test" } },
    { status: true, data: { authorization_url: "https://checkout.paystack.com/example" } },
    { status: true, data: { status: "success", reference: "gift_ref", amount: 300000, currency: "NGN" } },
    { status: true, data: [{ name: "Example Bank", code: "001" }] },
  ];
  const service = createPaystackService({
    secretKey: "sk_test_example",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => responses.shift() };
    },
  });

  const subaccount = await service.createSubaccount({
    businessName: "Ada's Gifts",
    settlementBank: "001",
    accountNumber: "1234567890",
    email: "merchant@example.test",
    contactName: "Ada",
    contactPhone: "+2348012345678",
    merchantSharePercent: 90,
  });
  assert.equal(subaccount.subaccount_code, "ACCT_test");

  const checkout = await service.initializeTransaction({
    email: "buyer@example.test",
    amountKobo: 300000,
    reference: "gift_ref",
    subaccountCode: "ACCT_test",
    callbackUrl: "https://giftsanta.example",
    orderId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  });
  assert.equal(checkout.authorization_url, "https://checkout.paystack.com/example");

  const transaction = await service.verifyTransaction("gift_ref");
  assert.equal(transaction.status, "success");
  const banks = await service.listNigerianBanks();
  assert.equal(banks[0].code, "001");

  assert.equal(requests[0].url, "https://api.paystack.co/subaccount");
  assert.equal(requests[0].options.headers.Authorization, "Bearer sk_test_example");
  assert.equal(JSON.parse(requests[0].options.body).percentage_charge, 90);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    email: "buyer@example.test",
    amount: 300000,
    currency: "NGN",
    reference: "gift_ref",
    subaccount: "ACCT_test",
    bearer: "subaccount",
    callback_url: "https://giftsanta.example",
    metadata: { order_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
  });
  assert.match(requests[2].url, /\/transaction\/verify\/gift_ref$/);
});

test("does not make Paystack calls without a backend secret key", async () => {
  const service = createPaystackService({ secretKey: "" });
  await assert.rejects(
    service.verifyTransaction("gift_ref"),
    error => error instanceof AppError && error.code === "PAYMENTS_NOT_CONFIGURED",
  );
});
