import { z } from "zod";
import { AppError } from "./errors.js";

export const PRODUCT_CATEGORIES = ["Gift sets", "Food & treats", "Toys", "Home", "Wellness"];

const normalizedEmail = z.string().trim().email().max(254).transform(value => value.toLowerCase());
const displayName = z.string().trim().min(1).max(80);
const password = z.string()
  .min(12)
  .max(72)
  .refine(value => Buffer.byteLength(value, "utf8") <= 72, "Password must be at most 72 bytes");

export const emailSchema = z.object({
  email: normalizedEmail,
}).strict();

export const emailVerificationSchema = z.object({
  email: normalizedEmail,
  code: z.string().regex(/^\d{6}$/),
}).strict();

export const registerSchema = z.object({
  name: displayName,
  email: normalizedEmail,
  password,
}).strict();

export const loginSchema = z.object({
  email: normalizedEmail,
  password: z.string().min(1).max(72),
}).strict();

export const profileSchema = z.object({
  name: displayName.optional(),
  email: normalizedEmail.optional(),
}).strict().refine(value => Object.keys(value).length > 0, "Provide a name or email to update");

export const productSchema = z.object({
  name: z.string().trim().min(1).max(120),
  price: z.number().int().safe().positive().max(50_000_000).nullable().optional(),
  category: z.enum(PRODUCT_CATEGORIES),
  emoji: z.string().trim().min(1).max(8).default("🎁"),
  description: z.string().trim().max(500).default(""),
}).strict();

export const giftSchema = z.object({
  productId: z.string().uuid(),
  recipientEmail: normalizedEmail,
}).strict();

const invitationSchema = z.object({
  name: displayName,
  email: normalizedEmail,
}).strict();

export const exchangeSchema = z.object({
  name: z.string().trim().min(1).max(100),
  budget: z.number().int().safe().positive().max(50_000_000),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
  }, "Date must be a valid YYYY-MM-DD date"),
  invitees: z.array(invitationSchema).min(1).max(200),
}).strict().superRefine(({ invitees }, context) => {
  const seen = new Set();
  invitees.forEach((invitee, index) => {
    if (seen.has(invitee.email)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["invitees", index, "email"],
        message: "Invitee emails must be unique",
      });
    }
    seen.add(invitee.email);
  });
});

export const productQuerySchema = z.object({
  search: z.string().trim().max(100).default(""),
  category: z.enum(PRODUCT_CATEGORIES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const idParamSchema = z.object({ id: z.string().uuid() });
export const invitationParamSchema = z.object({
  id: z.string().uuid(),
  invitationId: z.string().uuid(),
});

export function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, "VALIDATION_ERROR", "Request validation failed", result.error.flatten());
  }
  return result.data;
}
