# GiftSanta API

Express 5 API backed by PostgreSQL. It provides verified accounts, community-uploaded gift ideas, wishlists, gift records and recipient notifications, exchange invitations, and private Secret Santa assignments.

## Requirements

- Node.js 20.18 or newer
- A reachable PostgreSQL database

## Setup

1. Copy `.env.example` to `.env`. Configure `DATABASE_URL`, a `JWT_SECRET` with at least 32 random bytes, Gmail SMTP, and `APP_URL`. `PORT` defaults to `3000`; set `CORS_ORIGINS` for browser clients.
2. For Gmail, enable 2-Step Verification on the sending Google account and create an App Password in its Google Account security settings. Set `GMAIL_USER` to that Gmail address and `GMAIL_APP_PASSWORD` to the generated app password; do not use your normal Google password. Keep both values only in the backend environment or deployment secret manager. The default sender is `GiftSanta <GMAIL_USER>`; if you set `EMAIL_FROM`, it must use that same Gmail account.
3. Install dependencies: `npm install`.
4. Start the API: `npm run dev`.
5. Check `http://localhost:3000/api/health`.

The API creates its tables and seeds the initial gift catalogue in the configured database when it starts. Ensure the database provider's SSL requirements are reflected in `DATABASE_URL`. If the provider uses a private CA, download its CA certificate and set `DATABASE_SSL_CA_PATH` to that file; TLS certificate validation remains enabled.

When deployed behind one trusted HTTPS reverse proxy, set `TRUST_PROXY_HOPS=1` so Express can use the proxy's client IP for rate limits. Set it to the actual number of trusted proxy hops for your host; do not set it to `true` or trust client-supplied forwarding headers when the API can be reached directly.

If signup returns an email-delivery error and no verification code arrives, check the backend deployment logs for the SMTP error code, then confirm `GMAIL_USER` and `GMAIL_APP_PASSWORD` are set in the **backend** environment. The sender account needs 2-Step Verification and a current App Password; a regular Google password will not work. The code is sent to the signup email address, and `/api/auth/resend-verification` can send a fresh code after configuration is corrected.

## API

All endpoints are prefixed with `/api`. Successful JSON responses use resource wrappers such as `{ "user": ... }` or `{ "products": [...] }`. Errors use `{ "error": "...", "code": "...", "details": ... }`. Authenticated endpoints require `Authorization: Bearer <token>`.

### Accounts and profile

- `POST /auth/register` — `{ "name": "Ada", "email": "ada@example.com", "password": "a-long-password" }`; creates an unverified account and emails a six-digit code (HTTP 202).
- `POST /auth/verify-email` — `{ "email": "ada@example.com", "code": "123456" }`; verifies the address and returns an access token.
- `POST /auth/resend-verification` — `{ "email": "ada@example.com" }`; emails a fresh code when verification is pending.
- `POST /auth/login` — `{ "email": "ada@example.com", "password": "a-long-password" }`; only verified accounts can sign in.
- `GET /auth/me`
- `GET /users/me`
- `PATCH /users/me` — update `name`; a changed `email` is held as pending until its emailed code is verified.

Email addresses are normalized and unique without regard to case. Passwords are hashed with bcrypt and must be at least 12 characters. Verification codes expire after 10 minutes, are stored as keyed hashes, allow at most five attempts, and verification/resend endpoints are rate-limited. Access tokens expire after eight hours. Existing accounts must verify their address the next time they sign in.

### Products and wishlist

- `GET /products?search=candle&category=Home&limit=50&offset=0`
- `GET /products/:id`
- `POST /products` (authenticated) — `{ "name": "...", "price": 15000, "category": "Gift sets", "emoji": "🎁", "description": "..." }`; price is an optional suggestion, not a payment.
- `GET /products/mine` (authenticated; your uploads)
- `PATCH /products/:id` (owner only; updates product details)
- `GET /wishlist` (authenticated)
- `PUT /wishlist/:productId` (authenticated, idempotent)
- `DELETE /wishlist/:productId` (authenticated, idempotent)
- `POST /gifts` (authenticated) — `{ "productId": "...", "recipientEmail": "member@example.com" }`; records a gift for a verified account and emails them.
- `GET /gifts/sent` and `GET /gifts/received` (authenticated; private records)

Suggested prices are integer Naira amounts. Product categories are `Gift sets`, `Food & treats`, `Toys`, `Home`, and `Wellness`. A gift record is an in-app acknowledgement only. GiftSanta does not process payments or coordinate purchase, shipping, or delivery. Both giver and recipient need verified accounts; recipients are notified by email and can see gifts in their profile.

### Exchanges and private matching

- `POST /exchanges` (authenticated) — `{ "name": "The Christmas Crew", "budget": 25000, "date": "2026-12-25", "invitees": [{ "name": "Tobi", "email": "tobi@example.com" }] }`
- `GET /exchanges` (authenticated) — exchanges you organize, joined exchanges, and invitations addressed to your account email
- `GET /exchanges/invitations` (authenticated)
- `GET /exchanges/:id` (authenticated, organizer/invitee/member only)
- `POST /exchanges/:id/join` (authenticated, must be invited using the account email)
- `POST /exchanges/:id/invitations/:invitationId/resend` (organizer only, pending invite only)
- `POST /exchanges/:id/match` (organizer only; every invitee must have joined)
- `GET /exchanges/:id/assignment` (authenticated member only)

The organizer must invite at least one person. Matching requires at least two joined members, assigns each member to exactly one different member, and can only happen once. Assignment data is never included in exchange lists/details; each member can retrieve only their own recipient.

Exchange creation emails each invitee a summary and `APP_URL` link. Verification, exchange invitation, and gift notification emails are sent through Gmail SMTP using Nodemailer. Delivery is reported in the create response; organizers can retry failed messages from the exchange details. Gift notifications are sent with the giver's address as the reply-to contact. Invitees must register or sign in with the invited address and verify ownership before they can access or join an exchange. Configure a real secret manager, HTTPS, backups, and production CORS origins before deployment.

## App integration

The Expo app is connected to the account, profile, community catalogue, wishlist, gift-record, and exchange endpoints above. Its API base URL can be set with `EXPO_PUBLIC_API_URL`, including the `/api` suffix (for example, `http://192.168.1.10:3000/api`). In Expo development, the app otherwise detects the development server host; use a LAN-reachable address on physical devices and HTTPS for deployed environments. Browser clients also need their origin listed in `CORS_ORIGINS`.

Upload product ideas for others to wishlist or record as gifts for existing members by email. Recipients receive an email and see gift records in their profile. Users arrange any actual purchase and delivery directly; the app has no merchant accounts or payments. Exchange invitations still use verified GiftSanta email accounts.

## Tests

Run `npm test` for API smoke, product upload, gift recording and notification, matching, email, and validation tests.
