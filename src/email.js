import nodemailer from "nodemailer";
import { AppError } from "./errors.js";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function emailDocument(content) {
  return `<!doctype html><html><body style="margin:0;padding:32px;background:#fffaf7;font-family:Arial,sans-serif;color:#342727"><main style="max-width:520px;margin:auto;padding:28px;background:#fff;border:1px solid #f2e8e2;border-radius:18px">${content}<p style="margin-top:28px;color:#927f7f;font-size:12px">GiftSanta</p></main></body></html>`;
}

export function createGmailEmailService({
  gmailUser = process.env.GMAIL_USER,
  appPassword = process.env.GMAIL_APP_PASSWORD,
  from = process.env.EMAIL_FROM,
  appUrl = process.env.APP_URL,
  createTransport = nodemailer.createTransport,
} = {}) {
  const sender = from || (gmailUser ? `GiftSanta <${gmailUser}>` : "");
  let transporter;

  async function send({ to, subject, html, text }) {
    if (!gmailUser || !appPassword || !sender) {
      throw new AppError(503, "EMAIL_DELIVERY_UNAVAILABLE", "Email delivery is not configured. Please try again later.");
    }

    try {
      if (!transporter) {
        transporter = createTransport({
          service: "gmail",
          auth: { user: gmailUser, pass: appPassword },
        });
      }
      await transporter.sendMail({
        from: sender,
        to,
        subject,
        html,
        text,
      });
    } catch {
      console.error("Gmail SMTP delivery failed");
      throw new AppError(503, "EMAIL_DELIVERY_FAILED", "Email could not be sent. Please try again later.");
    }
  }

  return {
    sendVerificationCode({ to, name, code }) {
      const safeName = escapeHtml(name);
      return send({
        to,
        subject: "Verify your GiftSanta email",
        html: emailDocument(`<h1 style="font-size:22px">Verify your email</h1><p>Hello ${safeName}, use this code to finish creating your GiftSanta account:</p><p style="font-size:30px;font-weight:bold;letter-spacing:8px;color:#b51f32">${code}</p><p>This code expires in 10 minutes. If you did not request it, you can ignore this email.</p>`),
        text: `Hello ${name}, your GiftSanta verification code is ${code}. It expires in 10 minutes. If you did not request it, ignore this email.`,
      });
    },

    sendExchangeInvitation({ to, inviteeName, organizerName, exchangeName, budget, date }) {
      const safeInviteeName = escapeHtml(inviteeName);
      const safeOrganizerName = escapeHtml(organizerName);
      const safeExchangeName = escapeHtml(exchangeName);
      const safeAppUrl = appUrl ? escapeHtml(appUrl) : null;
      const linkHtml = safeAppUrl
        ? `<p><a href="${safeAppUrl}" style="display:inline-block;padding:12px 18px;background:#b51f32;color:#fff;text-decoration:none;border-radius:10px">Open GiftSanta</a></p>`
        : "";
      const linkText = appUrl ? `\nOpen GiftSanta: ${appUrl}` : "";
      const text = `Hello ${inviteeName}, ${organizerName} invited you to ${exchangeName}.\nBudget: ₦${budget.toLocaleString("en-NG")}\nDate: ${date}\nSign in or create a GiftSanta account with this email address to view and join the invitation.${linkText}`;

      return send({
        to,
        subject: `You're invited to ${exchangeName} on GiftSanta`,
        html: emailDocument(`<h1 style="font-size:22px">You’re invited!</h1><p>Hello ${safeInviteeName}, ${safeOrganizerName} invited you to join <strong>${safeExchangeName}</strong>.</p><p>Gift budget: ₦${budget.toLocaleString("en-NG")}<br>Exchange date: ${escapeHtml(date)}</p><p>Sign in or create a GiftSanta account with this email address to view and join the invitation.</p>${linkHtml}`),
        text,
      });
    },

    sendOrderConfirmation({ to, buyerName, productName, quantity, totalAmount }) {
      const safeBuyerName = escapeHtml(buyerName);
      const safeProductName = escapeHtml(productName);
      const formattedAmount = `₦${totalAmount.toLocaleString("en-NG")}`;
      return send({
        to,
        subject: "Your GiftSanta gift order is confirmed",
        html: emailDocument(`<h1 style="font-size:22px">Gift order confirmed</h1><p>Hello ${safeBuyerName}, your payment is confirmed.</p><p><strong>${safeProductName}</strong> × ${quantity}<br>Total paid: ${formattedAmount}</p><p>The merchant will prepare and deliver your gift.</p>`),
        text: `Hello ${buyerName}, your payment is confirmed for ${productName} x ${quantity}. Total paid: ${formattedAmount}. The merchant will prepare and deliver your gift.`,
      });
    },

    sendMerchantOrder({ to, merchantName, buyerName, productName, quantity, recipientName, recipientEmail, deliveryAddress, deliveryNote }) {
      const safeMerchantName = escapeHtml(merchantName);
      const safeBuyerName = escapeHtml(buyerName);
      const safeProductName = escapeHtml(productName);
      const safeRecipientName = escapeHtml(recipientName);
      const safeRecipientEmail = escapeHtml(recipientEmail);
      const safeAddress = escapeHtml(deliveryAddress).replace(/\n/g, "<br>");
      const safeNote = escapeHtml(deliveryNote).replace(/\n/g, "<br>");
      const noteHtml = safeNote ? `<p>Gift note: ${safeNote}</p>` : "";
      return send({
        to,
        subject: `New paid GiftSanta order for ${productName}`,
        html: emailDocument(`<h1 style="font-size:22px">New paid gift order</h1><p>Hello ${safeMerchantName}, ${safeBuyerName} purchased <strong>${safeProductName}</strong> × ${quantity}.</p><p>Deliver to: ${safeRecipientName}<br>Email: ${safeRecipientEmail}<br>Address:<br>${safeAddress}</p>${noteHtml}<p>Manage the order in your GiftSanta merchant account.</p>`),
        text: `Hello ${merchantName}, ${buyerName} purchased ${productName} x ${quantity}.\nDeliver to: ${recipientName} (${recipientEmail})\nAddress: ${deliveryAddress}${deliveryNote ? `\nGift note: ${deliveryNote}` : ""}\nManage the order in your GiftSanta merchant account.`,
      });
    },
  };
}
