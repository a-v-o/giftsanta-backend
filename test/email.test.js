import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../src/errors.js";
import { createGmailEmailService } from "../src/email.js";

test("sends verification email through Gmail SMTP with escaped content", async () => {
  let transportOptions;
  let message;
  const emailService = createGmailEmailService({
    gmailUser: "gifts@gmail.com",
    appPassword: "test-app-password",
    createTransport: options => {
      transportOptions = options;
      return {
        async sendMail(input) {
          message = input;
        },
      };
    },
  });

  await emailService.sendVerificationCode({
    to: "ada@example.com",
    name: "Ada <script>",
    code: "123456",
  });

  assert.deepEqual(transportOptions, {
    service: "gmail",
    auth: { user: "gifts@gmail.com", pass: "test-app-password" },
  });
  assert.equal(message.from, "GiftSanta <gifts@gmail.com>");
  assert.equal(message.to, "ada@example.com");
  assert.match(message.html, /Ada &lt;script&gt;/);
  assert.doesNotMatch(message.html, /Ada <script>/);
  assert.match(message.text, /123456/);
});

test("returns explicit configuration and delivery errors", async () => {
  const unconfigured = createGmailEmailService({ gmailUser: "", appPassword: "" });
  await assert.rejects(
    unconfigured.sendVerificationCode({ to: "ada@example.com", name: "Ada", code: "123456" }),
    error => error instanceof AppError && error.code === "EMAIL_DELIVERY_UNAVAILABLE",
  );

  const rejected = createGmailEmailService({
    gmailUser: "gifts@gmail.com",
    appPassword: "test-app-password",
    createTransport: () => ({
      async sendMail() {
        throw new Error("SMTP delivery rejected");
      },
    }),
  });
  await assert.rejects(
    rejected.sendExchangeInvitation({
      to: "ada@example.com",
      inviteeName: "Ada",
      organizerName: "Tobi",
      exchangeName: "Holiday crew",
      budget: 25000,
      date: "2030-12-25",
    }),
    error => error instanceof AppError && error.code === "EMAIL_DELIVERY_FAILED",
  );
});

test("escapes user-supplied exchange details in invitation email HTML", async () => {
  let message;
  const emailService = createGmailEmailService({
    gmailUser: "gifts@gmail.com",
    appPassword: "test-app-password",
    appUrl: "https://app.example.com",
    createTransport: () => ({
      async sendMail(input) {
        message = input;
      },
    }),
  });

  await emailService.sendExchangeInvitation({
    to: "ada@example.com",
    inviteeName: "Ada",
    organizerName: "<img src=x>",
    exchangeName: "Crew <script>",
    budget: 25000,
    date: "2030-12-25",
  });

  assert.match(message.html, /&lt;img src=x&gt;/);
  assert.match(message.html, /Crew &lt;script&gt;/);
  assert.doesNotMatch(message.html, /<script>/);
  assert.match(message.html, /https:\/\/app\.example\.com/);
});

test("notifies gift recipients and allows replies to the giver", async () => {
  let message;
  const emailService = createGmailEmailService({
    gmailUser: "gifts@gmail.com",
    appPassword: "test-app-password",
    createTransport: () => ({
      async sendMail(input) {
        message = input;
      },
    }),
  });

  await emailService.sendGiftNotification({
    to: "recipient@example.com",
    recipientName: "Recipient",
    giverName: "Giver",
    giverEmail: "giver@example.com",
    productName: "<Gift idea>",
  });

  assert.equal(message.to, "recipient@example.com");
  assert.equal(message.replyTo, "giver@example.com");
  assert.match(message.html, /&lt;Gift idea&gt;/);
  assert.match(message.text, /GiftSanta does not process payments/);
});
