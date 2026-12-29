# KrishiHaat — API Design (First Draft)

> **Documentation series:** 03 — API Design
> **Primary source of truth:** [`docs/00-original-requirements.md`](./00-original-requirements.md)
> **Related documents:** [`docs/01-project-overview.md`](./01-project-overview.md), [`docs/02-database-design.md`](./02-database-design.md)
> **Status:** Payment contract **finalized** (Stripe Checkout — the only active gateway in current scope; SSLCommerz is requirements-specified but outside the current scope; Step 12.1 resolves **API-03** for payments, **API-04** payment/webhook paths, **API-05**, **API-06**, **API-08** payment envelopes, **API-10**, **API-11/D22**, and `docs/02` **D22–D25**). Non-payment items marked **Proposed** or **Open** still await confirmation; [Section 11](#11-api-decisions-resolved-and-remaining-open) lists what remains. **These are architecture decisions, not implemented or runtime-tested behavior; Stripe production activation is disabled by default pending legitimate merchant eligibility.**

---

## 0. Document Header and Conventions

### 0.1 Source markers

Every endpoint, rule, and responsibility below carries a source classification. Nothing marked **Proposed** or **Open** may be treated as a confirmed requirement.

| Marker | Meaning |
| --- | --- |
| **Req** | Confirmed requirement stated in `docs/00-original-requirements.md`. Must be implemented as written. |
| **Confirmed (Dn)** | A design decision resolved in `docs/02-database-design.md` §11 (D1–D21). Its storage/behavior design is confirmed; where the confirmed decision itself labels a detail *Proposed* (for example the 15-minute JWT expiry in D13), that detail is labelled **Proposed (Dn)** here rather than upgraded to a requirement. |
| **Proposed** | An API-level design suggestion introduced by this draft to fill a source gap. **Not confirmed.** |
| **Open** | Cannot be specified accurately without a decision or because the sources omit it. Intentionally left unresolved — no path, body, status code, or business rule is invented here. |

### 0.2 Scope and hard boundaries

- **Primary source of truth:** `docs/00-original-requirements.md`. Where `docs/01-project-overview.md` adds dual-gateway breadth (Stripe) or `docs/02-database-design.md` resolves a database decision, the Req text is not silently overwritten.
- **Exactly five application-owned MongoDB collections (Req):** `users`, `crops`, `batches`, `orders`, `payments`. The logical `users` domain maps onto BetterAuth's physical `user` collection (**Confirmed (D1)** — no duplicate `users` collection). BetterAuth's auto-created `session`, `account`, and `verification` collections are not counted. **No API in this document may introduce a sixth collection** — no districts collection (**Confirmed (D7A)**), no refunds collection (**Confirmed (D4)**), no invoices collection (**Confirmed (D19)**), no webhook-event collection (**Confirmed (D3)**), and no analytics summary collection (Req).
- **Confirmed optional features (Req, confirmed in D14/D18/D19):** Rating & Review (embedded in `orders`) and PDF Invoice (derived at download time). Both are in scope for this API design.
- **No client-authoritative money or stock (Req):** `totalAmount`, `availableKg`, role assignment, and gateway-confirmed status are computed or validated only on the server. A client-supplied amount is never trusted.
- **Server modular structure (Req):** feature-based modules (`modules/crop`, `modules/batch`, `modules/order`, `modules/payment`, `modules/ai`, plus `modules/user` per **Confirmed (D1)**), each following route → controller → service → model.
- **Stripe-only gateway (current scope):** Stripe Checkout is the **selected gateway** for international card payments (Checkout Session based; production activation disabled by default pending merchant eligibility, **D25**). SSLCommerz (sandbox, as specified in `00`) is the requirements-specified option but is outside the current Stripe-only implementation scope. Both share one canonical `payments` record and one confirmation/inventory path.
- **D22 / API-11 resolved:** the order-level `tranId` stays immutable and shared across attempts; Stripe allows same-order retry via a new Checkout Session, while SSLCommerz is **never** re-initialized with the same `tran_id` — retry requires a new order. No attempt-scoped gateway ID is introduced.

---

## 1. API Conventions, Base URL and Versioning

### 1.1 Base URL and versioning

| Aspect | Design | Source |
| --- | --- | --- |
| Path prefix | All application endpoints named in `00` begin with `/api/...` (for example `GET /api/batches`, `POST /api/orders`, `POST /api/payment/init`, `GET /api/admin/stats`) | **Req** |
| Base host / deployed origin | Not specified in the sources; must be set from deployment configuration (production domain must be added to BetterAuth trusted origins and server CORS allowed origins) | **Req** (trusted-origins rule) / **Open** (concrete host) |
| Versioning | **Conflict:** `00` uses unversioned `/api/...` throughout, while `02` §8.9 (**D7A**) introduces `GET /api/v1/reference-data/districts`. Whether `/api/v1` becomes the global prefix, remains a one-off Proposed route, or is reverted to `/api/...` is undecided | **Open (API-01)** |
| JSON conventions | Request/response bodies are JSON for all non-PDF endpoints; `Content-Type: application/json` | **Proposed** |
| Request body strictness | Unknown client-supplied keys are ignored/dropped rather than persisted (schema `strict: true` in `02` §6 item 8) | **Confirmed (D2–D21 storage boundary; implementation convention Proposed)** |
| Identifier representation | ObjectId strings; mapped account documents live in BetterAuth's physical `user` collection | **Req** / **Confirmed (D1)** |
| Date representation | ISO-8601 timestamp strings in JSON responses (`harvestDate`, `createdAt`); `harvestDate` in JSON requests accepts strict ISO-8601 date (`YYYY-MM-DD`) or timestamp strings (plus `Date` instances in internal service calls), validated with the existing day-granularity future-date rule | **Proposed** (types and server ownership **Req** + **Confirmed (D8A/D8B)**) |
| Money representation | Major-unit BDT with exactly 2 decimal places on all persisted values and API-facing amounts; half-up rounding; exact comparisons on integer poisha; Stripe minor-unit conversion confined to the Stripe adapter | **Confirmed (D5)** |
| PDF response | On-demand PDF download for paid orders; no stored PDF or invoice document | **Confirmed (D19)** / **Proposed** (HTTP content disposition / headers) |
| Webhook body | Stripe webhook endpoint requires the **raw request body** for signature verification | **Confirmed (D3, D17)** |

### 1.2 Architectural conventions

- Route → controller → service → model inside feature modules (**Req**, `00` L53).
- All list filtering, searching, sorting, pagination, and dashboard aggregations execute in MongoDB — never `.filter()` in the browser (**Req**, `00` L386–L425).
- Dashboard statistics are computed live with MongoDB aggregation (`$match`, `$group`, `$sum`) (**Req**). Order-based metrics must tolerate deleted batch references without blanket-excluding orders; deleted batches are never presented as live batches (**Confirmed (D11)**).
- Snapshot fields copied into dependent documents are immutable after creation, so reads prefer snapshots over `.populate()` (**Confirmed storage design in `02` §5.2; read strategy Proposed**).

---

## 2. Authentication and JWT Authorization

### 2.1 Authentication ownership

| Concern | Behavior | Source |
| --- | --- | --- |
| Registration, email/password login, Google login, sessions | Owned by **BetterAuth** with the MongoDB adapter; `additionalFields`: `role` (default `user`), `phone`, `district`, `address`, `farmName`, `isVerified` (default `false`) | **Req** |
| Account role coercion | Register as `user` or `operator`; any other server-side value becomes `user`; `admin` cannot be chosen; Google login users get `user` | **Req** |
| Operator verification at registration | Saved with `isVerified: false`; unverified operators may log in but cannot create batches | **Req** |
| Password policy | ≥ 6 characters with at least one uppercase and one lowercase letter, enforced by BetterAuth | **Req** |
| Duplicate registration | Returns "email already exists" | **Req** |
| Server-side field validation before account writes | `district` against the canonical 64-district constant; `phone` validated and normalized to E.164 `+8801XXXXXXXXX` (national `01XXXXXXXXX` and international `+8801XXXXXXXXX` accepted); no OTP/SMS/phone auth; Google users without a phone keep no invented value | **Confirmed (D7A, D7B)** |
| Profile update write path | Exclusively BetterAuth server API `auth.api.updateUser` for `name`, `image`, `phone`, `district`, `address`, `farmName`; email and role are read-only; **no direct Mongoose writes** to the mapped `user` collection | **Req** (editable fields) + **Confirmed (D12)** |
| Admin verify / unverify | Exclusively BetterAuth Admin Plugin server-side verification APIs for `isVerified` (Admin Plugin enablement is a Proposed configuration addition) | **Confirmed (D12)** |
| Account timestamps | `createdAt`/`updatedAt` on the physical `user` collection are BetterAuth-owned; the application never sets or alters them | **Confirmed (D1, D8A)** |
| No user deletion | No DELETE user API, no UI action, no hard/soft delete, anonymization, ban, disable, or cascade | **Confirmed (D15)** |

### 2.2 Application JWT contract

| Concern | Behavior | Source |
| --- | --- | --- |
| Issuance | Application issues its own JWT **only after** BetterAuth confirms a successful login server-side; never trusts client-asserted identity or email | **Confirmed (D13)** |
| Signing key | `JWT_SECRET` from server environment configuration | **Req** |
| Payload | Authenticated user's **email** only; no authoritative `role` or `isVerified` claims | **Confirmed (D13)** |
| Expiry | **15 minutes** (**Confirmed — API-09**) | **Confirmed (D13, API-09)** |
| Transport | `Authorization: Bearer <token>` only; **no cookie-based JWT transport**; the Bearer contract is never replaced | **Req** + **Confirmed (D13)** |
| Client storage | Not specified; localStorage carries XSS exposure and is never claimed safe | **Proposed / Open** |
| Coexistence | BetterAuth session serves BetterAuth-managed auth/server API operations; application JWT authenticates Express application API routes | **Confirmed (D13)** |
| Dual-credential identity check | Before profile (`auth.api.updateUser`) or admin (`auth.api.adminUpdateUser`) operations, verify **both** the BetterAuth session (`fromNodeHeaders(req.headers)`) and the application Bearer JWT, and compare their normalized email addresses (`toLowerCase()`); reject on missing/expired session or email mismatch | **Confirmed (D12, D13, API-02)** |
| Logout / revocation | BetterAuth sign-out (`POST /api/auth/sign-out`) terminates the BetterAuth session, plus client-side removal of the application JWT; **no revocation store exists**, so a retained JWT may remain valid until expiry — bounded, not eliminated, by the 15-minute expiry | **Confirmed (D13, API-04, API-09)** |

### 2.3 Middleware chain

`verifyToken`, `verifyUser`, `verifyOperator`, and `verifyAdmin` (**Req**, `00` L397–L411):

1. `verifyToken` verifies the Bearer JWT signature and expiry and places the authenticated **email** on `req.user` (**Req** + **Confirmed (D13)**).
2. `verifyUser` / `verifyOperator` / `verifyAdmin` perform a **fresh database lookup by that email on every protected request** and check the current `role` (and `isVerified` where required for batch create/update) (**Req** + **Confirmed (D13, API-09)**).
3. Every identity-based filter uses the email from the token — never one from the URL or body (**Req**).
4. Missing/invalid token → **401**; authenticated but wrong role or insufficient verification → **403** (**Req** + **Confirmed (API-02)**).

**Confirmed (API-04 — Auth & Profile Paths):** `ALL /api/auth/*splat` (BetterAuth handler), `POST /api/users/jwt` (app JWT issuance), `GET /api/users/me` (current user read), `PATCH /api/users/profile` (profile update), and `POST /api/auth/sign-out` (BetterAuth sign-out + client JWT removal). Payment paths are resolved in §4.5; remaining non-payment, non-auth paths stay **Open (API-04)**.

---

## 3. Role-Based Access: User, Operator and Admin

### 3.1 Role definitions (Req)

| Role | Access scope | Key restrictions |
| --- | --- | --- |
| `user` (Buyer) | Public pages + buyer features | Sees only their own orders and payments; only role allowed to place orders and submit reviews |
| `operator` (Farmer group) | Own batches and those batches' orders | `isVerified: false` on register; only verified operators create/update batches; sees only own batches and their orders; only the owner may change batch status |
| `admin` | Platform governance and analytics | Full crop CRUD, user verification, oversight of all batches and transactions; **no user deletion** (**Confirmed (D15)**); no ordering or review path |

### 3.2 Middleware matrix from Original Requirements (Req)

| Middleware combination | Endpoints listed in `00` L406–L411 |
| --- | --- |
| Public (no token) | `GET /api/batches`, `GET /api/batches/:id`, `GET /api/crops` |
| `verifyToken`, `verifyUser` | `POST /api/orders`, `GET /api/orders/my`, `GET /api/payments/my`, `POST /api/ai/...` (buyer features) |
| `verifyToken`, `verifyOperator` | `POST /api/batches`, `PATCH` and `DELETE /api/batches/:id`, `PATCH /api/batches/:id/status`, `GET /api/batches/:id/orders`, `GET /api/operator/stats` |
| `verifyToken`, `verifyAdmin` | `POST` / `PATCH` / `DELETE /api/crops`, `GET /api/admin/users`, `PATCH /api/admin/users/:id/verify`, `GET /api/admin/batches`, `GET /api/admin/payments`, `GET /api/admin/stats` |

Additional role rules to preserve:

- **Protected payment initiation:** **Resolved (API-05)** — `POST /api/orders` only creates the `pending`/`unpaid` order; `POST /api/payment/init` (`verifyToken`, `verifyUser`) initializes the server-selected gateway for that order.
- **Review submission:** only `role: 'user'` and only on their own `delivered` order (**Req** + **Confirmed (D14, D18)**).
- **Invoice download:** only the owning buyer of a `paid` order (**Req** + **Confirmed (D19)**).
- **Refund initiation:** only an authenticated Admin (`verifyAdmin`); operators and buyers have no refund path (**Confirmed (D4)**).
- **Admin user management:** view/list users, filter by role, verify/unverify operators — nothing else (**Req** + **Confirmed (D15)**).
- **`isVerified` gate mapping (Confirmed — API-09):** `00` L403 ties `isVerified` to batch create/update only (`POST /api/batches`, `PATCH /api/batches/:id` → `403` when `isVerified: false`). Unverified operators **may** log in and access their dashboard and statistics (`GET /api/operator/stats`), where the UI shows a verification banner and blocks Add Batch.

---

## 4. Complete Endpoint Inventory by Feature

> Path column discipline: only paths literally stated in `00` are presented as **Req**. Where a target parameter is implied (`:id`) or a path is absent from the sources, the cell is marked **Proposed** or **Open** rather than silently invented. Access roles refer to [Section 3](#3-role-based-access-user-operator-and-admin).

### 4.1 Auth and profile

| Method | Path | Access | Responsibility | Source |
| --- | --- | --- | --- | --- |
| `ALL` | `/api/auth/*splat` | Public / authenticated | BetterAuth handler (`toNodeHandler`): registration (`user`/`operator`, password ≥6 chars upper+lower, 64-district dropdown, phone, farm name for operators), email/password login, Google login, `POST /api/auth/sign-out` (+ client JWT removal), session lifecycle; role coercion; `isVerified: false` for operators; validation + E.164 normalization of `phone` and canonical district membership before account writes | **Req** (behavior) + **Confirmed (D1, D7A, D7B, D13, API-04)** |
| `POST` | `/api/users/jwt` | Authenticated (BetterAuth session) | Issue application JWT signed with `JWT_SECRET`, email-only payload, 15-minute expiry, after server-side BetterAuth session confirmation; return token for `Authorization: Bearer <token>` | **Req** (JWT/Bearer) + **Confirmed (D13, API-04, API-09)** |
| `GET` | `/api/users/me` | All logged-in roles (`verifyToken`) | Return current user profile via fresh DB lookup on the read-only `User` model using `req.user.email` from the Bearer JWT | **Confirmed (D1, D13, API-04, API-09)** |
| `PATCH` | `/api/users/profile` | All logged-in roles (`verifyToken` + BetterAuth session) | Verify both Bearer JWT and BetterAuth session and compare normalized emails (`toLowerCase()`); validate D7A/D7B fields; update `name`, `image`, `phone`, `district`, `address`, `farmName` exclusively via `auth.api.updateUser`; email and role read-only; new name/photo appear without logout | **Req** (editable fields) + **Confirmed (D7A, D7B, D12, D13, API-04)** |
| `GET` | `/api/v1/reference-data/districts` | Public | Return the canonical 64 Bangladesh districts from the static server constant, **no database query**; explicitly **not** a Req requirement; versioning conflict noted in API-01 | **Proposed (D7A)** |

### 4.2 Crops

| Method | Path | Access | Responsibility | Source |
| --- | --- | --- | --- | --- |
| `GET` | `/api/crops` | Public | Return the crop master list; whether to return all crops or only `isActive: true` is unspecified | **Req** (00 L411) / **Open** (active-only filter) |
| `POST` | `/api/crops` | `verifyToken`, `verifyAdmin` | Create crop with unique case-insensitive `name` (trimmed, display casing preserved), `category` enum (`Fruit`, `Vegetable`, `Rice & Grain`, `Fish`, `Honey & Dairy`, `Spice`), image URL, season, description, `isActive` default `true` | **Req** + **Confirmed (D5/D8A/D9A–D9D)** |
| `PATCH` | `/api/crops` *(`:id` parameter implied, not written literally)* | `verifyToken`, `verifyAdmin` | Edit crop and activate/deactivate; rename follows the same trim + case-insensitive unique index guard (E11000 → clear client error); index applies regardless of `isActive` | **Req** + **Confirmed (D9A–D9D)** |
| `DELETE` | `/api/crops` *(`:id` parameter implied, not written literally)* | `verifyToken`, `verifyAdmin` | Delete crop **only if unused by any batch**; otherwise reject with a clear error (UI: error toast); deactivate instead | **Req** |

### 4.3 Batches

| Method | Path | Access | Responsibility | Source |
| --- | --- | --- | --- | --- |
| `GET` | `/api/batches?search=&category=&district=&sort=&page=&limit=` | Public | Server-side MongoDB search, category/district filter, price/soonest-harvest sort, and 9-per-page pagination; returns `{ batches, total, page, totalPages }`; home page additionally shows 6 latest open batches with `availableKg > 0`; farm average rating on batch cards computed live from reviews | **Req** (00 L254, L386–L425) + **Confirmed (D10, D14/D18 average-rating outcome)** / **Proposed** (rating delivery mechanism) |
| `GET` | `/api/batches/:id` | Public | Batch details (crop, category, description, district, harvest date, price, minimum order, delivery charge, available/total kg, operator summary); missing batch → Not Found; ordering requires `user` login | **Req** |
| `POST` | `/api/batches` | `verifyToken`, `verifyOperator` + `isVerified` | Verified operator creates batch from an **active** crop; all numeric inputs positive; future `harvestDate`; canonical 64-district `district`; saved `status: 'open'`, `availableKg = totalKg`, operator snapshots from token email | **Req** + **Confirmed (D7A, D8A, D12)** |
| `PATCH` | `/api/batches/:id` | `verifyToken`, `verifyOperator` (owner) | Edit only while `open`; `totalKg` is immutable after creation — any request containing `totalKg` (even with the same value) is rejected with 400 and no fields are updated; `availableKg` cannot be changed through this endpoint (it decreases only via validated payment deduction); snapshot/copied fields immutable; no restock or manual adjustment policy is defined | **Req** + **Confirmed (D13 token scoping, immutability in `02` §5.2)** + **Approved inventory policy (Option A, `02` §3.3, §8.2 rule 9, §9)** |
| `DELETE` | `/api/batches/:id` | `verifyToken`, `verifyOperator` (owner) | Delete only when the batch has **no confirmed orders**; failed/cancelled orders may still reference it, are never cascade-deleted, and retain their `batchId` plus immutable snapshots | **Req** + **Confirmed (D11)** |
| `PATCH` | `/api/batches/:id/status` | `verifyToken`, `verifyOperator` (owner) | Allowed transitions only: `open → dispatched` (confirmed orders → dispatched), `open → cancelled` (confirmed orders → cancelled, `paymentStatus → refund_pending`), `dispatched → delivered` (dispatched orders → delivered); `delivered` and `cancelled` final | **Req** (00 L183–L193) |
| `GET` | `/api/batches/:id/orders` | `verifyToken`, `verifyOperator` (owner) | Buyer list for one batch plus summary (total orders, kg sold, kg left, revenue) | **Req** (00 L291) |
| `GET` | `/api/operator/stats` | `verifyToken`, `verifyOperator` | MongoDB aggregation: Total Batches, Open Batches, Total Kg Sold, Total Revenue (valid payments, net of succeeded refunds per D5/D4 poisha rule); verification banner shown to unverified operators | **Req** + **Confirmed (D4, D5, D11)** |

### 4.4 Orders

| Method | Path | Access | Responsibility | Source |
| --- | --- | --- | --- | --- |
| `POST` | `/api/orders` | `verifyToken`, `verifyUser` | Validate open batch, future `harvestDate`, whole-number `quantityKg` within `minOrderKg..availableKg`, D7A `deliveryDistrict`, D7B `buyerPhone`; copy batch snapshots; **server calculates `totalAmount`** (`quantityKg × pricePerKg + deliveryCharge`, major-unit BDT 2 dp half-up); save `pending`/`unpaid` order with unique D6 `tranId` (28 chars, CSPRNG, bounded E11000 retry). **Creates the order only — no gateway call and no inventory deduction** (**Resolved — API-05/D25**); payment starts via `POST /api/payment/init` | **Req** (00 L179, L270, L318, L408) + **Confirmed (D5, D6, D7A, D7B, D8B)** + **Resolved (API-05, D25)** |
| `GET` | `/api/orders/my` | `verifyToken`, `verifyUser` | Own orders only, filtered by `buyerEmail` from token; UI status filter All / Confirmed / Dispatched / Delivered / Cancelled / Failed | **Req** (00 L281, L408) |
| — | *(Review submission path not specified)* | `verifyToken`, `verifyUser` (owner) | Submit one immutable review (`rating` integer 1–5, non-empty `comment`) on own `delivered` order via one atomic `review: null` conditional update; no edit, delete, or admin moderation | **Req** (confirmed optional feature) + **Confirmed (D14, D18)** / **Open** (path, exact 403/409 status) |
| — | *(Invoice download path not specified)* | `verifyToken`, `verifyUser` (owner) | Generate PDF on demand for own `paid` order from `orders` + its `VALID` `payments` record only; derived number `INV-<tranId>`; cross-check `orderId`, `tranId`, and `amount === totalAmount` on integer poisha; no stored PDF/invoice document, no tax/VAT lines | **Req** (confirmed optional feature) + **Confirmed (D5, D16, D19)** / **Open** (path, response headers) |
| — | *(Order details by ID path not specified)* | Token-scoped (`user` / `operator` / `admin`) | UI requires "order details" display; history must render from immutable order snapshots even when the batch was deleted | **Req** (UI feature) + **Confirmed (D11)** / **Open** (path, access rules for each role) |

### 4.5 Payments (Stripe Checkout primary)

All paths below are **Resolved (API-04 — payment subset)**. Callback and webhook URLs are constructed server-side from trusted environment configuration (`SERVER_PUBLIC_URL`, `FRONTEND_URL`); no localhost or client-supplied URL is ever used.

| Method | Path | Access | Responsibility | Source |
| --- | --- | --- | --- | --- |
| `POST` | `/api/payment/init` | `verifyToken`, `verifyUser` | Body `{ orderId }`. Load the buyer's own `pending`/`unpaid` order within the payment-init window (D24), re-read the server-computed BDT `totalAmount` and immutable `tranId`, select the **server-configured** enabled gateway (D25), and create a Stripe Checkout Session. Returns `{ gateway, checkoutUrl }` (§8.7). No client amount, currency, gateway choice, or return URL is accepted as authoritative; no `payments` record or inventory change occurs here | **Req** (00 L318–L320) + **Resolved (API-05, D22, D25, API-08)** |
| `POST` | `/api/payments/webhooks/stripe` | Public (Stripe signature-verified; no JWT) | Deployed Express **authoritative** endpoint. `express.raw({ type: 'application/json', limit: '1mb' })` mounted **before** `express.json()`; verify `stripe-signature` with `STRIPE_WEBHOOK_SECRET` on the **raw body**; reject `400` on invalid signature and write nothing. Transactional `stripeEventId` claim + amount/currency/`tran_id`/`orderId` check → canonical status mapping → shared §9.1 confirmation sequence; handles refund events per §8.4 | **Confirmed (D2, D3, D4, D5, D17)** + **Resolved (API-04, API-10, D23)** |
| ~~`GET`~~ | ~~`/api/payments/sslcommerz/success`~~ | *(out of current scope)* | **Not implemented in current Stripe-only scope.** Requirements-specified historical route; preserved in the design for reference only. | **Req** (00 L321) + **Resolved (API-04)** |
| ~~`GET`~~ | ~~`/api/payments/sslcommerz/fail`~~ | *(out of current scope)* | **Not implemented in current Stripe-only scope.** | **Req** (00 L322) + **Resolved (API-04)** |
| ~~`GET`~~ | ~~`/api/payments/sslcommerz/cancel`~~ | *(out of current scope)* | **Not implemented in current Stripe-only scope.** | **Req** (00 L322) + **Resolved (API-04)** |
| ~~`POST`~~ | ~~`/api/payments/sslcommerz/ipn`~~ | *(out of current scope)* | **Not implemented in current Stripe-only scope.** | **Resolved (API-10)** |
| — | *(Stripe Checkout `success_url` / `cancel_url` — Next.js frontend routes)* | Browser return (UX only) | Deployed Next.js frontend routes constructed server-side from `FRONTEND_URL`; **never** proof of payment and never a confirmation/inventory trigger | **Confirmed (D17)** + **Resolved (D23)** |
| `GET` | `/api/payments/my` | `verifyToken`, `verifyUser` | Buyer's own payment history, filtered by `buyerEmail` from token; `?status=`, `?page=`, `?limit=`; envelope in §8.7 | **Req** (00 L282, L408) + **Resolved (API-08)** |
| `GET` | `/api/admin/payments` | `verifyToken`, `verifyAdmin` | All payment records; `?status=`, `?gateway=`, `?page=`, `?limit=`; total valid revenue net of succeeded refunds; derived `refundStatus`/`refundAmount`; envelope in §8.7 | **Req** (00 L308, L410) + **Confirmed (D2, D4, D5)** + **Resolved (API-08)** |
| `POST` | `/api/admin/payments/:paymentId/refunds` | `verifyToken`, `verifyAdmin` | Initiate server-side gateway refund (Stripe Refunds API in current scope), body `{ amount }` in major-unit BDT; atomic remainder reservation, append-only `refunds[]`, derived summaries, payment stays `VALID`; contract in §8.4 | **Confirmed (D4, D5)** + **Resolved (API-06)** |

### 4.6 AI (Gemini) — Harvest Assistant chat

| Method | Path | Access | Responsibility | Source |
| --- | --- | --- | --- | --- |
| `POST` | `/api/ai/chat` | `verifyToken` then `verifyUser` (buyer `user` role only) | Server-side call to Google Gemini `gemini-3.8-flash` via `@google/genai` v3 SDK; API key only in server `.env`; clear KrishiHaat-focused system instruction; read-only context (active crops + open batches with `availableKg > 0`, max 12); no conversation history stored; request `{ "message": "..." }` (trimmed 1–500 chars); success `{ success: true, data: { response } }`; failures `{ success: false, message }` | **Req** (00 L331–L346, L408) / **Resolved (API-07)** |

### 4.7 Dashboard analytics

| Method | Path | Access | Responsibility | Source |
| --- | --- | --- | --- | --- |
| `GET` | `/api/admin/stats` | `verifyToken`, `verifyAdmin` | MongoDB aggregation: Total Users, Total Operators (and count awaiting verification), Total Batches, Total Revenue, plus one aggregation chart (e.g. revenue by category or orders per month) | **Req** (00 L304, L410) + **Confirmed (D5, D11)** |
| `GET` | `/api/admin/users` | `verifyToken`, `verifyAdmin` | List/filter users by role; **no delete endpoint or UI action** | **Req** (00 L306, L410) + **Confirmed (D15)** |
| `PATCH` | `/api/admin/users/:id/verify` | `verifyToken`, `verifyAdmin` | Verify / unverify operator `isVerified` through the BetterAuth Admin Plugin server API; no direct Mongoose writes | **Req** (00 L306, L410) + **Confirmed (D12, D15)** |
| `GET` | `/api/admin/batches` | `verifyToken`, `verifyAdmin` | Read-only batches with status filter | **Req** (00 L307, L410) |
| `GET` | `/api/operator/stats` | `verifyToken`, `verifyOperator` | See [Section 4.3](#43-batches) | **Req** (00 L288, L409) |
| — | *(User dashboard stats path not specified)* | `verifyToken`, `verifyUser` | UI shows Total Orders, Active Orders (`confirmed` + `dispatched`), Total Kg Purchased, Total Spent (BDT) | **Req** (00 L280) / **Open** (path) |

---

## 5. HTTP Methods, Paths, Access Roles and Responsibilities

### 5.1 Method and access-role cross-reference

The tables in [Section 4](#4-complete-endpoint-inventory-by-feature) are the endpoint inventory; this section records the **responsibility boundary** of each group.

| Endpoint group | Methods | Roles | Server-side responsibility | Source |
| --- | --- | --- | --- | --- |
| Auth & profile | BetterAuth-owned + `GET` reference districts | Public / all roles | Identity, role coercion, account writes through BetterAuth only, app JWT issuance after login, district constant read | **Req** + **Confirmed (D1, D7A, D7B, D12, D13, D15)** |
| Crops | `GET`, `POST`, `PATCH`, `DELETE` | Public read; Admin write | Master data CRUD + `isActive` toggle; delete blocked when referenced; case-insensitive unique name | **Req** + **Confirmed (D9A–D9D)** |
| Batches | `GET`, `POST`, `PATCH`, `DELETE` | Public read; verified Operator write; Admin read-only oversight | Create/edit/delete/status transitions, buyer lists, MongoDB aggregation stats; search/filter/sort/paginate | **Req** + **Confirmed (D7A, D10, D11)** |
| Orders | `POST`, `GET`; review/invoice/details paths Open | Buyer for own; Operator for own-batch orders; Admin oversight | Server-calculated amount, order creation with `tranId`, own-order reads, immutable review submission, derived PDF invoice | **Req** + **Confirmed (D5, D6, D8B, D14, D18, D19)** |
| Payments | `POST` init, Stripe webhook, `GET` histories, `POST` admin refund | Buyer init/history; Stripe webhook (no JWT); Admin oversight & refunds | Canonical `payments` record, server-side Stripe validation, §9.1 confirmation sequence (`VALID` payment → atomic decrement → order confirmation only on decrement success), admin-only gateway refunds | **Req** + **Confirmed (D2–D5, D16, D17)** + **Resolved (API-03/04/05/06/08/10/11)** |
| AI | `POST` | Buyer features Req; operator features Open | Server-side Gemini call with system instruction and real DB context; key never leaves server | **Req** |
| Dashboard analytics | `GET` | Role-scoped (`user` / `operator` / `admin`) | Live MongoDB aggregation; no materialized summary collection | **Req** + **Confirmed (D11)** |

### 5.2 Batch status responsibility (Req)

Only the operator who owns the batch (`operatorEmail` matches the token email) may change status (**Req** + **Confirmed (D13)**):

| From | To | Order effect |
| --- | --- | --- |
| `open` | `dispatched` | `confirmed` → `dispatched` |
| `open` | `cancelled` | `confirmed` → `cancelled`, `paymentStatus → refund_pending` |
| `dispatched` | `delivered` | `dispatched` → `delivered` |

`delivered` and `cancelled` are final; no other transition is allowed (**Req**).

### 5.3 Order and payment status responsibility

| Trigger | `orders.status` | `orders.paymentStatus` | `payments.status` | Source |
| --- | --- | --- | --- | --- |
| Order creation before payment | `pending` | `unpaid` | — | **Req** |
| Server-side gateway validation VALID / Stripe `succeeded` + amount + `tran_id` check + atomic decrement success | `confirmed` | `paid` | `VALID` | **Req** + **Confirmed (D2, D3, D5, D16)** |
| Gateway validation FAILED / Stripe `payment_failed` | `failed` | `unpaid` | `FAILED` | **Req** + **Confirmed (D2, D3)** |
| Gateway validation CANCELLED / Stripe `canceled` or expired session | `failed` | `unpaid` | `CANCELLED` | **Req** + **Confirmed (D2, D3)** |
| VALID payment but atomic inventory guard fails (sold out / no longer open), including a genuine late success on an ineligible or init-expired order | `cancelled` | `refund_pending` | `VALID` (kept) — success page shows "sold out, refund pending" | **Req** + **Resolved (D24)** |
| Open batch cancelled by owner | `cancelled` (all confirmed orders) | `refund_pending` | `VALID` (kept) | **Req** |
| Admin refund in flight / partial success | unchanged (`cancelled` in the refund flows) | `refund_pending` | `VALID` (kept; derived `refundStatus`/`refundAmount`) | **Confirmed (D4)** |
| Admin refund fully succeeded (cumulative succeeded = `amount` on integer poisha) | unchanged (`cancelled`) | `refunded` (**Proposed** fourth enum value) | `VALID` (kept; canonical status immutable w.r.t. refunds) | **Confirmed (D4)** / **Proposed** (`refunded` value) |

---

## 6. Validation, Pagination, Search, Filtering and Sorting

### 6.1 Server-side validation responsibilities

| Input / rule | Server enforcement | Source |
| --- | --- | --- |
| `district` (register, Google profile completion, batch create, order create, profile update) | Membership in the canonical 64-district server constant; **no districts collection**, no DB query for the list | **Req** (64 districts) + **Confirmed (D7A)** |
| `phone` / `buyerPhone` | Bangladesh mobile only; national `01XXXXXXXXX` and international `+8801XXXXXXXXX` normalized to E.164 `+8801XXXXXXXXX`; server-side at every write path; no OTP/SMS | **Confirmed (D7B)** |
| `crops.name` (create + rename) | Trim, reject empty/whitespace-only, preserve display casing; case-insensitive unique index with collation `{ locale: 'en', strength: 2 }` is authoritative; E11000 → clear client error; applies regardless of `isActive` | **Req** (unique) + **Confirmed (D9A–D9D)** |
| `crops.category` | Exactly `Fruit`, `Vegetable`, `Rice & Grain`, `Fish`, `Honey & Dairy`, `Spice` | **Req** |
| Batch numeric fields | `totalKg`, `pricePerKg`, `minOrderKg`, `deliveryCharge` positive at creation; future `harvestDate`; active crop; verified operator; `totalKg` immutable after creation (any PATCH with `totalKg` rejected with 400); `availableKg` not editable (decreases only via atomic conditional payment deduction) | **Req** + **Confirmed (D5, D8A)** + **Approved inventory policy (Option A)** |
| Order `quantityKg` | Whole number, ≥ `minOrderKg`, ≤ `availableKg`; open batch; `harvestDate` not passed; `totalAmount` computed server-side | **Req** |
| Money | Major-unit BDT, 2 dp, half-up at writes and gateway boundaries; exact checks on integer poisha; Stripe minor-unit conversion only in the Stripe adapter; client amounts ignored | **Confirmed (D5)** |
| `tranId` | Unique `orders.tranId`, generated once per order before payment, format `KH-<UTC YYYYMMDDHHMMSS>-<10-char uppercase alnum CSPRNG>` (28 chars); E11000 → bounded regeneration retry; copied unchanged to every `payments` record; no unique index on `payments.tranId` | **Req** (unique, copy) + **Confirmed (D6)**; **D22 resolved** (Stripe same-order retry via new Session; SSLCommerz requires a new order) |
| Review | Own order, `status: 'delivered'`, `review: null`, integer `rating` 1–5, non-empty `comment`; one atomic conditional update; immutable after submission | **Req** + **Confirmed (D14, D18)** |
| Invoice | Own `paid` order, `VALID` payment with matching `orderId`, `tranId`, and integer-poisha equal `amount`; refuse and log on mismatch | **Req** + **Confirmed (D5, D19)** |
| Refund | Admin only; `0 < amount ≤ refundableAmount`; atomic server-side remainder re-check on integer poisha; client amounts never authoritative | **Confirmed (D4, D5)** |

### 6.2 `GET /api/batches` query contract

| Query parameter | Behavior | Source |
| --- | --- | --- |
| `search` | Server-side MongoDB unanchored, case-insensitive `$or` regex over `batches.title` and `batches.cropName`; whitespace-split terms ANDed (each term must match at least one of the two fields); `escapeRegExp` on every term; missing/empty/whitespace-only input omits the search condition entirely; no text index | **Req** (server-side search) + **Confirmed (D10)** |
| `category` | Filter by crop category | **Req** |
| `district` | Filter by district | **Req** |
| `sort` | Sort by price (both directions) or soonest harvest; example from `00`: `sort=price-asc`; full enum string vocabulary beyond `price-asc` is **Open** | **Req** / **Open** (exact enum values) |
| `page`, `limit` | `page` ≥ 1, default 1; `limit` default 9 (Req pagination example); response `{ batches, total, page, totalPages }` with `totalPages = Math.ceil(total / limit)`; reset to page 1 when search/filter/sort changes | **Req** |
| URL persistence | Query values stay in URL parameters so reload preserves results; the query is built in the batch service | **Req** |

Concrete example from `00` L394 (documentation of a Req query, not new contract): `GET /api/batches?search=mango&category=Fruit&district=Rajshahi&sort=price-asc`.

**Performance note (Confirmed (D10)):** unanchored case-insensitive regex substring searches may require collection scans; this is accepted at the defined seed scale (8+ crops, 10+ batches) and must be revisited if volume grows.

### 6.3 Unspecified query and envelope contracts (Open)

- Payment list envelopes (`GET /api/payments/my`, `GET /api/admin/payments`) are **Resolved (API-08)** in [§8.7](#87-payment-response-envelopes-resolved-api-08). Response envelopes, pagination rules, and allowed filter/sort values for `GET /api/crops`, `GET /api/orders/my`, `GET /api/batches/:id/orders`, `GET /api/admin/users`, and `GET /api/admin/batches` remain **Open** (only `GET /api/batches` has an explicit response shape in `00`).
- UI filters named in `00` (user order status filter; admin user role filter; admin batch status filter; admin transaction status filter + total valid revenue) define responsibilities, not query parameter names or response bodies — **Open**.
- Whether `GET /api/crops` returns all crops or only active ones, and how the live farm average rating is delivered in `GET /api/batches` (embedded response field vs separate endpoint), are **Open** (the average-rating outcome is **Req**; live aggregation is **Proposed** per `02` §3.6.1).

---

## 7. Error Response Format and HTTP Status Codes

### 7.1 Confirmed error envelope and status codes (Req + Confirmed API-02)

- **Express error response format (`Confirmed — API-02`):** `{ "success": false, "message": "<human-readable error>" }` for Express-handled endpoints.
- **BetterAuth native responses (`Confirmed — API-02`):** Endpoints handled directly by BetterAuth (`ALL /api/auth/*splat`) return BetterAuth's native error responses, kept separate from the Express error envelope.

| Condition | Status | Source |
| --- | --- | --- |
| Validation errors (request inputs, D7A district, D7B phone, password policy) | **400** | **Confirmed (API-02)** |
| Missing or invalid application JWT | **401** | **Req** (00 L401) + **Confirmed (API-02)** |
| Missing/expired BetterAuth session or JWT/session normalized-email mismatch (on dual-credential routes) | **401** | **Confirmed (D12, D13, API-02)** |
| Authenticated but wrong role, or unverified operator on batch create/update | **403** | **Req** (00 L401, L403) + **Confirmed (API-02, API-09)** |
| Duplicate registration email (`"email already exists"`) or duplicate-resource conflicts (e.g., duplicate crop name `E11000`) | **409** | **Req** (`"email already exists"`) + **Confirmed (D9D, API-02)** |
| Invalid Stripe webhook signature / unverified payload | **400**; write nothing | **Confirmed (D3, D17)** + **Resolved (API-10)** |
| Retryable webhook processing failure (transaction aborted, claim rolled back) | **500** so Stripe redelivers; no partial writes | **Confirmed (D3)** + **Resolved (API-10)** |
| Payment init / admin refund rate limit exceeded | **429**, `{ success: false, message }`; webhook endpoints are never rate-limited | **Resolved (API-03)** |
| Payment gateway disabled / missing server credentials / eligibility gate not confirmed | **503**, `{ success: false, message }` with a generic safe message (no secret values or configuration details); order remains `pending`/`unpaid` | **Resolved (API-05, D25)** |

### 7.2 Documented error cases with remaining non-auth status/body gaps

Where non-auth domain endpoints still have endpoint-specific status nuances (such as review or invoice eligibility), those nuances are noted below alongside the confirmed **API-02** Express envelope `{ success: false, message }`.

| Error case | Required outcome | Status/body |
| --- | --- | --- |
| Duplicate registration email | `"email already exists"` message | **Req** (message) + **Confirmed (API-02: `409` on Express; BetterAuth native on `/api/auth/*splat`)** |
| Duplicate crop name on create or rename (including case-only variants and inactive crops) | Index-authoritative `E11000` mapped to a clear client error; service pre-check only improves the message | **Confirmed (D9A–D9D, API-02: `409`, `{ success: false, message }`)** |
| Crop referenced by any batch on `DELETE /api/crops` | Rejected; only deactivation permitted (UI: error toast) | **Req** + **Confirmed (API-02)** / **Open** (exact 400 vs 409) |
| `PATCH /api/batches/:id` containing `totalKg` (different or same value, or alongside other fields) | Rejected with **400**, no fields updated | **Approved inventory policy (Option A)** + **Confirmed (API-02)** |
| Batch with confirmed orders on `DELETE /api/batches/:id`, or editing a non-open batch | Rejected | **Req** + **Confirmed (API-02)** / **Open** (exact 400 vs 409) |
| Invalid batch status transition | Rejected; `delivered` and `cancelled` final | **Req** + **Confirmed (API-02)** / **Open** (exact 400 vs 409) |
| Order ineligible (not open, past harvest date, sold out / `quantityKg > availableKg`, below `minOrderKg`) | Rejected | **Req** + **Confirmed (API-02)** |
| Atomic inventory guard returns `null` after VALID payment | Order `cancelled` / `refund_pending`, `VALID` payment kept, success page shows "sold out, refund pending" | **Req** |
| `POST /api/payment/init` on an order outside its init window, not owned by the token buyer, or in a final terminal state (`confirmed`/`paid`/`delivered`/`cancelled`), | Rejected (**400** ineligible/expired, **404** not found for the buyer); no `payments` record, no inventory change; buyer creates a new order | **Resolved (API-05, D24, D22)** |

**Retry on failure (D22):** Stripe permits a *new* Checkout Session on the same order carrying the immutable `tranId` — a new session id and new webhook events, same `tranId`. When the last payment attempt was `payment_failed`/`canceled` (leaving order status `failed`), re-init within the init window starts a fresh session with the same `tranId`; no same-`tran_id` re-initialization exists for SSLCommerz (outside scope).
| Review ineligible (not owner, not delivered, already reviewed) | Rejected by the atomic `review: null` guard | **Req** + **Confirmed (D14, D18)** / **Proposed** (403/409 per `02` §3.6) / **Open** (final status) |
| Invoice not paid, not owner, or payment cross-check mismatch | Refuse to render and log | **Req** (paid/owner) + **Confirmed (D19)** / **Proposed** (guard) / **Open** (status) |
| Admin refund amount > `refundableAmount`, or gateway cannot execute refund | Reject initiation; no `succeeded` refund entry is created; no alternative refund mechanism invented — `400` for invalid/excess amount, `503` for gateway disabled/unconfigured (§8.4) | **Confirmed (D4, D20, D21)** + **Resolved (API-06)** |
| Duplicate `VALID` payment insert (`E11000`) | Handled idempotently as already-confirmed; no double confirmation, no double decrement, no unhandled server error | **Confirmed (D16)** |
| Replayed or conflicting Stripe event | Duplicate claim acknowledged without processing; aborted transaction returns retryable error so Stripe redelivers | **Confirmed (D3, D4)** |
| Gemini free-tier / API failure | Friendly error message including free-tier limits; loading state in UI. HTTP status mapped by category: `429` (rate limit / quota), `503` (provider unavailable / high demand / missing or invalid API key / configuration), `500` (unexpected / internal), `400` (validation). Provider 503 UNAVAILABLE surfaces as `503`; raw provider message, stack, or key never exposed. | **Req** + **Resolved (API-07)** |

---

## 8. Payment Initialization, Callback, Webhook and Server-Side Verification Flows

### 8.1 Shared initialization responsibility (current Stripe-only scope)

1. Buyer calls `POST /api/orders`, then `POST /api/payment/init` with the created `orderId` (both protected; **Req**, `00` L318 + **Resolved (API-05)**).
2. `POST /api/orders` validates batch/open/harvest/quantity rules, computes `totalAmount` (never from client), and saves a `pending`/`unpaid` order with a unique D6 `tranId` before payment starts; no gateway call and no inventory deduction (**Req** + **Confirmed (D6)** + **Resolved (API-05)**).
3. `POST /api/payment/init` initiates the **server-configured** gateway with the server-computed amount in BDT and the order `tranId`; returns `{ gateway, checkoutUrl }` — the **Stripe Checkout `url`** when the Stripe gate passes (§8.5, D25), `503` when Stripe is not enabled/configured. SSLCommerz `GatewayPageURL` is requirements-specified but outside the current Stripe-only scope and is never offered as an automatic fallback.
4. After server-side verification, one confirmation sequence applies ([§9.1](#91-no-overselling-guard)): check amount + `tran_id` → save the canonical `VALID` `payments` record → run the atomic conditional inventory decrement → **only if the decrement succeeds**, mark the order `confirmed`/`paid`; if the decrement fails, keep the `VALID` payment record and mark the order `cancelled` / `refund_pending` (**Req** + **Confirmed (D2, D5; `02` §8.5, §9.3, §10.8)**). In current scope this sequence is driven exclusively by the Stripe webhook.

**Order creation vs payment initialization — RESOLVED (API-05, D25):**

1. `POST /api/orders` **creates the order only** — `pending`/`unpaid`, server-computed BDT `totalAmount`, unique immutable `tranId`, no gateway call, no `payments` record, no inventory deduction. This matches the currently implemented Order module and requires no Order/Batch code change.
2. `POST /api/payment/init` (`verifyToken`, `verifyUser`, body `{ orderId }`) loads the buyer's own `pending`/`unpaid` order (scoped by token email), checks the init window (§8.6), re-reads `totalAmount` and `tranId` from the database, and calls the **server-selected** gateway. The client sends no amount, currency, gateway choice, or return URL.
3. **Gateway selection is server-controlled** by configuration. Stripe is the **only active gateway** in current scope: in **test mode** (`PAYMENT_STRIPE_ENABLED=true` plus a valid `sk_test_` key; `PAYMENT_STRIPE_TEST_MODE=true` optionally pins test mode and rejects live keys), Stripe Checkout is primary; in **live mode** (`PAYMENT_STRIPE_ENABLED=true`, a valid `sk_live_` key, and `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED=true`), Stripe Checkout is also primary. Otherwise payment init returns `503` with a generic safe message when Stripe is not enabled/configured for the requested mode. SSLCommerz sandbox is the requirements-specified option but is outside the current Stripe-only implementation scope — there is **no automatic SSLCommerz fallback** and no client-selectable gateway choice. No automatic runtime cross-gateway fallback occurs on init failure — the order stays `pending`/`unpaid`, no `payments` record exists, and the buyer may retry init while within the window (Stripe same-order retry per D22).
4. Successful init returns `{ gateway, checkoutUrl }` (§8.7); the browser redirects to that URL. Neither gateway init nor the redirect proves payment.

**Why this split:** it keeps the existing implemented Order behavior intact, avoids partial gateway/order failures inside order creation, and lets a failed init be retried without creating duplicate orders or touching inventory.

### 8.2 SSLCommerz flow (sandbox — requirements-specified; out of current Stripe-only scope)

| Step | Responsibility | Source |
| --- | --- | --- |
| Init | ~~`POST /api/payment/init` on the deployed Express server calls SSLCommerz init with `total_amount`, `currency: BDT`, `tran_id`, buyer details, and `success_url` = `/api/payments/sslcommerz/success`, `fail_url` = `/api/payments/sslcommerz/fail`, `cancel_url` = `/api/payments/sslcommerz/cancel` — constructed from `SERVER_PUBLIC_URL` on the **deployed server, not localhost**~~ | ~~**Req** (00 L66, L319) — historical~~ |
| Redirect | ~~Server returns `GatewayPageURL` as `checkoutUrl`; client redirects the buyer~~ | ~~**Req** (00 L320) — historical~~ |
| Success callback | ~~`GET /api/payments/sslcommerz/success` calls the SSLCommerz Validation API with `val_id` and checks **amount** and **`tran_id`**; only VALID → save the `VALID` payment with `valId` and `paymentMethod` from `cardType`, run the atomic conditional decrement ([§9.1](#91-no-overselling-guard)), and **only if the decrement succeeds** mark the order `confirmed`/`paid` (otherwise keep the `VALID` payment and set `cancelled` / `refund_pending`); redirect `/payment/success`~~ | ~~**Req** (00 L321) — historical~~ |
| Fail / cancel callbacks | ~~`GET /api/payments/sslcommerz/fail` / `cancel` → order `failed`, save `FAILED` / `CANCELLED` payment record, redirect `/payment/fail` or `/payment/cancel`~~ | ~~**Req** (00 L322) — historical~~ |
| IPN listener | ~~`POST /api/payments/sslcommerz/ipn` (optional, enabled in merchant settings) runs the **same idempotent validation/confirmation helper** as the success callback; duplicate success + IPN delivery is handled by the D16 `VALID` guard and conditional order transition~~ | ~~**Resolved (API-10)** — historical~~ |
| Redirects | ~~Never proof of payment; server-side Validation API is authoritative~~ | ~~**Confirmed (D3)** — historical~~ |

**Note:** The SSLCommerz sandbox flow is the requirements-specified option but is **outside the current Stripe-only implementation scope**. All payment processing in current scope uses Stripe Checkout exclusively.

**D22 / API-11 — RESOLVED (no same-`tran_id` SSLCommerz re-init):** `payments.tranId` remains the order's immutable `tranId` (Req/D6). Official SSLCommerz guidance asks for a unique `tran_id` per init call and same-ID re-initialization is unverified, so a FAILED/CANCELLED SSLCommerz attempt is **never re-initialized with the same `tran_id`**. To retry, the buyer creates a **new order** (new D6 `tranId`; order creation deducts no inventory) and initiates payment for it. No attempt-scoped gateway ID is introduced and Req's shared `tranId` rule stays intact. Stripe, by contrast, permits a new Checkout Session on the same order with the same `tranId` (§8.3).

### 8.3 Stripe Checkout Session flow (primary international gateway — RESOLVED API-05/API-10, D23)

**Integration choice (D23):** **Stripe-hosted Checkout Session** with `payment_intent_data.metadata`, **not** a direct client-side PaymentIntent. Reason: Stripe-hosted Checkout keeps card data off KrishiHaat's servers (simpler, safer, beginner-friendly), and writing `orderId`/`tran_id` into the Session's `payment_intent_data.metadata` guarantees that the authoritative `payment_intent.*` webhook events carry the correlation keys required by the existing D2/D5 amount + `tran_id` check.

| Step | Responsibility | Source |
| --- | --- | --- |
| 1. Session creation (`POST /api/payment/init`) | Only when the Stripe gate passes (§8.5, D25). Server verifies the buyer's `pending`/`unpaid` order and init window, then calls Stripe Checkout Sessions with `mode: 'payment'`, `currency: 'BDT'`, `line_items: [{ price_data: { currency: 'BDT', unit_amount: <integer poisha from order.totalAmount>, product_data: { name: order.batchTitle } }, quantity: 1 }]`, `client_reference_id: order.tranId`, `payment_intent_data.metadata: { orderId, tran_id, buyerEmail, batchId }`, and `success_url`/`cancel_url` built from `FRONTEND_URL` (server-side, UX only). Store no `payments` record and deduct no inventory here. **Minor-unit conversion lives only in the Stripe adapter** (`unit_amount = Math.round(totalAmount × 100)`, half-up; D5) | **Resolved (API-05, D23, D25)** + **Confirmed (D5, D17)** |
| 2. Stripe-hosted checkout | Server returns `{ gateway: 'stripe', checkoutUrl: session.url }`; the browser redirects to Stripe's hosted payment page. A client may never supply `amount`, `currency`, `unit_amount`, `success_url`, `cancel_url`, or metadata | **Resolved (API-05, API-08, D23)** |
| 3. Browser redirects (UX only) | `success_url` (Next.js `/payment/success?session_id=...`) and `cancel_url` (Next.js `/payment/cancel`) are **navigation conveniences only** — never proof of payment, never a confirmation or inventory trigger. The success page may display pending status from its own order read while waiting for the webhook | **Confirmed (D3, D17)** + **Resolved (D23)** |
| 4. Raw-body signature verification | `POST /api/payments/webhooks/stripe` is mounted with `express.raw({ type: 'application/json', limit: '1mb' })` **before** the global `express.json()` in `server/src/app.ts` (future implementation); `STRIPE_WEBHOOK_SECRET` is **strictly required** (missing/invalid secret never bypasses verification). Verify `stripe-signature` using that secret against the **raw bytes**. Failure → `400`, log safely, write nothing. This secret is not needed for Checkout Session init | **Confirmed (D3, D17)** + **Resolved (API-04, API-10)** |
| 5. Transactional idempotent claim | Each event's claim and local writes commit in **one MongoDB transaction** (requires a replica set or sharded cluster; the current Atlas deployment is a replica set, but this must be re-verified at deployment). Payment-outcome claim = unique-indexed `stripeEventId` insert on `payments` (partial unique index where `$type: 'string'`); refund-event claim = atomic `$ne` + `$addToSet` on `refunds[].stripeEventIds` in the same statement as the promote-only entry update. A duplicate delivery fails the claim and is acknowledged; a failed transaction rolls the claim back so Stripe redelivers cleanly. **No sixth event-log collection** | **Confirmed (D3, D4, D16)** + **Resolved (API-10)** |
| 6. Authoritative verification & shared confirmation | `payment_intent.succeeded` → `VALID` **only after** checking `payment_intent.currency` is `BDT`, `payment_intent.amount` equals `order.totalAmount` converted to **integer poisha**, `metadata.tran_id === order.tranId`, and `metadata.orderId === order._id`. Raw status → `gatewayStatus` (audit only). Then the **§9.1 sequence**: save `VALID` payment → atomic conditional `availableKg` decrement → confirm order `confirmed`/`paid` only if decrement succeeds; otherwise keep `VALID` and set `cancelled`/`refund_pending` ("sold out, refund pending"). Order status is only ever promoted | **Confirmed (D2, D3, D5)** + **Resolved (D23, D24)** |
| 7. Failed, cancelled & asynchronous outcomes | `payment_intent.payment_failed` → `FAILED`; `payment_intent.canceled` → `CANCELLED`; `checkout.session.expired` → `CANCELLED` only if no payment record exists for the order yet. `checkout.session.completed`, `checkout.session.async_payment_succeeded`, and `checkout.session.async_payment_failed` are **informational only** (acknowledged, no writes) — async methods that settle later are recorded when their underlying `payment_intent.*` event arrives, with **no new canonical status** (pending async state is inferred from a `pending`/`unpaid` order with no terminal payment record). `FAILED`/`CANCELLED` save their canonical record and set order `failed` | **Resolved (API-10, D23)** |
| 8. Refund events | `refund.created`, `refund.updated`, `refund.failed` (outcome from Refund object `status`, never event name) and informational `charge.refunded`: strict ownership gate, promote-only existing entries, webhooks never `$push` an entry; relevant-but-unmatched events return `500` so Stripe redelivers | **Confirmed (D4)** + **Resolved (API-10)** |
| 9. Acknowledge | `200 { received: true }` only after commit, recognized duplicate, ignored irrelevant event, or event for another account/unheld payment; `500` on aborted transaction or relevant-but-unmatched refund event so Stripe retries | **Confirmed (D3, D4)** |

**Duplicate and out-of-order event rules:**

- **Duplicate delivery:** the transactional `stripeEventId` claim plus the partial unique index prevent duplicate payment records; the D16 partial unique `{ orderId: 1 }` where `status: 'VALID'` is a second backstop against double confirmation; the §9.1 atomic conditional decrement is the final backstop against double inventory deduction.
- **Out-of-order / late events:** canonical `VALID` is terminal for a paid order. A late `payment_failed`/`canceled`/`checkout.session.expired` never downgrades a `VALID`/`confirmed` order or restores inventory; a late `payment_intent.succeeded` is evaluated against current order/batch state under §8.6. Session events are always informational so a Session event cannot beat its PaymentIntent event to a status decision.
- **Stale/unknown events:** events for another account or for a `tran_id`/`orderId` we do not hold are acknowledged and ignored (never retried); reconciliation flags any unexpected gateway-side charge or refund for review.

**Payment verification and reconciliation:** webhooks are the primary confirmation mechanism; a periodic server-side reconciliation job compares recent Stripe Events / PaymentIntents and refund records against local `payments` (and `refunds[]`) using `gateway: 'stripe'`, `stripePaymentIntentId`/`stripeChargeId`, and `stripeEventId`. For a confirmed Stripe event missing locally, reconciliation **re-ingests the verified `evt_…` through the same transactional handler** so the exact claim/index invariants hold — no fabricated event IDs and no sixth collection. Refund drift is repaired positionally by the rules in `docs/02-database-design.md` §10.7 item 7 (direct `gatewayRefundId` retrieval, otherwise scoped, fully paginated refund listing with local `metadata.refundAttemptId` matching). Reconciliation is a **design requirement, not implemented or tested**.

**MongoDB transaction requirement:** the claim + payment record + order update + atomic decrement for one event must commit atomically; a standalone MongoDB instance cannot do this (a replica set or sharded cluster is required, already documented in `server/src/config/db.ts` and `server/.env.example`). The inventory decrement itself remains the exact single-document conditional `findOneAndUpdate` prescribed by Req §4 (`{ _id, status: 'open', availableKg: { $gte: quantityKg } }`, `$inc`), run inside the transaction as documented in `docs/02-database-design.md` §9.

### 8.4 Admin refund flow

- **Authorization:** Admin only (`verifyAdmin`); no buyer or operator refund path (**Confirmed (D4)**).
- **Execution:** server-side gateway APIs only — Stripe Refunds API against the PaymentIntent/charge (**Confirmed (D4)**). The gateway call runs **outside** any MongoDB transaction.
- **Reservation and recording:** one atomic conditional update re-checks the refundable remainder including in-flight entries on integer poisha and `$push`es a new append-only `refunds[]` entry (`pending` → `processing` committed before the call → `succeeded` | `failed`); multiple partial refunds allowed; cumulative `succeeded` ≤ `amount`; previous entries never overwritten; `refundStatus`/`refundAmount` derived; failed attempts release their reservation and can be retried as new entries; `gatewayIdempotencyKey` persisted and reused for Stripe attempts; canonical payment `status` stays `VALID` (**Confirmed (D4, D5)**).
- **Order state (API-06 resolved):** `paymentStatus` becomes the Proposed `refunded` value only when cumulative `succeeded` refunds equal `amount` on integer poisha; partial refunds leave `refund_pending`. **No `partially_refunded` order `paymentStatus` value is added** — the existing enum stays `unpaid` | `paid` | `refund_pending` (+ Proposed `refunded` on full refund), and `payments.refundStatus`/`refundAmount` convey partial-refund detail. Reason: avoids enum churn and keeps existing Order/Batch logic untouched.
- **API contract (API-06 resolved):** `POST /api/admin/payments/:paymentId/refunds` (`verifyToken`, `verifyAdmin`), body `{ "amount": <number, major-unit BDT, 2 dp> }`. The server re-computes the remainder from the stored `payments.amount` and `refunds[]` on **integer poisha** inside the atomic reservation; client amounts are only requests, never authoritative. Success returns `201` with `{ success: true, data: { refundAttemptId, amount, currency: 'BDT', status, refundStatus, refundAmount, refundableAmount } }` (`status` is `processing` when the gateway outcome is pending, or `succeeded`/`failed` if the gateway answered synchronously). Errors: `400` invalid amount, ineligible payment, or amount exceeding the server-calculated remainder; `404` payment not found; `503` gateway disabled/unconfigured (no secrets disclosed). `GET /api/admin/payments` and `GET /api/payments/my` include derived `refundStatus`/`refundAmount` and the append-only `refunds[]` history scoped to the viewer's role (§8.7).

### 8.5 Stripe Bangladesh merchant-eligibility limitation (must be documented)

**Confirmed (D20, Option B — currency capability only):** BDT is a supported Stripe **presentment** currency for eligible Stripe users per `https://docs.stripe.com/currencies` (checked 2026-12-25). **BDT settlement/payout support is NOT verified and must not be assumed** — presentment ≠ settlement.

**Confirmed (D21, Option B — merchant-country eligibility only):** Bangladesh is **not currently listed** as a supported Stripe merchant-account country per `https://stripe.com/global` (checked 2026-12-25). Stripe may be offered **only** when (1) the merchant's account country is confirmed against Stripe's current supported-country list, (2) the merchant has opened and verified an eligible Stripe account there, and (3) Stripe's local requirements are met (local legal entity, tax ID, physical address, phone, government ID, working website, physical bank account in a supported transfer currency, subject to documented exceptions). **No Bangladesh merchant onboarding or cross-country workaround is assumed** — neither opening an account in another country without meeting all local requirements, nor Stripe Atlas, nor Treasury/stablecoin accounts. The official country list says "with more to come" and must be re-checked if relied upon. D20 and D21 are independent of each other and separate from D5 (amount units).

SSLCommerz (sandbox, BDT) is the requirements-specified option but is **outside the current Stripe-only implementation scope**; no SSLCommerz route is active and no automatic fallback exists. Preserving Stripe in the API design does **not** assert that a Bangladesh-based merchant can activate or settle Stripe payments.

**Currency handling decision (D5 + D20 + D21 preserved — no pricing change):**

- Order pricing stays unchanged: `order.totalAmount` and `payments.amount` are **major-unit BDT with exactly 2 decimal places**, half-up rounding; every exact comparison runs on **integer poisha**. No USD or other currency fallback is introduced.
- Stripe Checkout sets `currency: 'BDT'` explicitly and `unit_amount = Math.round(order.totalAmount × 100)` in integer poisha (minor-unit conversion confined to the Stripe adapter). Inbound webhooks require `currency === 'BDT'` and `amount === Math.round(order.totalAmount × 100)`. International cardholders' banks may perform their own FX conversion on their statement; KrishiHaat still charges the exact server-calculated BDT amount.
- **Presentment ≠ settlement:** BDT is a supported Stripe **presentment** currency for eligible users (D20), but BDT **settlement/payout is unconfirmed**. Because Bangladesh is not a supported Stripe merchant-account country (D21), Stripe may be activated only under a legitimately verified account in a supported country for which BDT settlement (or an explicitly documented, non-pricing-changing settlement arrangement) has been confirmed with Stripe. No silent currency switch or FX markup is permitted; if settlement cannot be verified, Stripe stays disabled. Supporting BDT presentment does **not** imply Bangladesh merchant eligibility.

**Production activation gate (D25 — explicitly disabled by default):**

| Gate | Behavior |
| --- | --- |
| `PAYMENT_STRIPE_ENABLED` | Default `false`; Stripe Checkout is never called unless explicitly set to `true` |
| `PAYMENT_STRIPE_TEST_MODE` | Default `false` (not pinned); with `PAYMENT_STRIPE_ENABLED=true`, a valid `sk_test_` key **automatically selects test mode** — no eligibility confirmation required — while a `sk_live_` key activates **live mode** only when `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED=true`. Setting `PAYMENT_STRIPE_TEST_MODE=true` pins test mode and rejects `sk_live_` keys. All Stripe values are optional at server startup; payment init fails safely with `503` when gate requirements are unmet |
| `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED` | Default `false`; a documented operator confirmation that a legitimate, verified Stripe account in a supported merchant country exists, all local requirements are met, and BDT settlement/payout is confirmed with Stripe. Required only in **live mode**, together with `PAYMENT_STRIPE_ENABLED=true` and a valid `sk_live_` key; not required in **test mode** |
| Required config for Checkout init | `PAYMENT_STRIPE_ENABLED=true`, a mode-valid `STRIPE_SECRET_KEY` (`sk_test_` for test mode; `sk_live_` plus `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED=true` for live mode), and `FRONTEND_URL` (trusted deployed Next.js origin for UX-only `success_url`/`cancel_url`) — all server-only; missing or invalid values fail safely with a `503` generic message and never log secrets |
| Required config for webhook / deployment | `STRIPE_WEBHOOK_SECRET` (must be a `whsec_` signing secret, **strictly required** by `POST /api/payments/webhooks/stripe` for raw-body signature verification — missing/invalid secret rejects `400` and writes nothing, never bypassing verification) and `SERVER_PUBLIC_URL` (trusted deployed Express origin for webhook URL construction). Neither is required by `POST /api/payment/init` itself, but both must be configured before production webhook confirmation/deployment |
| `PAYMENT_GATEWAY` | Server-controlled (`stripe`, default `stripe`); the client cannot select or override the gateway. Stripe is the active gateway in current scope; `sslcommerz` is the requirements-specified option outside the Stripe-only scope and not offered as an automatic fallback. |
| Prohibitions | No borrowed accounts, false business information, unsupported-country workarounds, or exposure of secret keys to the client; technical integration readiness is **not** production payment availability |

---

### 8.6 Payment expiration, late success and refund/sold-out handling (RESOLVED — D24)

- **Init window:** a `pending`/`unpaid` order may call `POST /api/payment/init` only within `PAYMENT_PENDING_TTL_MINUTES` (documented default **30**, server-configurable, Proposed) of `orders.createdAt`. After the window, init returns `400` ("Payment window expired; please create a new order"). Expiration is evaluated at init time only — **no background job mutates pending orders and no `expired` order/payment status is introduced**. Reason: a scheduler would add complexity and could cancel an order whose gateway session is already in flight.
- **Gateway success after the init window:** the window gates *initiation*, not verified gateway outcomes. A `VALID` payment arriving shortly after the window (for example a Stripe Checkout session created before expiry) is still verified normally; if the batch is `open` and the atomic decrement succeeds, the order confirms `confirmed`/`paid`.
- **Late success on an ineligible order or batch** (cancelled/dispatched/delivered/sold-out batch, harvest passed, or order already `failed`/`cancelled`): the Req §9.2 safety path applies — **save/keep the `VALID` payment** (subject to D16's one-`VALID`-per-order index), perform the §9.1 conditional decrement (which returns `null` because `status: 'open'` fails), **do not deduct inventory**, set the order `cancelled`/`refund_pending`, and show "sold out, refund pending". A genuine captured payment is never silently discarded, and `availableKg` is never corrupted.
- **Duplicate `VALID` after `confirmed`/`paid`:** idempotent no-op (D16, conditional order promotion); no second decrement. **Late `FAILED`/`CANCELLED` after `VALID`:** logged and ignored; never downgrades the order or restores inventory.
- **Refund/sold-out handling:** both the decrement failure and an operator cancelling an open batch set confirmed orders to `cancelled`/`refund_pending` while keeping the `VALID` payment; refunds are then executed only through the Admin-only gateway API flow in §8.4 (D4). No restock occurs on refund under the approved Option A inventory policy.

### 8.7 Payment response envelopes (RESOLVED — API-08, payment endpoints)

All Express success responses follow `{ success: true, data: ... }`; all errors follow `{ success: false, message }` (API-02). No raw gateway payload, signature material, or secret is ever returned to the client.

| Endpoint | `data` shape / response |
| --- | --- |
| `POST /api/payment/init` | `{ gateway: 'stripe', checkoutUrl: string }` — the Stripe Checkout `url`. Stripe is the only active gateway in current scope; if Stripe is not enabled/eligible for the requested mode the endpoint returns `503` and makes no gateway call. `sslcommerz` is the requirements-specified option outside current scope and never an automatic fallback |
| `GET /api/payments/my` | `{ payments: [...], total, page, totalPages }` — buyer's own records filtered by token email; `page` default 1, `limit` default 9 (max 50); `?status=VALID\|FAILED\|CANCELLED`. Each entry: `id`, `orderId`, `tranId`, `gateway`, `amount` (major-unit BDT, 2 dp), `currency: 'BDT'`, `status`, `gatewayStatus`, `paymentMethod`, `refundStatus`, `refundAmount`, `refunds`, `batchTitle`, `cropName`, `createdAt` |
| `GET /api/admin/payments` | `{ payments: [...], total, page, totalPages, totalValidRevenue }` — all payment records; `?status=`, `?gateway=`, `?page=`, `?limit=`; `totalValidRevenue` = Σ `VALID` amounts − Σ `succeeded` refund amounts computed by MongoDB aggregation on integer poisha, presented in major-unit BDT 2 dp |
| `POST /api/admin/payments/:paymentId/refunds` | `{ refundAttemptId, amount, currency: 'BDT', status, refundStatus, refundAmount, refundableAmount }` (§8.4) |
| `POST /api/payments/webhooks/stripe` | `200 { received: true }` on ack/duplicate/ignore; `400` invalid signature; `500` retryable processing failure (no Express error envelope required by Stripe) |
| ~~`POST /api/payments/sslcommerz/ipn`~~ | ~~`200 OK` after verified processing or recognized duplicate; no client-facing body~~ — **historical only; out of the current Stripe-only scope** |

Other list endpoints (`GET /api/crops`, `GET /api/orders/my`, `GET /api/batches/:id/orders`, `GET /api/admin/users`, `GET /api/admin/batches`) remain **Open (API-08)**.

---

## 9. Atomic Inventory Protection and Duplicate-Request / Idempotency

### 9.1 No-overselling guard (Req)

`availableKg` must never fall below 0, even when two buyers pay for the last kilograms simultaneously (**Req**). After payment validation, the batch service performs **one atomic conditional update** on the single `batches` document requiring `_id = order.batchId`, `status = 'open'`, and `availableKg ≥ order.quantityKg`, applying `$inc: { availableKg: -order.quantityKg }` (**Req**, `00` L427–L440).

- **Never** read `availableKg`, subtract in JavaScript, and save it back (**Req**).
- **Never** decrement before the payment is validated (**Req**).
- **Failure path (Req):** if the conditional update matches nothing, set the order to `cancelled` / `refund_pending`, **keep** the `VALID` payment record, and show the "sold out, refund pending" message on the success page.
- **Operation order (Req):** validate with gateway → save `VALID` payment → atomic decrement → confirm order or apply the failure path. For Stripe, the event claim and these local writes commit in one MongoDB transaction, with the decrement remaining the prescribed conditional update (**Confirmed (D3)**).

### 9.2 Duplicate-request and idempotency responsibilities

| Risk | Guard | Source |
| --- | --- | --- |
| Two `VALID` payments for one order | Partial unique index `{ orderId: 1 }` with `partialFilterExpression: { status: 'VALID' }`; duplicate-`VALID` `E11000` handled as idempotent/already-confirmed (no second confirmation, no second decrement); multiple FAILED/CANCELLED attempts remain legal | **Confirmed (D16)** |
| Duplicate order `tranId` at creation | Unique `orders.tranId` index is authoritative; E11000 regenerates the CSPRNG segment with bounded retries; committed value immutable; no unique index on `payments.tranId` | **Req** + **Confirmed (D6)** |
| Replayed Stripe payment event | Partial unique `stripeEventId` index + transactional event claim; duplicate acknowledged without processing; failed transaction rolls back claim for clean retry. `checkout.session.*` events are informational only, so Session + PaymentIntent delivery cannot double-process one payment (**D23**) | **Confirmed (D3)** + **Resolved (API-10, D23)** |
| Replayed Stripe refund event / duplicate refund history | Per-entry atomic conditional claim on `refunds[].stripeEventIds` (`$ne` filter + `$addToSet`) in the same transaction as the promote-only mutation; unique multikey index is only a cross-document backstop; webhooks can never `$push` an entry | **Confirmed (D4)** |
| Concurrent admin refund clicks over-refunding | Atomic conditional `$push` re-checking `amount − (Σ succeeded + Σ in-flight)` on integer poisha at update time, committed before the external gateway call; Stripe attempts persist `gatewayIdempotencyKey` and reuse it with identical request parameters | **Confirmed (D4, D5)** |
| Duplicate crop name under concurrent create/rename | Case-insensitive unique index on `crops.name` is authoritative; E11000 → clear client error; service pre-check never replaces the index | **Confirmed (D9A–D9D)** |
| Duplicate review submission | Single atomic `findOneAndUpdate` with `{ _id, buyerEmail: tokenEmail, status: 'delivered', review: null }`; no unique index needed | **Req** + **Confirmed (D14, D18)** |
| Duplicate order confirmation / double decrement | Transactional event claim first, then the §9.1 sequence: save `VALID` payment, atomic Section 9 inventory filter, and conditional order-status confirmation **only after the decrement succeeds** (defense in depth; failure keeps the `VALID` payment and sets `cancelled` / `refund_pending`) | **Confirmed (D3)** |

Runtime-verification items (including D16 partial unique index, D6 CSPRNG/retry, D9A collation, D8A upsert/`setDefaultsOnInsert`, dispatch-ordering invariants, D12 BetterAuth compatibility, and D3 replica-set transactions) are **implementation/release checks**, not unresolved API contract decisions; they are tracked separately in [Section 12](#12-implementation-and-release-verification-checklist).

---

## 10. Security, Rate Limiting and Deployment Considerations

### 10.1 Secrets and credential boundaries

| Secret / key | Location | Source |
| --- | --- | --- |
| Gemini API key | Server-only Express `.env` — never sent to the client | **Req** |
| `JWT_SECRET` | Server `.env` | **Req** |
| MongoDB, BetterAuth and Stripe credentials, Stripe webhook signing secret | Server `.env` — never committed | **Req** (MongoDB/BetterAuth) + **Confirmed (D3, D17)** (Stripe, webhook secret) |
| Frontend configuration keys | Client `.env.local` | **Req** |
| Raw gateway payloads / logs | Sanitised `rawGatewayResponse` / `refunds[].gatewayResponse` only — **no secrets**; no signature material or unverified payload logged in full | **Confirmed (D3, D4)** |

### 10.2 Transport, CORS and trusted origins

- Production domain added to **BetterAuth trusted origins** and the server's **CORS allowed origins**; production server must work with **no CORS, 404, or 504 errors**, and reloading any route must not error (**Req**).
- Application JWT uses `Authorization: Bearer <token>` only — no cookie-based JWT transport (**Req** + **Confirmed (D13)**).
- Role middlewares always resolve identity from the token email and re-check current `role`/`isVerified` in the database on every request (**Req** + **Confirmed (D13)**).
- Client-side token storage (if localStorage is used) carries XSS exposure and is never claimed safe (**Confirmed caveat (D13)**).
- Retained JWTs are not revocable server-side after logout until expiry; the proposed 15-minute expiry bounds but does not eliminate this exposure (**Confirmed limitation + Proposed mitigation (D13)**).
- Server-side validation is authoritative on every write path; client checks are UX only (**Req** + **Confirmed (D7A, D7B, D9B, D12)**).

### 10.3 Deployment responsibilities

- **Stripe webhook endpoint** `POST /api/payments/webhooks/stripe` on the deployed Express server with `express.raw()` mounted before `express.json()` and signature verification using the strictly required `STRIPE_WEBHOOK_SECRET`; Stripe Checkout `success_url`/`cancel_url` on deployed Next.js frontend routes (UX only) constructed server-side from `FRONTEND_URL`, and webhook/server URLs from `SERVER_PUBLIC_URL` — never client-supplied or localhost URLs (**Confirmed (D3, D17)** + **Resolved (API-04)**). `STRIPE_WEBHOOK_SECRET` and `SERVER_PUBLIC_URL` are webhook/deployment requirements, not Checkout init requirements (§8.5).
- **Rate-limiter topology:** the §10.4 `POST /api/payment/init` limiter is process-local in-memory; on Vercel/serverless or horizontally scaled Express it is not a reliable distributed production limiter (§10.4).
- **MongoDB replica set or sharded cluster** is required for the D3 transactional event claim and refund reservations (**Confirmed consequence (D3)**).
- **Stripe eligibility & production gate:** D20 (BDT presentment supported for eligible users; settlement/payout unconfirmed) and D21 (Bangladesh not currently a supported merchant-account country) constrain whether Stripe can be enabled at all; `PAYMENT_STRIPE_ENABLED` and `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED` both default `false`, so Stripe production activation stays disabled until legitimate eligibility is established (**Confirmed (D20, D21)** + **Resolved (D25)**). Re-check official sources before relying on them.
- No sixth collection for events, refunds, invoices, districts, or analytics summaries (**Req** + **Confirmed (D1, D3, D4, D7A, D19)**).

### 10.4 Rate limiting (RESOLVED for payment endpoints — API-03)

No limits were specified in `00` or `02`; the following is a **documented design decision** (Proposed configuration defaults, not a Req rule) for payment-related endpoints only. Non-payment rate limits remain outside this decision.

| Surface | Decision | Reasoning |
| --- | --- | --- |
| `POST /api/payment/init` | Per authenticated buyer email (no IP fallback), configurable `PAYMENT_INIT_RATE_LIMIT_MAX` (Proposed default **10 requests / 15 minutes**), simple in-memory fixed window; excess → **429** `{ success: false, message }` | Prevents accidental repeated Checkout Session creation / gateway spam without blocking normal retry; a single-instance in-memory limiter keeps implementation beginner-friendly and adds no sixth collection (multi-instance deployments would need a shared store) |
| `POST /api/admin/payments/:paymentId/refunds` | Per admin email + payment id, configurable `PAYMENT_REFUND_RATE_LIMIT_MAX` (Proposed default **20 requests / 15 minutes**); excess → **429** | Adds a second abuse guard in front of the existing atomic remainder reservation (D4) |
| `POST /api/payments/webhooks/stripe` | **No application-level request-rate limiting**; bounded instead by `express.raw({ type: 'application/json', limit: '1mb' })`, signature/Validation API verification, and idempotent transactional claims | Rate-limiting gateway webhooks risks dropping legitimate Stripe retries; verification + idempotency are the correct defenses |

These numeric defaults are **Proposed, tunable server configuration**, not hard-coded requirements. The current `POST /api/payment/init` implementation uses this instance-local in-memory fixed window keyed by buyer email (no IP fallback): counters reset on restart/cold start and are not shared across instances, so it is **not a reliable distributed production limiter on Vercel/serverless or multi-instance Express deployments**; a shared store (for example Redis) would be required before deploying in that topology and none is introduced here.

---

## 11. API Decisions: Resolved and Remaining Open

The **payment API contract is finalized** in the resolved table below (decisions, not implemented/tested behavior). Only the genuinely non-payment items in the second table remain **Open**. Implementation and release verification checks are tracked separately in [Section 12](#12-implementation-and-release-verification-checklist).

### Resolved in this revision

| # | Decision | Resolution |
| --- | --- | --- |
| **API-02** | **Express error response format & core status codes** | **RESOLVED.** Express endpoints return `{ success: false, message }`. Status codes: `400` validation (including D7A/D7B and password policy), `401` missing/invalid JWT or missing/expired BetterAuth session or JWT/session email mismatch, `403` wrong role or unverified operator on batch create/update, `409` duplicate email (`"email already exists"`) or duplicate-resource conflicts. Endpoints handled directly by BetterAuth (`ALL /api/auth/*splat`) keep BetterAuth's native error responses separate from the Express envelope. |
| **API-03 (Payment)** | **Payment-related rate limiting** | **RESOLVED.** `POST /api/payment/init` (per buyer, configurable `PAYMENT_INIT_RATE_LIMIT_MAX`, proposed 10/15 min) and `POST /api/admin/payments/:paymentId/refunds` (per admin + payment, `PAYMENT_REFUND_RATE_LIMIT_MAX`, proposed 20/15 min) return `429`; the `POST /api/payments/webhooks/stripe` endpoint is **not** rate-limited (bounded by body-size cap, verification, idempotent claims) so legitimate retries are never dropped. Non-payment limits remain undecided. |
| **API-04 (Payment)** | **Exact payment and webhook routes** | **RESOLVED (payment subset).** `POST /api/payment/init`, `POST /api/payments/webhooks/stripe`, `GET /api/payments/my`, `GET /api/admin/payments`, `POST /api/admin/payments/:paymentId/refunds`. The SSLCommerz callback routes (`GET /api/payments/sslcommerz/{success,fail,cancel}`, `POST /api/payments/sslcommerz/ipn`) are **outside the current Stripe-only scope** (historical/requirements-specified only, not implemented). Frontend result routes (`/payment/success`, `/payment/fail`, `/payment/cancel`) are UX-only Next.js pages. Other non-auth paths stay Open. |
| **API-05** | **Gateway selection, order/init split, Stripe Checkout vs PaymentIntent, async outcomes, eligibility behavior** | **RESOLVED (D23, D25).** `POST /api/orders` creates the `pending`/`unpaid` order only (matches implemented code); `POST /api/payment/init` uses Stripe Checkout — the only active gateway in current scope — when explicitly enabled and, for live mode, eligibility-confirmed (`PAYMENT_STRIPE_ENABLED`; `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED` live-only; test mode needs only valid test credentials). If Stripe is not enabled/configured, init returns `503` with a generic safe message; **`sslcommerz` sandbox is outside current scope and never an automatic fallback or selectable route**. **Stripe-hosted Checkout Session** with `payment_intent_data.metadata` chosen over direct PaymentIntent; `payment_intent.*` webhooks are authoritative, `checkout.session.*` events informational; async outcomes recorded only on their `payment_intent.*` event with no new canonical status. No client amounts, currency, gateway choice, or return URLs; no silent runtime cross-gateway fallback. |
| **API-06** | **Refund API surface & order-status enum gap** | **RESOLVED.** `POST /api/admin/payments/:paymentId/refunds` (`verifyAdmin`), body `{ amount }` in major-unit BDT, atomic server-side remainder re-check on poisha, append-only `refunds[]`, derived `refundStatus`/`refundAmount`; see §8.4. **No `partially_refunded` order `paymentStatus`** — partial refunds stay `refund_pending`, `refunded` only on full refund. |
| **API-08 (Payment)** | **Payment list and init response envelopes** | **RESOLVED (payment subset).** `{ success: true, data: ... }` with `POST /api/payment/init` → `{ gateway, checkoutUrl }`; `GET /api/payments/my` → `{ payments, total, page, totalPages }`; `GET /api/admin/payments` → `{ payments, total, page, totalPages, totalValidRevenue }`; refund response in §8.4. See §8.7. Other list endpoints stay Open. |
| **API-10** | **Webhook / event coverage** | **RESOLVED.** Stripe: `payment_intent.succeeded` → `VALID`, `payment_intent.payment_failed` → `FAILED`, `payment_intent.canceled` / `checkout.session.expired` → `CANCELLED` (last only if no payment record exists); `checkout.session.completed` / `async_payment_*` informational only; refund events per D4; unknown/other-account events acknowledged and ignored. SSLCommerz: **historical** three deployed Express callbacks plus optional `POST /api/payments/sslcommerz/ipn` sharing the same idempotent Validation API helper (outside current scope). |
| **API-11 (D22)** | **SSLCommerz same-ID retry / re-initialization** | **RESOLVED (D22).** No same-`tran_id` SSLCommerz re-initialization (unique per-call `tran_id` guidance; reuse unverified); retry requires a **new order** with a new D6 `tranId`. Stripe allows same-order retry via a new Checkout Session carrying the same `tranId`, with D16 blocking a second `VALID` payment. |
| **Expiration & late success (D24)** | **Pending payment expiration, late successful payment on invalid Order, retry on same Order** | **RESOLVED.** Configurable 30-minute init window (`PAYMENT_PENDING_TTL_MINUTES`) enforced only at init time; no new status enum value or cleanup job. Verified late `VALID` still confirms if the batch is `open` and the atomic decrement succeeds, otherwise the Req §9.2 `cancelled`/`refund_pending` + keep `VALID` path applies. Duplicate `VALID` is a no-op; late `FAILED`/`CANCELLED` never downgrades `VALID` or restores inventory. Retry: Stripe same order, SSLCommerz new order (above). |
| **API-04 (Auth & Profile)** | **Authentication and profile HTTP paths** | **RESOLVED (Auth & Profile paths only).** Confirmed routes: `ALL /api/auth/*splat` (BetterAuth handler, including `POST /api/auth/sign-out`), `POST /api/users/jwt` (Express app JWT issuance), `GET /api/users/me` (Express current user read), `PATCH /api/users/profile` (Express profile update via `auth.api.updateUser` after dual-credential email check). Logout = BetterAuth sign-out + client-side application JWT removal. Remaining non-auth missing paths stay **Open** below. |
| **API-09** | **Auth operational details & `isVerified` gate** | **RESOLVED.** Application JWT expires in **15 minutes**, carries **email only** in its payload, and protected requests perform a **fresh DB lookup** by email. Unverified operators may access their dashboard and statistics (`GET /api/operator/stats`), but cannot create or update batches (`403`). Dual-credential routes (`PATCH /api/users/profile`, `PATCH /api/admin/users/:id/verify`) verify both the BetterAuth session and the Bearer JWT and compare their normalized email addresses (`toLowerCase()`) before calling `auth.api.updateUser()` / `auth.api.adminUpdateUser()`. |

### Remaining open API decisions (non-payment)

| # | Decision / conflict | Why it remains open |
| --- | --- | --- |
| **API-01** | **Base path / versioning inconsistency:** `00` uses `/api/...` everywhere; `02` §8.9 (D7A) proposes `GET /api/v1/reference-data/districts`. | Decide global `/api/v1`, one-off Proposed route, or revert to `/api/...`. Payment routes are finalized under `/api/...` per `00`, subject to this global decision. |
| **API-03 (Non-payment)** | **Rate limiting for auth, order creation, and Gemini calls.** | Payment-related limits are resolved above; non-payment thresholds remain undecided. |
| **API-04 (Non-auth)** | **Remaining missing non-auth HTTP paths:** `:id` style for crop PATCH/DELETE, review submission, invoice download, order details by ID, user dashboard stats. | Payment and auth paths are resolved; these remain **Open** rather than invented. Frontend route paths in `00` are not Express API paths. |
| **API-07 (remaining ideas)** | **Additional AI candidate ideas** (Batch description writer, Storage/recipe tips, Price suggestion). | `POST /api/ai/chat` is resolved/implemented; operator-oriented ideas remain undecided. |
| **API-08 (Non-payment)** | **Query/envelope details for non-payment lists:** full `sort` enum, filter/status values and pagination for `GET /api/crops`, `GET /api/orders/my`, `GET /api/batches/:id/orders`, `GET /api/admin/users`, `GET /api/admin/batches`; `GET /api/crops` active-only behavior; farm average-rating delivery. | Payment envelopes are resolved in §8.7; these remain **Open**. |

---

## 12. Implementation and Release Verification Checklist

These are **implementation / release verification items**, **not** unresolved API contract decisions and **not** confirmed requirements. They are documented design requirements that have **not** been runtime-tested; each must be verified against the deployed stack before implementation behavior is asserted as tested or the release is accepted.

| # | Verification item | Decision / source | Verification requirement |
| --- | --- | --- | --- |
| V1 | Partial unique index `{ orderId: 1 }` with `partialFilterExpression: { status: 'VALID' }` — at most one `VALID` payment per order, `E11000` handled idempotently, multiple FAILED/CANCELLED attempts allowed | **Confirmed (D16)** | Verify created index behavior and concurrent duplicate-`VALID` handling on the deployed MongoDB instance. |
| V2 | `orders.tranId` CSPRNG generation (28-char format) and bounded E11000 collision retry | **Confirmed (D6)** | Verify cryptographic generation, format, and unique-index collision retry behavior. |
| V3 | `crops.name` case-insensitive unique index with collation `{ locale: 'en', strength: 2 }` on create and rename | **Confirmed (D9A/D9D)** | Verify deployed MongoDB collation behavior and E11000 mapping; no runtime behavior assumed tested. |
| V4 | Manual `createdAt` (`default: Date.now`, `immutable: true`) on `crops`, `batches`, `orders`, `payments` — insert-style `findOneAndUpdate` / `setDefaultsOnInsert` behavior | **Confirmed (D8A)** | Verify `createdAt` is set on insert against the installed Mongoose version; BetterAuth owns `user` timestamps. |
| V5 | Dispatch-ordering invariant: `pending` → `processing` transition commits before any gateway refund API call; no code path bypasses it | **Confirmed (D4)** | Verify reservation/dispatch commit ordering for stale-reservation recovery and ambiguous-outcome handling. |
| V6 | Installed BetterAuth version's support for updating custom `additionalFields` via `auth.api.updateUser` and the Admin Plugin's verification APIs (no direct Mongoose fallback) | **Confirmed (D12)** | Verify compatibility before relying on the exclusive BetterAuth write path; errors map under the D9D convention gap. |
| V8 | AI endpoint `POST /api/ai/chat` — buyer-only JWT auth, 1–500 trimmed-char validation, read-only Crop/Batch queries, stateless no-history, safe error classification (structured SDK status + text fallback), no raw provider/secret leakage | **Resolved (API-07)** | Verify end-to-end with valid buyer JWT; confirm 400/401/403/429/500/503 status mapping and that no Order/Payment/inventory mutations occur. |
| V9 | Stripe webhook raw-body mount before `express.json()`, signature verification with `STRIPE_WEBHOOK_SECRET`, and transactional `stripeEventId` claim with partial unique index | **Resolved (API-04, API-10, D3, D23)** | Verify invalid signatures return `400` with no writes; duplicate/late/out-of-order deliveries cannot double-confirm, double-decrement, or downgrade a `VALID` order. |
| V10 | Stripe production activation gate — `PAYMENT_STRIPE_ENABLED` and `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED` default `false`, missing credentials fail safely (`503`), no secrets in responses/logs | **Resolved (D25)** | Verify default-off behavior, safe failure with missing/invalid config, and server-only secret boundaries before any live activation. |
| V11 | Stripe Checkout amount/currency/`tran_id` verification and shared §9.1 confirmation sequence (save `VALID` → atomic decrement → confirm or `refund_pending`) | **Resolved (D5, D23, D24)** | Verify integer-poisha comparison against `order.totalAmount`, `currency: 'BDT'`, metadata correlation, and the sold-out `refund_pending` path with `VALID` kept. |
| V12 | MongoDB replica-set/transaction capability and payment rate-limit configuration | **Confirmed (D3)** + **Resolved (API-03)** | Verify transactions on the target deployment and configured `429` behavior for init/refund without rate-limiting gateway webhooks. |

---

*Payment decisions are based on `docs/00-original-requirements.md`, `docs/01-project-overview.md`, and resolved D1–D25 in `docs/02-database-design.md` (including Stripe Checkout architecture D23, expiration/late-success D24, and production gating D25). Only items marked **Proposed** or **Open** remain unconfirmed; Stripe production merchant eligibility is not established and no payment implementation or runtime test is claimed.*
