# GiftSanta API

Express 5 API backed by PostgreSQL. It provides account registration and login, product browsing and sharing, wishlists, exchange invitations, and private Secret Santa assignments.

## Requirements

- Node.js 20.18 or newer
- A reachable PostgreSQL database

## Setup

1. Set `DATABASE_URL` and `JWT_SECRET` in `.env`. Use at least 32 random bytes for `JWT_SECRET`; for a provider CA, save its certificate to `certs/ca.pem` and set `DATABASE_SSL_CA_PATH=./certs/ca.pem`. `PORT` defaults to `3000` and `CORS_ORIGINS` is only needed for browser clients.
2. Install dependencies: `npm install`.
3. Start the API: `npm run dev`.
4. Check `http://localhost:3000/api/health`.

The API creates its tables and seeds the initial gift catalogue in the configured database when it starts. Ensure the database provider's SSL requirements are reflected in `DATABASE_URL`. If the provider uses a private CA, download its CA certificate and set `DATABASE_SSL_CA_PATH` to that file; TLS certificate validation remains enabled.

## API

All endpoints are prefixed with `/api`. Successful JSON responses use resource wrappers such as `{ "user": ... }` or `{ "products": [...] }`. Errors use `{ "error": "...", "code": "...", "details": ... }`. Authenticated endpoints require `Authorization: Bearer <token>`.

### Accounts and profile

- `POST /auth/register` — `{ "name": "Ada", "email": "ada@example.com", "password": "a-long-password" }`
- `POST /auth/login` — `{ "email": "ada@example.com", "password": "a-long-password" }`
- `GET /auth/me`
- `GET /users/me`
- `PATCH /users/me` — update `name`, `email`, or both

Email addresses are normalized and unique without regard to case. Passwords are hashed with bcrypt and must be at least 12 characters. Access tokens expire after eight hours.

### Products and wishlist

- `GET /products?search=candle&category=Home&limit=50&offset=0`
- `GET /products/:id`
- `POST /products` (authenticated) — `{ "name": "...", "price": 15000, "category": "Gift sets", "emoji": "🎁", "description": "..." }`
- `GET /wishlist` (authenticated)
- `PUT /wishlist/:productId` (authenticated, idempotent)
- `DELETE /wishlist/:productId` (authenticated, idempotent)

Prices are integer Naira amounts. Product categories are `Gift sets`, `Food & treats`, `Toys`, `Home`, and `Wellness`.

### Exchanges and private matching

- `POST /exchanges` (authenticated) — `{ "name": "The Christmas Crew", "budget": 25000, "date": "2026-12-25", "invitees": [{ "name": "Tobi", "email": "tobi@example.com" }] }`
- `GET /exchanges` (authenticated) — exchanges you organize, joined exchanges, and invitations addressed to your account email
- `GET /exchanges/invitations` (authenticated)
- `GET /exchanges/:id` (authenticated, organizer/invitee/member only)
- `POST /exchanges/:id/join` (authenticated, must be invited using the account email)
- `POST /exchanges/:id/match` (organizer only; every invitee must have joined)
- `GET /exchanges/:id/assignment` (authenticated member only)

The organizer must invite at least one person. Matching requires at least two joined members, assigns each member to exactly one different member, and can only happen once. Assignment data is never included in exchange lists/details; each member can retrieve only their own recipient.

Invitations are discoverable after the recipient registers with the invited email; this backend does not send email. Registration does not yet verify email ownership, so add an email-verification provider before relying on email invitations in production. Likewise, configure a real secret manager, HTTPS, backups, and production CORS origins before deployment.

## App integration

The Expo app is connected to the account, profile, catalogue, wishlist, product-sharing, and exchange endpoints above. Its API base URL can be set with `EXPO_PUBLIC_API_URL`, including the `/api` suffix (for example, `http://192.168.1.10:3000/api`). In Expo development, the app otherwise detects the development server host; use a LAN-reachable address on physical devices and HTTPS for deployed environments. Browser clients also need their origin listed in `CORS_ORIGINS`.

When creating an exchange, enter invitees one per line as `Name, email` and use an ISO `YYYY-MM-DD` exchange date. Invitations become available when the invitee registers with that email address.

## Tests

Run `npm test` for the API smoke, matching invariant, and input validation tests.
