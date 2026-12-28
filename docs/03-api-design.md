# KrishiHaat — API Design (First Draft)

> **Documentation series:** 03 — API Design
> **Primary source of truth:** [`docs/00-original-requirements.md`](./00-original-requirements.md)
> **Related documents:** [`docs/01-project-overview.md`](./01-project-overview.md), [`docs/02-database-design.md`](./02-database-design.md)
> **Status:** First draft — contract is **not final**. Items marked **Proposed** or **Open** await confirmation; [Section 11](#11-decisions-still-needed-before-the-api-contract-can-be-finalized) consolidates everything required before finalization.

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
- **Both payment gateway options are preserved (Req + `01` + **Confirmed (D2)**):** SSLCommerz (sandbox, as specified in `00`) and Stripe, sharing one canonical `payments` record and one confirmation/inventory path.
- **D22 remains unresolved:** SSLCommerz same-ID retry / re-initialization compatibility is **Open**. This draft does **not** introduce an attempt-scoped gateway ID, does **not** assume repeated `tran_id` initialization works, and does **not** weaken Req's `payments.tranId` = order `tranId` rule.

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

**Confirmed (API-04 — Auth & Profile Paths):** `ALL /api/auth/*splat` (BetterAuth handler), `POST /api/users/jwt` (app JWT issuance), `GET /api/users/me` (current user read), `PATCH /api/users/profile` (profile update), and `POST /api/auth/sign-out` (BetterAuth sign-out + client JWT removal). Non-auth missing paths remain **Open (API-04)**.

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

- **Protected payment initiation:** `POST /api/orders` or `POST /api/payment/init` is a protected API called by a buyer (**Req**, `00` L318; exact middleware on `/api/payment/init` **Open**). Whether `POST /api/orders` triggers payment initialization or a separate `POST /api/payment/init` request does is **Open (API-05)**; both paths and their **Req** classifications are preserved unchanged.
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
| `POST` | `/api/orders` | `verifyToken`, `verifyUser` | Validate open batch, future `harvestDate`, whole-number `quantityKg` within `minOrderKg..availableKg`, D7A `deliveryDistrict`, D7B `buyerPhone`; copy batch snapshots; **server calculates `totalAmount`** (`quantityKg × pricePerKg + deliveryCharge`, 2 dp half-up); save `pending`/`unpaid` order with unique D6 `tranId` (28 chars, CSPRNG, bounded E11000 retry). **Open (API-05):** whether this request itself triggers gateway initialization or a separate `POST /api/payment/init` request does; gateway selection **Open (API-05)**; SSLCommerz same-ID retry/re-initialization **Open (D22 / API-11)** | **Req** (00 L179, L270, L318, L408) + **Confirmed (D5, D6, D7A, D7B, D8B)** / **Open** (initialization responsibility split, gateway selection, D22) |
| `GET` | `/api/orders/my` | `verifyToken`, `verifyUser` | Own orders only, filtered by `buyerEmail` from token; UI status filter All / Confirmed / Dispatched / Delivered / Cancelled / Failed | **Req** (00 L281, L408) |
| — | *(Review submission path not specified)* | `verifyToken`, `verifyUser` (owner) | Submit one immutable review (`rating` integer 1–5, non-empty `comment`) on own `delivered` order via one atomic `review: null` conditional update; no edit, delete, or admin moderation | **Req** (confirmed optional feature) + **Confirmed (D14, D18)** / **Open** (path, exact 403/409 status) |
| — | *(Invoice download path not specified)* | `verifyToken`, `verifyUser` (owner) | Generate PDF on demand for own `paid` order from `orders` + its `VALID` `payments` record only; derived number `INV-<tranId>`; cross-check `orderId`, `tranId`, and `amount === totalAmount` on integer poisha; no stored PDF/invoice document, no tax/VAT lines | **Req** (confirmed optional feature) + **Confirmed (D5, D16, D19)** / **Open** (path, response headers) |
| — | *(Order details by ID path not specified)* | Token-scoped (`user` / `operator` / `admin`) | UI requires "order details" display; history must render from immutable order snapshots even when the batch was deleted | **Req** (UI feature) + **Confirmed (D11)** / **Open** (path, access rules for each role) |

### 4.5 Payments (SSLCommerz and Stripe)

| Method | Path | Access | Responsibility | Source |
| --- | --- | --- | --- | --- |
| `POST` | `/api/payment/init` | Protected API (buyer; exact middleware **Open**) | Initialize payment with the selected gateway using the server-computed `totalAmount`, BDT, and order `tranId`; return `GatewayPageURL` (SSLCommerz) or the corresponding Stripe redirect URL (shape **Open**). **Open (API-05):** responsibility split versus `POST /api/orders` and gateway choice contract; SSLCommerz same-ID retry/re-initialization **Open (D22 / API-11)** — do not assume reuse works | **Req** (00 L318–L320) + **Confirmed (D2, D6)** / **Open** (initialization responsibility split, gateway selection, D22) |
| *(method Open)* | *(SSLCommerz `success_url` path not specified)* | Gateway browser return + server validation | Deployed Express endpoint; call SSLCommerz Validation API with `val_id`, check **amount** and **`tran_id`**; only VALID → save `VALID` payment (with `valId`, `paymentMethod` from `cardType`), run the atomic conditional decrement ([§9.1](#91-no-overselling-guard)), and **only if the decrement succeeds** mark the order `confirmed`/`paid` (otherwise keep the `VALID` payment and set `cancelled` / `refund_pending`); redirects are never proof | **Req** (00 L321) + **Confirmed (D2, D3, D17)** / **Open** (method, exact path) |
| *(method Open)* | *(SSLCommerz `fail_url` path not specified)* | Gateway browser return | Deployed Express endpoint; order → `failed`, save `FAILED` payment record; redirect to `/payment/fail` | **Req** (00 L322) + **Confirmed (D2, D17)** / **Open** (method, exact path) |
| *(method Open)* | *(SSLCommerz `cancel_url` path not specified)* | Gateway browser return | Deployed Express endpoint; order → `failed`, save `CANCELLED` payment record; redirect to `/payment/cancel` | **Req** (00 L322) + **Confirmed (D2, D17)** / **Open** (method, exact path) |
| `POST` *(Proposed method)* | *(Stripe webhook path not specified)* | Stripe (signature-verified) | Deployed Express server endpoint; raw body + webhook signing secret; **authoritative** payment confirmation; transactional event claim (`stripeEventId` / `refunds[].stripeEventIds`), amount + `tran_id` check (integer poisha), canonical status mapping, same §9.1 sequence (save `VALID` payment → atomic decrement → confirm order only on decrement success); also handles refund events | **Confirmed (D2, D3, D4, D5, D17)** / **Open** (exact path; method Proposed) |
| — | *(Stripe Checkout `success_url` / `cancel_url` — Next.js frontend routes)* | Browser return (UX only) | Deployed Next.js frontend routes constructed server-side from trusted environment config; **never** proof of payment and never a confirmation/inventory trigger | **Proposed (D17)** |
| `GET` | `/api/payments/my` | `verifyToken`, `verifyUser` | Own payment history (batch/crop, amount, transaction ID, method, status, date) | **Req** (00 L282, L408) |
| `GET` | `/api/admin/payments` | `verifyToken`, `verifyAdmin` | All transactions across both gateways, status filter, total valid revenue (net of succeeded refunds); derived `refundStatus`/`refundAmount` | **Req** (00 L308, L410) + **Confirmed (D2, D4, D5)** |
| — | *(Admin refund initiation path not specified)* | `verifyToken`, `verifyAdmin` | Initiate gateway-API refund (SSLCommerz refund API or Stripe Refunds API), multiple partial refunds, atomic `refundableAmount` re-check, append-only `refunds[]`, derived summaries, payment stays `VALID`; request/response contract **Open** | **Confirmed (D4)** / **Open** (path, body, response) |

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
| Payments | `POST` init, callbacks/webhook, `GET` histories, refund path Open | Buyer init/history; gateway callbacks/webhook; Admin oversight & refunds | Canonical `payments` record, server-side validation, §9.1 confirmation sequence (`VALID` payment → atomic decrement → order confirmation only on decrement success), admin-only gateway refunds | **Req** + **Confirmed (D2, D3, D4, D5, D16, D17)** |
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
| VALID payment but atomic inventory guard fails (sold out / no longer open) | `cancelled` | `refund_pending` | `VALID` (kept) — success page shows "sold out, refund pending" | **Req** |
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
| `tranId` | Unique `orders.tranId`, generated once per order before payment, format `KH-<UTC YYYYMMDDHHMMSS>-<10-char uppercase alnum CSPRNG>` (28 chars); E11000 → bounded regeneration retry; copied unchanged to every `payments` record; no unique index on `payments.tranId` | **Req** (unique, copy) + **Confirmed (D6)**; **D22 Open** |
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

- Response envelopes, pagination rules, and allowed filter/sort values for `GET /api/crops`, `GET /api/orders/my`, `GET /api/payments/my`, `GET /api/batches/:id/orders`, `GET /api/admin/users`, `GET /api/admin/batches`, and `GET /api/admin/payments` are **Open** (only `GET /api/batches` has an explicit response shape in `00`).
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
| Invalid Stripe webhook signature / unverified payload | Reject with an error status; write nothing | **Confirmed (D3, D17)** |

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
| Review ineligible (not owner, not delivered, already reviewed) | Rejected by the atomic `review: null` guard | **Req** + **Confirmed (D14, D18)** / **Proposed** (403/409 per `02` §3.6) / **Open** (final status) |
| Invoice not paid, not owner, or payment cross-check mismatch | Refuse to render and log | **Req** (paid/owner) + **Confirmed (D19)** / **Proposed** (guard) / **Open** (status) |
| Admin refund amount > `refundableAmount`, or gateway cannot execute refund | Reject initiation; no `succeeded` refund entry is created; no alternative refund mechanism invented | **Confirmed (D4, D20, D21)** / **Open** (status) |
| Duplicate `VALID` payment insert (`E11000`) | Handled idempotently as already-confirmed; no double confirmation, no double decrement, no unhandled server error | **Confirmed (D16)** |
| Replayed or conflicting Stripe event | Duplicate claim acknowledged without processing; aborted transaction returns retryable error so Stripe redelivers | **Confirmed (D3, D4)** |
| Gemini free-tier / API failure | Friendly error message including free-tier limits; loading state in UI. HTTP status mapped by category: `429` (rate limit / quota), `503` (provider unavailable / high demand / missing or invalid API key / configuration), `500` (unexpected / internal), `400` (validation). Provider 503 UNAVAILABLE surfaces as `503`; raw provider message, stack, or key never exposed. | **Req** + **Resolved (API-07)** |

---

## 8. Payment Initialization, Callback, Webhook and Server-Side Verification Flows

### 8.1 Shared initialization responsibility (both gateways)

1. Client calls a protected API, e.g. `POST /api/orders` or `POST /api/payment/init` (**Req**, `00` L318).
2. Server validates batch/open/harvest/quantity rules, computes `totalAmount` (never from client), and saves a `pending`/`unpaid` order with a unique D6 `tranId` before payment starts (**Req** + **Confirmed (D6)**).
3. Server initiates the selected gateway with the server-computed amount in BDT and the order `tranId`; returns the redirect URL (**Req** for SSLCommerz `GatewayPageURL`; **Proposed** shape for Stripe session URL).
4. Same confirmation sequence for both gateways after server-side verification ([§9.1](#91-no-overselling-guard)): check amount + `tran_id` → save the canonical `VALID` `payments` record → run the atomic conditional inventory decrement → **only if the decrement succeeds**, mark the order `confirmed`/`paid`; if the decrement fails, keep the `VALID` payment record and mark the order `cancelled` / `refund_pending` (**Req** + **Confirmed (D2, D5; `02` §8.5, §10.8)**).

**Order creation vs payment initialization — Open (API-05):** `00` names both `POST /api/orders` and `POST /api/payment/init` as protected entry points and describes the server saving a `pending`/`unpaid` order with a unique `tranId` and starting payment, but does **not** establish the final workflow. Specifically, it is **Open** whether `POST /api/orders` creates the order and triggers gateway initialization in the same request, whether `POST /api/payment/init` is a separate request against an already-created order, and how the two responsibilities are split (including what happens if initialization fails or is retried). No workflow is invented here; both paths and their **Req** source classifications remain intact.

**Open (API-05):** no Req or confirmed decision defines how the gateway is selected (client field, server config, or feature flag), nor the response shape/error when Stripe is selected in an ineligible merchant country (**D21**) or when BDT settlement is unconfirmed (**D20**).

### 8.2 SSLCommerz flow (sandbox)

| Step | Responsibility | Source |
| --- | --- | --- |
| Init | Deployed Express server calls SSLCommerz init with `total_amount`, `currency: BDT`, `tran_id`, buyer details, and `success_url`, `fail_url`, `cancel_url` pointing at the **deployed server, not localhost** | **Req** (00 L66, L319) |
| Redirect | Server returns `GatewayPageURL`; client redirects the buyer | **Req** (00 L320) |
| Success callback | Deployed Express `success_url` calls the SSLCommerz Validation API with `val_id` and checks **amount** and **`tran_id`**; only VALID → save the `VALID` payment with `valId` and `paymentMethod` from `cardType`, run the atomic conditional decrement ([§9.1](#91-no-overselling-guard)), and **only if the decrement succeeds** mark the order `confirmed`/`paid` (otherwise keep the `VALID` payment and set `cancelled` / `refund_pending`); redirect `/payment/success` | **Req** (00 L321) + **Confirmed (D2, D5, D17)** |
| Fail / cancel callbacks | Deployed Express `fail_url`/`cancel_url` → order `failed`, save `FAILED` / `CANCELLED` payment record, redirect `/payment/fail` or `/payment/cancel` | **Req** (00 L322) + **Confirmed (D2, D17)** |
| Redirects | Never proof of payment; server-side validation is authoritative | **Confirmed (D3)** |

**D22 — UNRESOLVED (API-11):** Req pins `payments.tranId` = the order's `tranId` across attempts, and D6 fixes that value's 28-character format. Official SSLCommerz SDK guidance says to use a unique `tran_id` for each API call, while no official statement confirms that re-initializing after a FAILED/CANCELLED attempt with the same order-level ID is supported or documents explicit duplicate-`tran_id` rejection. Therefore:

- This draft **does not assume** SSLCommerz same-ID retry/re-initialization works.
- This draft **does not introduce** an attempt-scoped SSLCommerz identifier or any new field.
- The API contract for retry / re-initialization after a FAILED/CANCELLED SSLCommerz attempt is **Open** until D22 is resolved (**API-11**).
- SSLCommerz IPN listener coverage is a **separate** Open item (**API-10**); it is not part of D22 (`00` specifies only the three deployed callback URLs and Validation API checks; no IPN endpoint is defined).

### 8.3 Stripe flow

| Step | Responsibility | Source |
| --- | --- | --- |
| Init | Create a Stripe Checkout Session or PaymentIntent (**integration choice Open — API-05**) with the server-computed BDT amount (major → minor conversion only in the Stripe adapter, `currency: 'BDT'` explicitly) and `tran_id` / `tranId` in metadata; Checkout `success_url`/`cancel_url` are deployed Next.js frontend routes constructed server-side from trusted env config (UX only, never proof); return the gateway redirect URL (response shape **Open**) | **Confirmed (D2, D5, D17)** / **Open** (integration choice, response shape) |
| Authoritative verification | Deployed Express **webhook** verifies the signature using the **raw request body** and the webhook signing secret from server `.env`; rejects on verification failure and writes nothing | **Confirmed (D3, D17)** |
| Idempotent event claim | Each payment-outcome event's claim and business writes commit in **one MongoDB transaction** (requires replica set / sharded cluster): `stripeEventId` partial unique index prevents duplicate payment records; refund events use an atomic conditional `$ne` claim on `refunds[].stripeEventIds` in the same transaction as the entry mutation; failed transactions roll back the claim so Stripe retries cleanly | **Confirmed (D3, D4)** |
| Status mapping & confirmation | Confirmed `payment_intent.succeeded` → `VALID`, `payment_intent.payment_failed` → `FAILED`, `payment_intent.canceled` / `checkout.session.expired` → `CANCELLED`; raw status to `gatewayStatus` (audit only); amount (integer poisha) and metadata `tran_id` checked; `VALID` runs the identical §9.1 sequence as SSLCommerz (save `VALID` payment → atomic decrement → confirm order only if the decrement succeeds, otherwise keep `VALID` and set `cancelled` / `refund_pending`); order status only ever promoted. Checkout Session completion and asynchronous payment-outcome coverage: **Open (API-05)** — see below | **Confirmed (D2, D3, D5)** / **Open** (Checkout Session completion & async outcome coverage) |
| Refund events | `refund.created`, `refund.updated`, `refund.failed` (outcome from Refund object `status`, never event name) and informational `charge.refunded`; strict ownership gate, promote-only existing entries, no `$push` from webhooks; relevant-but-unmatched events return a retryable failure | **Confirmed (D4)** |
| Acknowledge | Success status returned only after commit or recognized duplicate; irrelevant events and events for other accounts/unheld payments acknowledged and ignored | **Confirmed (D3, D4)** |

**Stripe integration choice — Open (API-05):** `02` §10.4/§10.8/§10.9 refers to Checkout Session handling conditionally ("if the Session flow is used") and leaves the choice between a direct PaymentIntent flow and a Checkout Session flow **Open**. This draft does **not** finalize that integration. If **Checkout Session** is selected, the following details remain **Open** and must be specified before the webhook contract is final, without weakening webhook authority:

- **Checkout Session completion handling:** how `checkout.session.completed` (and any related Session event) is correlated to the underlying PaymentIntent, whether Session completion alone can ever drive `VALID`, and how the `stripeEventId` transactional claim, amount check (integer poisha), and metadata `tran_id` check are applied before saving the `VALID` payment and executing the §9.1 sequence (atomic decrement before any order confirmation).
- **Asynchronous payment outcomes:** how asynchronous payment methods that succeed or fail *after* Session completion (for example via `checkout.session.async_payment_succeeded` / `checkout.session.async_payment_failed` or the corresponding `payment_intent.*` events) map onto canonical `VALID` / `FAILED` / `CANCELLED`, how duplicate/late/out-of-order events are claimed idempotently, and how pending/asynchronous states are represented without introducing a new canonical status.
- **Redirect vs webhook boundary:** confirmation remains **exclusively** through the signature-verified Express webhook (**Confirmed (D3, D17)**); Checkout `success_url`/`cancel_url` browser redirects stay UX-only on Next.js frontend routes and never confirm payment or touch inventory.

No finalized Checkout Session integration is invented here; the confirmed `payment_intent.*` coverage and webhook authority are preserved.

### 8.4 Admin refund flow

- **Authorization:** Admin only (`verifyAdmin`); no buyer or operator refund path (**Confirmed (D4)**).
- **Execution:** server-side gateway APIs only — SSLCommerz refund / refund-inquiry API against the original validated transaction (subject to merchant refund settings), or Stripe Refunds API against the PaymentIntent/charge (**Confirmed (D4)**). The gateway call runs **outside** any MongoDB transaction.
- **Reservation and recording:** one atomic conditional update re-checks the refundable remainder including in-flight entries on integer poisha and `$push`es a new append-only `refunds[]` entry (`pending` → `processing` committed before the call → `succeeded` | `failed`); multiple partial refunds allowed; cumulative `succeeded` ≤ `amount`; previous entries never overwritten; `refundStatus`/`refundAmount` derived; failed attempts release their reservation and can be retried as new entries; `gatewayIdempotencyKey` persisted and reused for Stripe attempts (not applicable to SSLCommerz); canonical payment `status` stays `VALID` (**Confirmed (D4, D5)**).
- **Order state:** `paymentStatus` becomes the Proposed `refunded` value only when cumulative `succeeded` refunds equal `amount` on integer poisha; partial refunds leave `refund_pending`; whether to expose a separate `partially_refunded` order value is **Open** (reported in `02` §10.7).
- **API path, request body, and response shape:** **Open (API-06)**.

### 8.5 Stripe Bangladesh merchant-eligibility limitation (must be documented)

**Confirmed (D20, Option B — currency capability only):** BDT is a supported Stripe **presentment** currency for eligible Stripe users per `https://docs.stripe.com/currencies` (checked 2026-12-25). **BDT settlement/payout support is NOT verified and must not be assumed** — presentment ≠ settlement.

**Confirmed (D21, Option B — merchant-country eligibility only):** Bangladesh is **not currently listed** as a supported Stripe merchant-account country per `https://stripe.com/global` (checked 2026-12-25). Stripe may be offered **only** when (1) the merchant's account country is confirmed against Stripe's current supported-country list, (2) the merchant has opened and verified an eligible Stripe account there, and (3) Stripe's local requirements are met (local legal entity, tax ID, physical address, phone, government ID, working website, physical bank account in a supported transfer currency, subject to documented exceptions). **No Bangladesh merchant onboarding or cross-country workaround is assumed** — neither opening an account in another country without meeting all local requirements, nor Stripe Atlas, nor Treasury/stablecoin accounts. The official country list says "with more to come" and must be re-checked if relied upon. D20 and D21 are independent of each other and separate from D5 (amount units).

SSLCommerz (sandbox, BDT) remains the officially specified Req payment option. Preserving Stripe in the API design does **not** assert that a Bangladesh-based merchant can activate or settle Stripe payments.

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
| Replayed Stripe payment event | Partial unique `stripeEventId` index + transactional event claim; duplicate acknowledged without processing; failed transaction rolls back claim for clean retry | **Confirmed (D3)** |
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
| MongoDB, BetterAuth, SSLCommerz and Stripe credentials, Stripe webhook signing secret | Server `.env` — never committed | **Req** (MongoDB/BetterAuth/JWT/SSLCommerz) + **Confirmed (D3, D17)** (Stripe, webhook secret) |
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

- **SSLCommerz `success_url`, `fail_url`, `cancel_url` must point to the deployed Express server, not localhost** (**Req**).
- **Stripe webhook endpoint** on the deployed Express server with raw-body signature verification; Stripe Checkout `success_url`/`cancel_url` on deployed Next.js frontend routes (UX only); all constructed server-side from trusted env config, never client-supplied URLs (**Confirmed (D3, D17)**).
- **MongoDB replica set or sharded cluster** is required for the D3 transactional event claim and refund reservations (**Confirmed consequence (D3)**).
- **Stripe eligibility:** D20 (BDT presentment supported for eligible users; settlement/payout unconfirmed) and D21 (Bangladesh not currently a supported merchant-account country) constrain whether Stripe can be enabled at all for a given deployment; re-check official sources before relying on them (**Confirmed (D20, D21)**).
- No sixth collection for events, refunds, invoices, districts, or analytics summaries (**Req** + **Confirmed (D1, D3, D4, D7A, D19)**).

### 10.4 Rate limiting (Open)

No request-rate limits, throttling thresholds, or abuse-protection rules exist in `00` or `02`. Numeric limits for authentication, order/payment initialization, gateway callbacks/webhooks, refund initiation, and Gemini calls **must not be invented** — **Open (API-03)**.

---

## 11. Decisions Still Needed Before the API Contract Can Be Finalized

Every item in the open table below is an **Open** API contract decision — not a confirmed requirement. Until resolved, the corresponding paths, request/response contracts, status codes, or behaviors cannot be finalized. Implementation and release verification checks are **not** API contract decisions and are tracked separately in [Section 12](#12-implementation-and-release-verification-checklist).

### Resolved in this revision

| # | Decision | Resolution |
| --- | --- | --- |
| **API-02** | **Express error response format & core status codes** | **RESOLVED.** Express endpoints return `{ success: false, message }`. Status codes: `400` validation (including D7A/D7B and password policy), `401` missing/invalid JWT or missing/expired BetterAuth session or JWT/session email mismatch, `403` wrong role or unverified operator on batch create/update, `409` duplicate email (`"email already exists"`) or duplicate-resource conflicts. Endpoints handled directly by BetterAuth (`ALL /api/auth/*splat`) keep BetterAuth's native error responses separate from the Express envelope. |
| **API-04 (Auth & Profile)** | **Authentication and profile HTTP paths** | **RESOLVED (Auth & Profile paths only).** Confirmed routes: `ALL /api/auth/*splat` (BetterAuth handler, including `POST /api/auth/sign-out`), `POST /api/users/jwt` (Express app JWT issuance), `GET /api/users/me` (Express current user read), `PATCH /api/users/profile` (Express profile update via `auth.api.updateUser` after dual-credential email check). Logout = BetterAuth sign-out + client-side application JWT removal. Remaining non-auth missing paths stay **Open** below. |
| **API-09** | **Auth operational details & `isVerified` gate** | **RESOLVED.** Application JWT expires in **15 minutes**, carries **email only** in its payload, and protected requests perform a **fresh DB lookup** by email. Unverified operators may access their dashboard and statistics (`GET /api/operator/stats`), but cannot create or update batches (`403`). Dual-credential routes (`PATCH /api/users/profile`, `PATCH /api/admin/users/:id/verify`) verify both the BetterAuth session and the Bearer JWT and compare their normalized email addresses (`toLowerCase()`) before calling `auth.api.updateUser()` / `auth.api.adminUpdateUser()`. |

### Remaining open API decisions

| # | Decision / conflict | Why it blocks finalization |
| --- | --- | --- |
| **API-01** | **Base path / versioning inconsistency:** `00` uses `/api/...` everywhere; `02` §8.9 (D7A) proposes `GET /api/v1/reference-data/districts`. | Decide global `/api/v1`, one-off Proposed route, or revert to `/api/...`. |
| **API-03** | **Rate limiting / abuse protection.** No Req or DB-design limits exist. | Numeric thresholds for auth, order/payment init, callbacks/webhooks, refunds, and Gemini must be confirmed, not invented. |
| **API-04 (Non-auth)** | **Remaining missing non-auth HTTP paths.** Not specified in `00`/`01`/`02`: `:id` style for crop PATCH/DELETE, SSLCommerz `success_url`/`fail_url`/`cancel_url`, Stripe webhook, admin refund initiation, review submission, invoice download, order details by ID, user dashboard stats. | All remain **Open** rather than invented; frontend route paths in `00` are not Express API paths. |
| **API-05** | **Gateway selection, order-creation vs payment-initialization split, Stripe integration choice & availability contract.** D2 requires `payments.gateway`, but no Req rule defines how gateway is chosen (client field, server config, feature flag), whether `POST /api/orders` triggers initialization or a separate `POST /api/payment/init` request does, the API behavior when Stripe is selected under D21 (Bangladesh unsupported) or D20 (BDT settlement unconfirmed), or whether Stripe uses Checkout Session (including `checkout.session.completed` and asynchronous payment-outcome webhook coverage) or a direct PaymentIntent. | Blocks `POST /api/orders` and `POST /api/payment/init` request/response contracts, the final initialization workflow, and the Stripe webhook event contract without weakening webhook authority. |
| **API-06** | **Refund API surface & order-status enum gap.** D4 confirms Admin-only partial refunds but no HTTP path, body, or response representation. `02` §10.7 also flags whether to expose a separate `partially_refunded` order `paymentStatus`. | Blocks the refund endpoint contract and order-status response enum. |
| ~~**API-07**~~ | **AI feature scope and contracts — RESOLVED (Harvest Assistant chat only).** `POST /api/ai/chat` implemented with concrete request/response schema, status mapping, and buyer-only access; see §4.6. Remaining candidate ideas (Batch description writer, Storage/recipe tips, Price suggestion) are **Open** and may be added later. | Resolved for the Harvest Assistant chat endpoint; operator-oriented ideas remain undecided. |
| **API-08** | **Query parameter & response-envelope details.** Only `GET /api/batches` has a concrete response shape (`{ batches, total, page, totalPages }`) and one literal sort example (`price-asc`). Full `sort` enum, filter/status values and pagination rules for all other list endpoints, `GET /api/crops` active-only behavior, and how the farm average rating is delivered are undefined. | Blocks final list/analytics response contracts and client query builders. |
| **API-10** | **SSLCommerz IPN listener coverage only.** `00` mandates deployed `success_url`/`fail_url`/`cancel_url` plus Validation API checks; IPN listener behavior is unspecified in `00`/`01`/`02`. | Decide callbacks-only vs adding an IPN endpoint without weakening server-side verification. Separate from **API-11 (D22)**; does not resolve same-ID retry/re-initialization. |
| **API-11 (D22)** | **SSLCommerz same-ID retry / re-initialization compatibility only.** Option A (reuse the order-level `tranId` on every init) vs Option B (distinct `tran_id` per init call, conflicting with Req's shared `tranId`). Official SDK guidance says "use unique `tran_id` for each API call"; no official source confirms same-ID re-init after FAILED/CANCELLED or documents explicit duplicate-ID rejection. | Blocks SSLCommerz retry/re-init API semantics. Must **not** assume reuse works; no attempt-scoped gateway ID is introduced here. Separate from **API-10** (IPN coverage). |

---

## 12. Implementation and Release Verification Checklist

These are **implementation / release verification items**, **not** unresolved API contract decisions and **not** confirmed requirements. They are documented design requirements in `docs/02-database-design.md` that have **not** been runtime-tested; each must be verified against the deployed stack before implementation behavior is asserted as tested or the release is accepted.

| # | Verification item | Decision / source | Verification requirement |
| --- | --- | --- | --- |
| V1 | Partial unique index `{ orderId: 1 }` with `partialFilterExpression: { status: 'VALID' }` — at most one `VALID` payment per order, `E11000` handled idempotently, multiple FAILED/CANCELLED attempts allowed | **Confirmed (D16)** | Verify created index behavior and concurrent duplicate-`VALID` handling on the deployed MongoDB instance. |
| V2 | `orders.tranId` CSPRNG generation (28-char format) and bounded E11000 collision retry | **Confirmed (D6)** | Verify cryptographic generation, format, and unique-index collision retry behavior. |
| V3 | `crops.name` case-insensitive unique index with collation `{ locale: 'en', strength: 2 }` on create and rename | **Confirmed (D9A/D9D)** | Verify deployed MongoDB collation behavior and E11000 mapping; no runtime behavior assumed tested. |
| V4 | Manual `createdAt` (`default: Date.now`, `immutable: true`) on `crops`, `batches`, `orders`, `payments` — insert-style `findOneAndUpdate` / `setDefaultsOnInsert` behavior | **Confirmed (D8A)** | Verify `createdAt` is set on insert against the installed Mongoose version; BetterAuth owns `user` timestamps. |
| V5 | Dispatch-ordering invariant: `pending` → `processing` transition commits before any gateway refund API call; no code path bypasses it | **Confirmed (D4)** | Verify reservation/dispatch commit ordering for stale-reservation recovery and ambiguous-outcome handling. |
| V6 | Installed BetterAuth version's support for updating custom `additionalFields` via `auth.api.updateUser` and the Admin Plugin's verification APIs (no direct Mongoose fallback) | **Confirmed (D12)** | Verify compatibility before relying on the exclusive BetterAuth write path; errors map under the D9D convention gap. |
| V8 | AI endpoint `POST /api/ai/chat` — buyer-only JWT auth, 1–500 trimmed-char validation, read-only Crop/Batch queries, stateless no-history, safe error classification (structured SDK status + text fallback), no raw provider/secret leakage | **Resolved (API-07)** | Verify end-to-end with valid buyer JWT; confirm 400/401/403/429/500/503 status mapping and that no Order/Payment/inventory mutations occur. |

---

*This first draft is based on `docs/00-original-requirements.md`, `docs/01-project-overview.md`, and resolved decisions D1–D21 of `docs/02-database-design.md`. D22 remains unresolved; nothing marked **Proposed** or **Open** is a confirmed requirement.*
