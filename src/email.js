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

  async function send({ to, subject, html, text, replyTo }) {
    if (!gmailUser || !appPassword || !sender) {
      throw new AppError(503, "EMAIL_DELIVERY_UNAVAILABLE", "Email delivery is not configured. Please try again later.");
    }

    try {
      if (!transporter) {
        transporter = createTransport({
          service: "gmail",
          auth: { user: gmailUser, pass: appPassword.replace(/\s/g, "") },
        });
      }
      await transporter.sendMail({
        from: sender,
        to,
        subject,
        html,
        text,
        ...(replyTo ? { replyTo } : {}),
      });
    } catch (error) {
      console.error("Gmail SMTP delivery failed", {
        code: error?.code ?? "SMTP_ERROR",
        responseCode: error?.responseCode ?? null,
        command: error?.command ?? null,
      });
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

    sendGiftNotification({ to, recipientName, giverName, giverEmail, productName }) {
      const safeRecipientName = escapeHtml(recipientName);
      const safeGiverName = escapeHtml(giverName);
      const safeProductName = escapeHtml(productName);
      return send({
        to,
        replyTo: giverEmail,
        subject: `${giverName} sent you a gift idea on GiftSanta`,
        html: emailDocument(`<h1 style="font-size:22px">A gift for you</h1><p>Hello ${safeRecipientName}, ${safeGiverName} recorded a gift for you on GiftSanta:</p><p><strong>${safeProductName}</strong></p><p>Connect with ${safeGiverName} to arrange the gift. GiftSanta does not process payments or delivery.</p>`),
        text: `Hello ${recipientName}, ${giverName} recorded a gift for you on GiftSanta: ${productName}. Connect with ${giverName} to arrange the gift. GiftSanta does not process payments or delivery.`,
      });
    },
  };
}
