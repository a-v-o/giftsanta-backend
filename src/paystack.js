import { AppError } from "./errors.js";

const PAYSTACK_API = "https://api.paystack.co";

export function createPaystackService({
  secretKey = process.env.PAYSTACK_SECRET_KEY,
  fetchImpl = globalThis.fetch,
} = {}) {
  async function request(path, method, body) {
    if (!secretKey) {
      throw new AppError(503, "PAYMENTS_NOT_CONFIGURED", "Payments are not configured yet.");
    }

    let response;
    try {
      response = await fetchImpl(`${PAYSTACK_API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${secretKey}`,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      console.error("Paystack API request failed before receiving a response");
      throw new AppError(503, "PAYMENT_PROVIDER_UNAVAILABLE", "The payment provider is temporarily unavailable.");
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new AppError(503, "PAYMENT_PROVIDER_ERROR", "The payment provider returned an invalid response.");
    }
    if (!response.ok || payload.status !== true) {
      console.error("Paystack API request was rejected", { status: response.status });
      throw new AppError(502, "PAYMENT_PROVIDER_ERROR", "The payment provider could not complete this request.");
    }
    return payload.data;
  }

  return {
    listNigerianBanks() {
      return request("/bank?country=nigeria&currency=NGN&perPage=100", "GET");
    },

    createSubaccount({ businessName, settlementBank, accountNumber, email, contactName, contactPhone, merchantSharePercent }) {
      return request("/subaccount", "POST", {
        business_name: businessName,
        settlement_bank: settlementBank,
        account_number: accountNumber,
        percentage_charge: merchantSharePercent,
        primary_contact_email: email,
        primary_contact_name: contactName,
        primary_contact_phone: contactPhone,
      });
    },

    initializeTransaction({ email, amountKobo, reference, subaccountCode, callbackUrl, orderId }) {
      return request("/transaction/initialize", "POST", {
        email,
        amount: amountKobo,
        currency: "NGN",
        reference,
        subaccount: subaccountCode,
        bearer: "subaccount",
        callback_url: callbackUrl,
        metadata: { order_id: orderId },
      });
    },

    verifyTransaction(reference) {
      return request(`/transaction/verify/${encodeURIComponent(reference)}`, "GET");
    },
  };
}
