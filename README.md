# KrishiHaat — Farm-to-Home Harvest Pre-Order Platform

**Purpose:** KrishiHaat is a full-stack, role-based platform where verified farmer groups (Operators) sell an upcoming harvest directly to city buyers before it is picked. Buyers pre-order and pay online; Operators manage batches and orders; Admin manages crops, verifies operators, and monitors analytics.

**Live URL:** _Not deployed yet — placeholder. Add your deployed frontend/backend URLs here when available._

**Admin Credentials (demo):** `admin@krishihaat.com` / `Password123` _(demo only, never use in production)_

---

## Main Features and User Roles

- **Buyer (User):** Browse open harvest batches, place pre-orders, pay online, track order status, leave reviews.
- **Operator:** Create and manage harvest batches, view batch orders, track sales stats, update batch status (dispatched / delivered / cancelled).
- **Admin:** Manage crop catalog, verify operator accounts, monitor platform analytics and revenue.

**Key features:**
- Harvest batch lifecycle: open → dispatched → delivered / cancelled
- Atomic inventory protection (no overselling)
- Stripe Checkout payment integration (test mode by default)
- Google Gemini AI assistant (crop/batch recommendations, help)
- Rating & review system (one review per delivered order)
- Search, filter, sort, and server-side pagination for batches

---

## Technologies and Important npm Packages

| Layer | Technology |
|---|---|
| Runtime | Node.js (Express 5) |
| Language | TypeScript |
| Database | MongoDB (Mongoose 9) |
| Auth | Better Auth + JWT |
| Payments | Stripe |
| AI | Google Gemini (`@google/genai`) |
| Frontend | React / Vite (separate repo) |

**Important backend packages:** `express`, `mongoose`, `better-auth`, `@better-auth/mongo-adapter`, `stripe`, `@google/genai`, `cors`, `dotenv`, `jsonwebtoken`, `tsx`, `typescript`

---

## Backend Setup

```bash
cd server
cp .env.example .env
# Edit .env with your MongoDB URI, secrets, etc.
npm install
```

## Build, Start, and Seed

```bash
# Type-check
npx tsc --noEmit

# Build
npm run build

# Start (production)
npm run start

# Start (dev, watch mode)
npm run dev

# Seed demo data (requires explicit confirmation flag)
npm run seed -- --confirm
```

> The seed script requires `NODE_ENV !== production` and the `--confirm` flag to protect real databases.

---

## Gemini AI Feature

The platform includes an AI assistant powered by Google Gemini (`gemini-3.8-flash`). It helps buyers discover crops/batches and assists operators. The Gemini API key is stored server-side only (`GEMINI_API_KEY` in `.env`) and is never exposed to the client. The assistant receives real database context (active crops and open batches) to provide relevant answers.

---

## Deployment Documentation

### Environment Variables

**Backend (.env):**
| Variable | Description |
|---|---|
| `PORT` | Server port (default 5000) |
| `MONGODB_URI` | MongoDB connection string (must be a replica set for transactions) |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowed frontend origins |
| `BETTER_AUTH_SECRET` | Random secret ≥32 chars |
| `BETTER_AUTH_URL` | Public URL of the backend |
| `TRUSTED_ORIGINS` | Comma-separated trusted origins for Better Auth |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth credentials |
| `JWT_SECRET` | Random secret ≥32 chars for API tokens |
| `GEMINI_API_KEY` | Google Gemini API key (server-side only) |
| `PAYMENT_GATEWAY` | `stripe` |
| `PAYMENT_STRIPE_ENABLED` | `true` to enable Stripe |
| `PAYMENT_STRIPE_TEST_MODE` | `true` for test mode |
| `STRIPE_SECRET_KEY` | Stripe secret key (`sk_test_...` or `sk_live_...`) |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret (`whsec_...`) |
| `FRONTEND_URL` | Deployed frontend URL (for redirects) |
| `SERVER_PUBLIC_URL` | Deployed backend URL (for webhooks) |

**Frontend (.env.local):**
| Variable | Description |
|---|---|
| `VITE_API_BASE_URL` | Backend API base URL |

### Production CORS

Set `CORS_ALLOWED_ORIGINS` to your deployed frontend origin(s), e.g. `https://krishihaat.vercel.app`. The Express CORS middleware uses this list with `credentials: true`.

### BetterAuth Trusted Origins

Set `TRUSTED_ORIGINS` to match your frontend origin(s). Better Auth uses these for CSRF protection and cookie handling.

### Stripe Webhook

- **Endpoint:** `POST {SERVER_PUBLIC_URL}/api/payments/webhooks/stripe`
- **Required events:** `checkout.session.completed`, `charge.refunded`
- Configure the webhook URL in the Stripe Dashboard and copy the signing secret to `STRIPE_WEBHOOK_SECRET`.

### Stripe Redirect Configuration

Set `FRONTEND_URL` to your deployed frontend. The checkout session uses:
- `success_url`: `{FRONTEND_URL}/payment/success?tran_id={tran_id}`
- `fail_url`: `{FRONTEND_URL}/payment/fail?tran_id={tran_id}`
- `cancel_url`: `{FRONTEND_URL}/payment/cancel?tran_id={tran_id}`

### Deployment Steps

1. Provision a MongoDB Atlas replica set (required for multi-document transactions).
2. Set all environment variables in your hosting platform.
3. Run `npm run build` to compile TypeScript.
4. Run `npm run start` to launch the server.
5. Configure Stripe webhook pointing to your deployed backend.
6. Seed demo data (optional): `npm run seed -- --confirm`.

### Health Check

Verify the server is running by visiting `{SERVER_PUBLIC_URL}/` or checking the API health endpoint. Ensure MongoDB connection succeeds and indexes are created on startup.
