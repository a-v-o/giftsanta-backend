# GiftSanta API

Express 5 API backed by PostgreSQL. It provides verified accounts, merchant onboarding and product listings, Paystack gift checkout, wishlists, exchange invitations, and private Secret Santa assignments.

## Requirements

- Node.js 20.18 or newer
- A reachable PostgreSQL database

## Setup

1. Copy `.env.example` to `.env`. Configure `DATABASE_URL`, a `JWT_SECRET` with at least 32 random bytes, Gmail SMTP, Paystack, `ADMIN_EMAILS`, and `APP_URL`. `PORT` defaults to `3000`; set `CORS_ORIGINS` for browser clients.
2. For Gmail, enable 2-Step Verification on the sending Google account and create an App Password in its Google Account security settings. Set `GMAIL_USER` to that Gmail address and `GMAIL_APP_PASSWORD` to the generated app password; do not use your normal Google password. Keep both values only in the backend environment or deployment secret manager. The default sender is `GiftSanta <GMAIL_USER>`; if you set `EMAIL_FROM`, it must use that same Gmail account.
3. Configure `PAYSTACK_SECRET_KEY` in the backend deployment secret manager (start with a Paystack test key). Set `PLATFORM_FEE_PERCENT=10` for the agreed GiftSanta commission. Configure Paystack to send signed webhooks to `https://<api-host>/api/payments/paystack-webhook`.
4. Put the comma-separated, verified GiftSanta administrator account emails in `ADMIN_EMAILS`. These users can review merchant applications.
5. Install dependencies: `npm install`.
6. Start the API: `npm run dev`.
7. Check `http://localhost:3000/api/health`.

The API creates its tables and seeds the initial gift catalogue in the configured database when it starts. Ensure the database provider's SSL requirements are reflected in `DATABASE_URL`. If the provider uses a private CA, download its CA certificate and set `DATABASE_SSL_CA_PATH` to that file; TLS certificate validation remains enabled.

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
- `POST /products` (approved merchant) — `{ "name": "...", "price": 15000, "category": "Gift sets", "emoji": "🎁", "description": "...", "stockQuantity": 10 }`
- `GET /products/mine` (authenticated merchant)
- `PATCH /products/:id` (own product; updates details and stock)
- `GET /wishlist` (authenticated)
- `PUT /wishlist/:productId` (authenticated, idempotent)
- `DELETE /wishlist/:productId` (authenticated, idempotent)

Prices are integer Naira amounts. Product categories are `Gift sets`, `Food & treats`, `Toys`, `Home`, and `Wellness`.

### Merchants and paid gift orders

- `GET /merchants/banks` (authenticated) — Paystack Nigerian settlement banks
- `GET /merchants/me` (authenticated) — your application status
- `POST /merchants/apply` (verified account) — `{ "businessName": "...", "settlementBank": "bank-code", "accountNumber": "0123456789", "contactPhone": "+2348012345678" }`; creates a Paystack subaccount and submits the seller for review.
- `GET /admin/merchants` (administrator email from `ADMIN_EMAILS`)
- `PATCH /admin/merchants/:id` (administrator only) — `{ "status": "approved" }` or `{ "status": "rejected" }`
- `POST /orders` (authenticated) — `{ "productId": "...", "quantity": 1, "recipientName": "...", "recipientEmail": "...", "deliveryAddress": "...", "deliveryNote": "" }`; reserves stock and returns a hosted Paystack checkout URL.
- `POST /orders/:id/verify` (buyer only) — verifies payment directly with Paystack; checkout success is never trusted from the app.
- `GET /orders/mine` and `GET /orders/:id` — buyer's order records
- `GET /orders/merchant` — paid orders for the signed-in merchant, including recipient delivery instructions
- `PATCH /orders/merchant/:id/status` — merchant moves an order from paid → processing → shipped → delivered
- `POST /payments/paystack-webhook` — signed Paystack charge event endpoint; configure this URL in the Paystack dashboard.

The configured 10% GiftSanta fee is retained by the platform; the Paystack subaccount percentage is set to the merchant's remaining 90% share. Paystack processing fees are assigned to the subaccount. Account numbers are sent directly to Paystack and are not retained by GiftSanta. Pending checkout stock is reserved for 30 minutes. Orders paid after their reservation expires are marked `refund_required` and must be refunded through Paystack; do not fulfill those orders. The merchant receives recipient address details only after payment is confirmed. GiftSanta stores them in order records for fulfillment, so configure access controls, retention, privacy notice, and support/refund operations before production. Product images and delivery-carrier integrations are not included in this MVP.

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

Exchange creation emails each invitee a summary and `APP_URL` link. Verification, exchange invitation, and paid-order emails are sent through Gmail SMTP using Nodemailer. Delivery is reported in the create response; organizers can retry failed messages from the exchange details. Invitees must register or sign in with the invited address and verify ownership before they can access or join an exchange. Configure a real secret manager, HTTPS, backups, and production CORS origins before deployment.

## App integration

The Expo app is connected to the account, profile, catalogue, wishlist, merchant, order, and exchange endpoints above. Its API base URL can be set with `EXPO_PUBLIC_API_URL`, including the `/api` suffix (for example, `http://192.168.1.10:3000/api`). In Expo development, the app otherwise detects the development server host; use a LAN-reachable address on physical devices and HTTPS for deployed environments. Browser clients also need their origin listed in `CORS_ORIGINS`.

When creating an exchange, enter invitees one per line as `Name, email` and use an ISO `YYYY-MM-DD` exchange date. Invitees receive an email and can join after signing in with the same verified email address. In the app, users apply for merchant status from Profile; an administrator must approve them before they can publish products. Buyers select a purchasable product, provide the recipient's delivery details, and pay through hosted Paystack checkout.

## Tests

Run `npm test` for the API smoke, matching invariant, and input validation tests.
