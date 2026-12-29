# KrishiHaat — Database Design

> **Documentation series:** 02 — Database Design
> **Primary source of truth:** [`docs/00-original-requirements.md`](./00-original-requirements.md)
> **Related documents:** [`docs/01-project-overview.md`](./01-project-overview.md)

---

## How to read this document

Every field and rule below carries a **Source** marker:

| Marker | Meaning |
| --- | --- |
| **Req** | Confirmed requirement stated in `docs/00-original-requirements.md`. Must be implemented as written. |
| **Proposed** | A design decision introduced by this document to fill a gap. **Not yet confirmed** — listed and consolidated in [Section 11 — Unresolved Database Decisions](#11-unresolved-database-decisions). |

Nothing marked **Proposed** may be treated as a requirement until it is confirmed.

> **Confirmed optional features:** two features from the requirements' optional list are now **confirmed scope** — *Rating & Review* and *PDF Invoice*. Their behavioural rules (stated in the requirements and confirmed with additional detail during documentation) are marked **Req**; the storage and generation designs introduced to implement them are marked **Proposed**.

---

## 1. Database Technology and Design Approach

### 1.1 Technology

| Aspect | Choice | Source |
| --- | --- | --- |
| Database | **MongoDB** (document store) | Req — tech stack |
| ODM | **Mongoose** (schemas, validation, models) | Req — tech stack |
| Model placement | One Mongoose model per application collection, created **inside its feature module** (`modules/crop`, `modules/batch`, `modules/order`, `modules/payment`, `modules/ai`) following the Module 57 modular pattern | Req |
| Analytics | MongoDB **aggregation** pipelines (`$match`, `$group`, `$sum`) for Operator and Admin dashboards | Req |
| Auth storage | **BetterAuth MongoDB adapter** — owns its own collections automatically | Req |

### 1.2 Design approach

1. **Exactly five application-owned collections.** KrishiHaat's own data lives in `users`, `crops`, `batches`, `orders`, `payments`. The confirmed optional features add **no sixth collection**: Rating & Review is embedded inside `orders` ([Section 3.6](#36-rating-and-review-embedded-in-orders)) and the PDF Invoice stores nothing — it is derived from existing data at download time ([Section 3.7](#37-pdf-invoice-derived-from-existing-data)). See [Section 2.1](#21-application-owned-collections-exactly-5).
2. **BetterAuth-managed collections are never application-owned.** `user`, `session`, `account`, `verification` are created and written by BetterAuth; the application does not define competing schemas for them ([Section 4](#4-betterauth-managed-collections-not-application-owned)).
3. **Denormalized snapshots instead of joins.** Master data and pricing are *copied* into dependent documents at write time (`batches.cropName`, `orders.pricePerKg`, `payments.cropName`, …). MongoDB has no foreign keys, so history survives later edits of the source record and reads avoid `$lookup`.
4. **Server-authoritative values.** Money (`totalAmount`), inventory (`availableKg`), and role assignment are computed or coerced on the server; values arriving from a client are never trusted (Req).
5. **Atomic single-document updates for money-critical state.** Inventory decrement uses one conditional `findOneAndUpdate` — never a read-modify-write in JavaScript (Req, [Section 9](#9-atomic-inventory-update-and-overselling-prevention)).
6. **Application-level referential integrity.** References are logical `ObjectId` links plus copied snapshot fields; existence and delete rules are enforced in service code because MongoDB enforces no referential constraints (Proposed consequence of Req delete rules).

### 1.3 Physical collection inventory

| Physical collection | Owner | Counted among the 5? | Source |
| --- | --- | --- | --- |
| `user` (physical) = logical `users` domain (**D1 resolved**) | BetterAuth (owner) + application (mapped model) | Yes, as the `users` domain | Req + D1 |
| `crops` | Application (`modules/crop`) | Yes | Req |
| `batches` | Application (`modules/batch`) | Yes | Req |
| `orders` | Application (`modules/order`) | Yes | Req |
| `payments` | Application (`modules/payment`) | Yes | Req |
| `session` | BetterAuth (auto-created) | **No** | Req |
| `account` | BetterAuth (auto-created) | **No** | Req |
| `verification` | BetterAuth (auto-created) | **No** | Req |

> **Requirements note (verbatim intent):** BetterAuth's MongoDB adapter stores users in its own `user` collection and also creates `session`, `account`, and `verification` automatically. *"Treat `user` as the users collection and add extra fields with `additionalFields`."* The auto-created auth collections are not counted in the 5.

---

## 2. Collection Inventory

### 2.1 Application-owned collections (exactly 5)

| # | Collection | Module | Created / updated by | Purpose (Req) |
| --- | --- | --- | --- | --- |
| 1 | `users` *(logical domain → physical `user`, **D1 resolved**)* | `modules/user` (Proposed placement) | Register, Update Profile, Admin; BetterAuth owns auth material | Every account, its role and profile; operators also have a farm name and verified flag |
| 2 | `crops` | `modules/crop` | Admin (full CRUD) | Master list of crops that batches are created from |
| 3 | `batches` | `modules/batch` | Verified Operator | One upcoming harvest of one crop, with kg capacity and price |
| 4 | `orders` | `modules/order` | User; status follows the batch | A buyer's pre-order of N kg from one batch; also carries the embedded optional **review** (Section 3.6) |
| 5 | `payments` | `modules/payment` | Payment flow (Stripe in current scope; `gateway` discriminator retains `sslcommerz` from the requirements-specified design) | Every transaction record (valid, failed, or cancelled); also the payment side of the **PDF invoice** source data (Section 3.7) |

> **Confirmed optional features change the count: none.** Rating & Review is embedded in `orders` (Section 3.6); the PDF Invoice is a derived view over `orders` + `payments` that persists nothing (Section 3.7). The application-owned collection count remains **exactly 5** (Req).

> **D1 (resolved) — one shared collection, no duplication.** The logical `users` domain maps onto BetterAuth's physical `user` collection (Option A). The application's Mongoose `User` model declares `collection: 'user'` explicitly, so domain #1 is served by that single collection: **no separate `users` collection is created and no account record exists twice**. BetterAuth remains the owner of auth material; the application reads the same documents through its mapped model and writes only `additionalFields` values (write mechanism resolved: **BetterAuth server APIs only — D12**). The five-domain requirement is therefore satisfied with five domain collections plus the three BetterAuth auth collections, unchanged.

### 2.2 BetterAuth-managed collections (not application-owned)

| Collection | Owner | Purpose | Application may… | Source |
| --- | --- | --- | --- | --- |
| `user` | BetterAuth adapter | Canonical account record (name, email, image, verification flag) extended with the application's `additionalFields` — also the physical home of the logical `users` domain (**D1 resolved**, Section 3.1) | Read it (directly or via the mapped `User` model), and write **only** the `additionalFields` values through BetterAuth/admin flows (write mechanism resolved — **D12**: BetterAuth server APIs only; **no direct Mongoose writes**) | Req |
| `session` | BetterAuth (auto) | Login sessions | Read indirectly via BetterAuth only | Req |
| `account` | BetterAuth (auto) | Provider accounts — credential password hash, Google OAuth linkage | **Never read or write** application-side | Req |
| `verification` | BetterAuth (auto) | Email-verification / password-reset tokens | **Never read or write** application-side | Req |

**Hard rules (Req):**

- These collections are **not** counted among the 5 and must **not** be redefined as application-owned collections.
- No Mongoose application model may be created for `session`, `account`, or `verification`.
- Password material is never an application field; credential handling belongs entirely to BetterAuth.

---

## 3. Application Collection Schemas

Column legend: **Source** = `Req` or `Proposed` (see top of document). "Required" states marked *Proposed* are schema-level decisions where the requirements only describe behaviour or forms.

> **Monetary precision policy (Proposed — D5 resolved, Option A):** every persisted monetary value in this document — `pricePerKg`, `deliveryCharge`, `totalAmount`, `payments.amount`, `refunds[].amount`, and the derived refund summaries — is stored in **major-unit BDT with exactly 2 decimal places**, preserving the Req representation and D2's canonical payment schema.
>
> 1. **Rounding:** a single documented mode — **half-up (round half away from zero)** — applied at every write (order creation, refund initiation) and at every gateway boundary. A money value with more than 2 decimal places is never persisted.
> 2. **Exact operations use integer poisha:** any comparison or arithmetic that must be *exact* — the refund cap, `refundableAmount`, the full-refund equality that writes the order's `refunded`, the confirmation amount check, and the invoice cross-check — is evaluated on **integer poisha** (`poisha = round(amount × 100)`), where IEEE-754 arithmetic is exact for integers up to 2^53 (≈ 9 × 10^13 BDT, far beyond realistic amounts). Floating-point representation error therefore cannot break a cap, block a valid remainder, or flip a full-refund test.
> 3. **Stripe conversion (exact, single place):** major → minor: `amountMinor = round(amountMajor × 100)`, sent as Stripe's integer `amount`; minor → major: `amountMajor = amountMinor / 100` (exact — an integer divided by 100 lands on 2 decimal places with no rounding choice). Conversion happens **only** in the Stripe adapter (request build, webhook/refund payload parse); Stripe requests set `currency: 'BDT'` explicitly. **D20 resolved (Option B, currency capability only):** BDT is a supported Stripe presentment currency for eligible Stripe users per Stripe supported-currencies docs (checked 2026-12-25); BDT settlement/payout support remains unconfirmed and must not be assumed. **D21 resolved (Option B, merchant-country eligibility only):** Bangladesh is not currently listed as a supported Stripe merchant-account country (https://stripe.com/global, checked 2026-12-25); Stripe is offered only where the merchant's account country is supported and the merchant has opened/verified an eligible Stripe account there under Stripe's local requirements. Separate from BDT settlement/payout, which remains unconfirmed.
> 4. **SSLCommerz:** unchanged — `total_amount` stays a major-unit decimal exactly as Req specifies; no conversion, no rounding change.
> 5. **BSON Decimal128 — evaluated, not adopted (Proposed):** Decimal128 would remove binary representation error at rest, but requires `mongoose.Schema.Types.Decimal128` throughout, has no native JavaScript arithmetic (every sum/compare needs `bson.Decimal128` wrappers), complicates `$expr` filters and Mongoose casting, and adds serialization friction in API responses. Because rule 2 already makes every exact operation exact, the added complexity is unjustified; money fields stay BSON `Number` (double) under rules 1–2. Revisit only if a future requirement demands arbitrary-precision decimal storage.

### 3.1 `users`

> **Physical mapping (D1 resolved — Option A):** BetterAuth's `user` collection *is* the users collection, extended via `additionalFields` (`role`, `phone`, `district`, `address`, `farmName`, `isVerified` — Req). The application's Mongoose `User` model maps onto it with an explicit `collection: 'user'` option (Proposed mechanism) — this schema describes the **logical account fields** the application depends on, stored in that single physical collection. There is **no `password` field** — credentials are BetterAuth-managed (Section 4). **Profile and verification writes go through BetterAuth's server APIs only (D12 resolved) — no direct Mongoose writes to this collection.**

| Field | Type | Source | Required / Optional | Default | Validation rules |
| --- | --- | --- | --- | --- | --- |
| `_id` | ObjectId | Req | Required (system) | Auto-generated | — |
| `name` | String | Req | Required | — | Non-empty; trim (Proposed) |
| `email` | String | Req | Required | — | Valid email format; **unique** (duplicate registration returns "email already exists" — Req); stored lowercase (Proposed) |
| `image` | String (URL) | Req (host) / Proposed (requiredness) | Optional | Absent or `null` (Proposed) | `http(s)` URL; image uploaded via ImgBB or any image host (Req); URL format check (Proposed) |
| `role` | String | Req | Required | `'user'` | Enum `user`, `operator`, `admin`; on the server, any incoming value other than `user`/`operator` is saved as `user` (Req); `admin` cannot be chosen at registration (Req); Google login users get `user` (Req) |
| `phone` | String | Req (field) / Proposed (requiredness, format policy) | Required on the credential registration form (Proposed); **not** required for Google-login users, who keep no phone until they add one (Proposed — **D7B**) | — | Stored as a **string** in **E.164** canonical form `+8801XXXXXXXXX` (**D7B resolved**, Section 8.9): accepts national `01XXXXXXXXX` and international `+8801XXXXXXXXX`, both normalizing to the same E.164 value; validated **server-side** at registration and every profile update (client checks are UX only); unsupported formats and invalid BD mobile numbers rejected; no OTP/SMS/phone authentication (D7B) |
| `district` | String | Req (field) / Proposed (requiredness) | Required at registration (Proposed) | — | Must be one of the **64 districts of Bangladesh** (Req); dropdown of 64 on the register form (Req); canonical source is the static server constant `server/src/constants/bangladesh-districts.ts` (Proposed — **D7A resolved**), validated server-side against that same list on every write; **no districts collection** — five-collection rule preserved; full canonical list in Section 8.9 |
| `address` | String | Req (purpose) / Proposed (requiredness) | Optional at creation (Proposed) | Absent (Proposed) | Non-empty when provided (Proposed); delivery address for users, farm address for operators (Req) |
| `farmName` | String | Req (field) / Proposed (conditional rule) | Required when `role = operator`; not applicable to users (Proposed) | Absent for users (Proposed) | Operators must provide a Farm/Group Name at registration (Req); example "Barind Mango Growers" (Req) |
| `isVerified` | Boolean | Req | Operators: stored from registration (Proposed) | `false` (Req) | `false` on operator register (Req); set to `true` only by the Admin (Req); meaningful for operators only; recommend immutability outside the admin verify path (Proposed) |
| `createdAt` | Date | Req | Required (auto) | Account creation time | BetterAuth-owned on the physical `user` collection (**D1**) — the application never introduces, alters, or maintains this timestamp or `updatedAt` (**D8A**); the manual application policy (`default: Date.now`, `immutable: true`) covers only the four application-managed collections (Section 6 item 7) |

**Unique indexes:** `email` — enforced for uniqueness (Req: duplicate-registration error; in practice created by BetterAuth on the shared `user` collection — **D1 resolved**).

**Not stored here:** `password`, password hashes, session tokens — all BetterAuth-managed (Section 4).

### 3.2 `crops`

| Field | Type | Source | Required / Optional | Default | Validation rules |
| --- | --- | --- | --- | --- | --- |
| `_id` | ObjectId | Req | Required (system) | Auto-generated | — |
| `name` | String | Req | Required | — | **Unique** across the collection (Req), enforced by a **case-insensitive** unique index with collation `{ locale: 'en', strength: 2 }` (**D9A**): case-only variations (`Himsagar Mango` vs `himsagar mango`) are rejected, while the **original display casing of the stored value is preserved** — never lowercased. Server-side `trim()` before **create and rename**; empty or whitespace-only names rejected; trimmed value stored with casing intact; identical normalization on both operations (Proposed — **D9B**); client-side validation is UX only, never authoritative |
| `category` | String | Req | Required | — | Enum exactly: `Fruit`, `Vegetable`, `Rice & Grain`, `Fish`, `Honey & Dairy`, `Spice` (Req) |
| `image` | String (URL) | Req (field) / Proposed (requiredness) | Required (Proposed) | — | `http(s)` URL (Proposed) |
| `season` | String | Req (field) / Proposed (requiredness) | Optional (Proposed) | Absent (Proposed) | Free text, e.g. "May to July" (Req example); recommended — the AI price-suggestion idea uses crop and season (Proposed) |
| `description` | String | Req (field) / Proposed (requiredness) | Optional (Proposed) | Absent (Proposed) | Short description (Req) |
| `isActive` | Boolean | Req | Required | `true` (Req) | Inactive crops cannot be used for new batches (Req) |
| `createdAt` | Date | Req | Required (auto) | Creation time | — |

**Unique indexes:** `name` (Req) — **case-insensitive** unique index with collation `{ locale: 'en', strength: 2 }` (Proposed — **D9A**). It applies to **all** crop documents regardless of `isActive`: deactivating a crop does **not** release its name and **no partial unique index** is used; a name is reusable only after the original crop is legitimately deleted under the unused-crop deletion rule (**D9C**). The index is the **authoritative** duplicate guard on **both create and rename**; an `E11000` duplicate-key failure maps to a clear client error on each path, and any service-level pre-check exists only to friendlier-error — it never replaces the index; check-then-insert / check-then-update as sole protection is **rejected** (**D9D**; Option C rejected: contradicts the required unique-index design and is vulnerable to concurrent-write races). Equality queries intended to use this index must pass the matching collation; crop lookups by `cropId` need no change (**D9A**). **Deployed MongoDB collation behavior must be verified during implementation — no runtime behavior has been tested.**

**Delete rule (Req):** a crop used by any batch cannot be deleted — only made inactive.

### 3.3 `batches`

| Field | Type | Source | Required / Optional | Default | Validation rules |
| --- | --- | --- | --- | --- | --- |
| `_id` | ObjectId | Req | Required (system) | Auto-generated | — |
| `cropId` | ObjectId → `crops` | Req | Required | — | Must reference an existing crop; the crop must be **active** at creation (Req business rule, enforced in service) |
| `cropName` | String | Req | Required | Copied from the crop | Snapshot; immutable after creation (Proposed) |
| `category` | String | Req | Required | Copied from the crop | Same enum as `crops.category` (Req value list; mirrored validation Proposed); immutable (Proposed) |
| `title` | String | Req (form field) | Required | — | Non-empty (Proposed); e.g. "Rajshahi Himsagar Mango, early harvest" (Req) |
| `description` | String | Req (form field) | Required | — | Farm, quality and packing details (Req) |
| `image` | String (URL) | Req (form field) | Required | — | `http(s)` URL (Proposed) |
| `district` | String | Req (form field) | Required | — | Where it is grown (Req); one of the 64 districts (Proposed — dropdown consistency with register form); validated server-side against the same canonical constant as registration and order creation (**D7A resolved**, Section 8.9) |
| `harvestDate` | Date | Req | Required | — | Expected harvest date; **orders close on this date** (Req); must be a **future** date at creation (Req: "future harvest date") |
| `totalKg` | Number | Req (form field) | Required | — | Positive (Req: "all numbers positive"); whole kilograms (Proposed); **immutable after creation** (approved Option A inventory policy — any PATCH containing `totalKg`, even with the same value, is rejected with 400; `immutable: true` in the schema as defence-in-depth) |
| `availableKg` | Number | Req | Required | `= totalKg` at creation (Req) | `0 ≤ availableKg ≤ totalKg` and `totalKg = availableKg + paidKg` invariants (Req intent; approved Option A); drops **only** through a successfully validated payment using the atomic conditional update in [Section 9](#9-atomic-inventory-update-and-overselling-prevention) (Req); order creation never reserves or deducts inventory; at `0` the batch shows **Sold Out** and cannot be ordered (Req); `min: 0` schema guard (Proposed — see caveat in Section 6); no restock or manual adjustment policy is defined yet |
| `pricePerKg` | Number | Req (form field) | Required | — | Positive (Req); price in BDT (Req) — major units, 2 decimal places (monetary policy, Section 3 intro; **D5 resolved**) |
| `minOrderKg` | Number | Req (form field) | Required | — | Positive (Req); e.g. `5` (Req example); ≤ `totalKg` (Proposed); whole number (Proposed) |
| `deliveryCharge` | Number | Req (form field) | Required | — | Positive (Req: "all numbers positive"); flat delivery charge per order in BDT (Req) — major units, 2 decimal places (monetary policy; **D5 resolved**) |
| `status` | String | Req | Required | `'open'` (Req) | Enum `open`, `dispatched`, `delivered`, `cancelled`; transitions per [Section 8.3](#83-batch-status-state-machine-req); `delivered` and `cancelled` are final (Req) |
| `operatorName` | String | Req | Required | Copied from the logged-in operator | Snapshot; immutable (Proposed) |
| `operatorEmail` | String | Req | Required | Copied from the logged-in operator | Ownership key — only this operator may change the batch (Req); immutable (Proposed); indexed (Proposed) |
| `farmName` | String | Req | Required | Copied from the logged-in operator | Snapshot; immutable (Proposed) |
| `createdAt` | Date | Req | Required (auto) | Creation time | — |

**Unique indexes:** none specified by the requirements (Proposed: none needed — batches are not natural unique entities).

**Not stored:** a `soldOut` flag. Sold-out is **derived** from `availableKg === 0` (Proposed derivation of a Req display rule), so it can never drift from inventory.

### 3.4 `orders`

| Field | Type | Source | Required / Optional | Default | Validation rules |
| --- | --- | --- | --- | --- | --- |
| `_id` | ObjectId | Req | Required (system) | Auto-generated | — |
| `batchId` | ObjectId → `batches` | Req | Required | — | Must reference an existing batch; ordering rules (open, not past harvest) enforced in service (Req) |
| `batchTitle` | String | Req (group typed `Mixed`) | Required | Copied from the batch | Snapshot; immutable (Proposed) |
| `cropName` | String | Req (group typed `Mixed`) | Required | Copied from the batch | Snapshot; immutable (Proposed) |
| `image` | String (URL) | Req (group typed `Mixed`) | Required | Copied from the batch | Snapshot; immutable (Proposed) |
| `harvestDate` | Date | Req (group typed `Mixed`) | Required | Copied from the batch | Snapshot; immutable (Proposed). The requirements group `batchTitle, cropName, image, harvestDate` under **Mixed** without individual types (Req); the concrete per-field types above — String, String, String (URL), Date, all Required — are now **confirmed (D8B resolved)** as a Proposed refinement; `batchId` remains the separate ObjectId reference, not replaced by these snapshots |
| `operatorEmail` | String | Req | Required | Copied from the batch | Snapshot; immutable (Proposed) |
| `farmName` | String | Req | Required | Copied from the batch | Snapshot; immutable (Proposed) |
| `buyerName` | String | Req | Required | From the logged-in user | Immutable after creation (Proposed) |
| `buyerEmail` | String | Req | Required | From the logged-in user | Scope key — buyers see only their own orders (Req); indexed (Proposed); immutable (Proposed) |
| `buyerPhone` | String | Req (form field) | Required | — | Non-empty (Proposed); **same policy as `users.phone` (D7B resolved)**: national `01XXXXXXXXX` or international `+8801XXXXXXXXX` input, normalized to E.164 `+8801XXXXXXXXX` before storage, validated server-side at order creation (Section 8.9) |
| `deliveryAddress` | String | Req (form field) | Required | — | Non-empty (Proposed) |
| `deliveryDistrict` | String | Req (form field) | Required | — | One of the 64 districts (Proposed list reuse, **D7A resolved**) — the same canonical constant used by registration, batch creation, and profile updates, validated server-side (Section 8.9) |
| `quantityKg` | Number | Req | Required | — | **Whole number** (Req); ≥ batch `minOrderKg` and ≤ batch `availableKg` (Req, enforced in service pre-check and by the atomic guard in Section 9); ≥ 1 schema minimum (Proposed) |
| `pricePerKg` | Number | Req | Required | Copied from the batch **at order time** | Snapshot; immutable (Proposed); major-unit BDT, 2 dp (monetary policy; **D5 resolved**) |
| `deliveryCharge` | Number | Req | Required | Copied from the batch **at order time** | Snapshot; immutable (Proposed); major-unit BDT, 2 dp (monetary policy; **D5 resolved**) |
| `totalAmount` | Number | Req | Required | — | **Always calculated on the server**: `quantityKg × pricePerKg + deliveryCharge` (Req); never taken from the client (Req); the computed result is **rounded to 2 decimal places (half-up)** before storage (monetary policy, Section 3 intro; **D5 resolved**); the formula cannot be re-evaluated inside the schema without the batch document, so it is verified in the order service (Proposed note) |
| `status` | String | Req | Required | `'pending'` (Req) | Enum `pending`, `confirmed`, `dispatched`, `delivered`, `failed`, `cancelled` (Req); follows batch status changes (Req) |
| `paymentStatus` | String | Req | Required | `'unpaid'` (Req) | Enum `unpaid`, `paid`, `refund_pending` (Req); **Proposed** fourth value `refunded`, written only after verified gateway results show the payment is **fully** refunded — cumulative `succeeded` refunds **equal `amount`, compared as integer poisha** (monetary policy, Section 3 intro) (D4 refined, Section 10.7); partial refunds leave it `refund_pending` |
| `tranId` | String | Req | Required | Generated server-side at order creation | **Unique** (Req: "Unique transaction ID sent to SSLCommerz"); format **resolved (D6)**: `KH-<UTC YYYYMMDDHHMMSS>-<10-char uppercase alphanumeric CSPRNG>` — exactly **28 characters**, characters limited to `A–Z`, `0–9`, `-` (Proposed format; Req uniqueness/scope unchanged); generation timing, reuse and collision handling below (Section 10.5); SSLCommerz same-ID re-initialization compatibility remains open (**D22**) |
| `review` | Embedded subdocument or `null` | Req (feature) / Proposed (storage) | Optional — absent until the buyer submits | `null` (Proposed) | Exactly one per order, set only through the eligibility flow in [Section 3.6](#36-rating-and-review-embedded-in-orders); immutable once set — no buyer edit/delete and no admin moderation (Req, confirmed — **D18**) |
| `createdAt` | Date | Req | Required (auto) | Order time | — |

**Unique indexes:** `tranId` (Req).

**Order status vocabulary (Req):** `pending` → `confirmed` (validated payment) → `dispatched` → `delivered`; failure paths to `failed` or `cancelled`. Combined with `paymentStatus` values `unpaid`, `paid`, `refund_pending`.

### 3.5 `payments`

> Base record below is the **canonical payment schema for both gateways (D2 resolved — Option A)**. The SSLCommerz fields required by the requirements are preserved exactly; the `gateway` discriminator, the generalised `paymentMethod` label, `gatewayStatus`, and the Stripe identifiers (Section 10.3) complete the same single record for Stripe. There is **one `payments` collection** — no second payment collection exists. The SSLCommerz flow itself is unchanged; full dual-gateway design in [Section 10](#10-payment-transaction-record-design-sslgateway--stripe). **D20 resolved (Option B, currency capability only):** BDT is a supported Stripe presentment currency for eligible Stripe users per Stripe supported-currencies docs (https://docs.stripe.com/currencies, checked 2026-12-25); BDT settlement/payout support remains unconfirmed (presentment ≠ settlement) and must not be assumed. **D21 resolved (Option B, merchant-country eligibility only):** Bangladesh is not currently listed as a supported Stripe merchant-account country (https://stripe.com/global, checked 2026-12-25); Stripe is offered only where the merchant's account country is supported and the merchant has opened/verified an eligible Stripe account there under Stripe's local requirements — no cross-country/Atlas/Treasury onboarding workaround assumed. D5 resolved only the amount-unit question.

| Field | Type | Source | Required / Optional | Default | Validation rules |
| --- | --- | --- | --- | --- | --- |
| `_id` | ObjectId | Req | Required (system) | Auto-generated | — |
| `gateway` | String | Proposed (confirmed — **D2**) | **Required** | — | Enum `sslcommerz`, `stripe` — **discriminator**; every record declares its gateway so `valId`/`paymentMethod`/`gatewayStatus` semantics are unambiguous |
| `orderId` | ObjectId → `orders` | Req | Required | — | The paid (or attempted) order; linked with `tranId` (Req) |
| `batchId` | ObjectId → `batches` | Req | Required | — | The batch the payment is for; copied at record creation (Proposed) |
| `tranId` | String | Req | Required | Same as the order's `tranId` | **Not unique** — one order may have several transaction records (a failed try, then a valid one), all sharing the order's `tranId` (Req relationship definition); the value is **reused unchanged across every payment attempt and both gateways**, never regenerated per attempt (**D6 resolved**, Section 10.5); no unique index on this field (Req, unchanged) |
| `valId` | String | Req | Optional — **valid SSLCommerz payments only** (Req) | Absent for FAILED/CANCELLED and for all `gateway = 'stripe'` records | SSLCommerz Validation API ID; SSLCommerz-specific, meaningless for Stripe (see Section 10) |
| `amount` | Number | Req | Required | — | Amount in **major-unit BDT, exactly 2 decimal places** (**D5 resolved** — monetary policy, Section 3 intro); must equal the order's `totalAmount` when the payment is validated — compared after **integer-poisha normalization** (Req: validation "check amount"; Proposed equivalent for Stripe, Section 10.8) |
| `currency` | String | Req | Required | `'BDT'` (Req value) | Fixed BDT for the SSLCommerz flow (Req); Stripe requests set `currency: 'BDT'` explicitly. **D20 resolved (Option B, currency capability only):** BDT is a supported Stripe presentment currency for eligible Stripe users (Stripe supported-currencies docs, checked 2026-12-25); **BDT settlement/payout support remains unconfirmed** and must not be assumed. **D21 resolved (Option B, merchant-country eligibility only):** Bangladesh is not currently listed as a supported Stripe merchant-account country (https://stripe.com/global, checked 2026-12-25); Stripe is offered only where the merchant's account country is supported and the merchant has opened/verified an eligible Stripe account there under Stripe's local requirements — no cross-country/Atlas/Treasury onboarding workaround assumed. D5 resolved the amount-unit question only. |
| `status` | String | Req | Required | — | **Canonical** enum `VALID`, `FAILED`, `CANCELLED` (Req) — identical for both gateways (D2 resolved); gateway outcomes are mapped onto it (Section 10.4); the raw gateway status is kept separately in `gatewayStatus` |
| `gatewayStatus` | String | Proposed (confirmed — **D2**) | Optional | Absent | The gateway's **raw** status verbatim (e.g. Stripe `succeeded`, `payment_failed`, `canceled`) — stored for debugging/audit only; **never** used by application logic, dashboards, or inventory rules, which read `status` exclusively |
| `paymentMethod` | String | Req (as `cardType`) / Proposed (generalised name) | Optional (Proposed) | Absent when the gateway returns none | Gateway-agnostic payment-method label (D2 resolved): for SSLCommerz, written from the gateway's `cardType` response (e.g. `bKash`, `VISA` — Req values); for Stripe, its method label (e.g. `card`, `visa`). One field, no duplicate storage — application-facing reads (invoice, dashboards) use `paymentMethod` |
| `buyerEmail` | String | Req | Required (Proposed) | Copied for history and analytics (Req) | Immutable snapshot (Proposed) |
| `operatorEmail` | String | Req | Required (Proposed) | Copied for history and analytics (Req) | Immutable snapshot (Proposed); indexed for operator revenue (Proposed) |
| `cropName` | String | Req | Required (Proposed) | Copied for history and analytics (Req) | Immutable snapshot (Proposed) |
| `refunds` | Array of embedded refund subdocuments | Proposed (confirmed — **D4**) | Optional | `[]` (Proposed) | **Append-only history** — one entry per refund attempt; entries are never overwritten or removed, only the targeted entry's own fields transition (Section 10.3). **Multiple partial refunds per payment are allowed**; the sum of `succeeded` entries may never exceed `amount` (D4 refined, Section 10.7) |
| `createdAt` | Date | Req | Required (auto) | Transaction time | — |
| *Stripe extension fields* | — | **Proposed** (confirmed core: `gateway`) | — | — | See [Section 10.3](#103-dual-gateway-extension-fields) — Stripe identifiers (`gateway` itself is a required core field above); refund fields now apply to **both** gateways as the embedded `refunds` array (D4 refined, Section 10.7) |

**Unique indexes:** **none on `tranId`** (multiple payment records per order are legal — Req). Additional Proposed constraints are listed in Section 10.6.

### 3.6 Rating and Review (embedded in `orders`)

> **Feature (Req, confirmed):** buyers submit a **1–5 star rating and a written review only after an order is delivered**; the **farm/operator's average rating is shown on batch cards**; **duplicate reviews for the same eligible order are prevented**; **users can review only their own delivered orders**. The requirements list this as an optional feature and never design its storage — the embedding choice below is **Proposed** (this resolves former Decision **D14**).

**Design decision (Proposed):** embed the review as a single optional subdocument `orders.review` (one order → zero or one review) rather than a sixth `reviews` collection:

1. Keeps the application-owned collection count at exactly **5** (Req).
2. The eligibility rules (own order + `delivered` + not yet reviewed) and duplicate prevention collapse into **one atomic conditional update on one document** — the same safety pattern as Section 9.
3. Farm identity (`operatorEmail`, `farmName`) is already denormalized on the order, so the average on batch cards is a single aggregation over `orders` with no join.
4. Orders are never deleted by any requirement rule, while batches may be deleted (Section 5.3) — embedding on `orders` cannot destroy review history, unlike embedding on `batches`.

**Subdocument schema:**

| Field | Type | Source | Required / Optional | Default | Validation rules |
| --- | --- | --- | --- | --- | --- |
| `review.rating` | Number | Req (1–5 stars) | Required when a review exists | — | Integer **1–5** inclusive (Req); whole stars only |
| `review.comment` | String | Req ("written review") | Required | — | Non-empty (Req intent); trimmed (Proposed); length bounds 3–500 characters (Proposed) |
| `review.createdAt` | Date | Req (record-keeping) / Proposed (field) | Required (auto) | Submission time | — |
| `review.reviewerName` | String | Proposed | Optional | Copied from `order.buyerName` | Display convenience only; identity is authoritative via `order.buyerEmail` (Proposed) |

**Not stored** (Proposed — no duplication): reviewer identity beyond `order.buyerName`/`order.buyerEmail`, farm identity (`order.operatorEmail`, `order.farmName`), batch/crop identity (`order.batchId`, `order.cropName`), and any aggregate/average value. Averages are always computed live (Section 3.6.1).

**Eligibility and access rules:**

| # | Rule | Source |
| --- | --- | --- |
| 1 | Only a buyer with role `user` may submit (operators and admins have no orders; the feature is buyer-facing) | Req (feature is for buyers) |
| 2 | The order must belong to the requester — filter by `buyerEmail` from the JWT, never from the URL or body | Req (token-scoping rule applied) |
| 3 | `order.status` must be `'delivered'` — reviews are allowed only after delivery | Req |
| 4 | At most **one review per order**; a second submission for the same order is rejected | Req (confirmed) |
| 5 | `review.rating` is an integer 1–5; `review.comment` is required | Req |
| 6 | A review cannot be edited or deleted by the buyer after submission; no admin moderation or removal flow exists | Req (confirmed — **D18**) |

**Write path — one atomic conditional update (Proposed technique, mirrors Section 9):**

```js
const updated = await Order.findOneAndUpdate(
  { _id: orderId, buyerEmail: emailFromToken, status: 'delivered', review: null },
  { $set: { review: { rating, comment, createdAt: new Date() } } },
  { new: true }
);
// updated === null → not eligible: wrong owner, not delivered, or already reviewed → reject (403/409, Proposed)
```

The filter simultaneously enforces ownership, delivery state, and duplicate prevention in a single atomic operation — no check-then-act race, no unique index required for dedup (the `review: null` predicate is the guard).

**3.6.1 Average rating on batch cards (Proposed read path, Req outcome)**

The requirements require the farm's average on batch cards. Computed **live** with MongoDB aggregation over `orders` (consistent with the Req aggregation-first rule; nothing denormalized, so no drift):

```js
Order.aggregate([
  { $match: { operatorEmail: { $in: operatorEmailsOfVisibleBatches }, 'review.rating': { $exists: true } } },
  { $group: { _id: '$operatorEmail', avgRating: { $avg: '$review.rating' }, reviewCount: { $sum: 1 } } },
]);
```

- One aggregation per rendered batch list; results keyed by `operatorEmail` join onto cards in memory.
- Operators with no reviews yet show no rating (Proposed display rule — not "0 stars").
- Batch-level averages are **not** confirmed — only the farm/operator average is (Req).

**3.6.2 Indexes**

| Index | Purpose | Source |
| --- | --- | --- |
| `{ operatorEmail: 1, 'review.rating': 1 }` | Farm average aggregation above (`$match` + `$avg` covered) | Proposed |
| No index on `review` itself | Eligibility filter runs on `_id` (primary key) + equality fields; dedup needs no unique index | Proposed |

**3.6.3 Relationships**

- `orders` 1 : 0..1 `review` — embedded, not a cross-collection relationship; the ER map in Section 5.1 is unchanged.
- Derived references reused from the order: reviewer (`buyerEmail`), farm (`operatorEmail`), batch (`batchId`) — no new `ObjectId` fields (Proposed).

**3.6.4 Deletion behaviour**

- Reviews live on `orders`; **orders are never deleted** by any requirement rule → reviews persist for the life of the data (Proposed consequence of Req).
- Batch deletion (allowed only with no confirmed orders — Req) cannot remove reviews, because they are not stored on the batch.
- Crop deletion is impossible while referenced (Req: deactivate only) → `order.cropName` snapshots stay valid.
- User deletion is not supported (**D15** resolved — no delete API/UI/cascade), so review attribution remains attached to the preserved order/user records; no deletion-cascade behavior is introduced.
- Reviews are immutable after submission: no buyer edit/delete and no admin moderation/removal (Req, confirmed — **D18**, resolved).

### 3.7 PDF Invoice (derived from existing data)

> **Feature (Req, confirmed):** buyers download a **PDF invoice for paid orders**; the invoice is built from the **existing order and payment data**, must **avoid duplicating order/payment information**, and must stay **consistent with the original paid order**. No invoice collection or invoice fields exist — the design below is **Proposed**.

**Design decision (Proposed, confirmed as Option A — D19):** the invoice is a **derived view rendered at download time** from two existing documents — the `orders` document and its `VALID` `payments` record. Nothing is persisted: no `invoices` collection, no snapshot fields on `orders`/`payments`, **no sequential invoice numbers, and no archived PDF files**. Invoice numbers use the derived format **`INV-<tranId>`** and PDFs are generated on demand for paid orders. This is the only design that satisfies the confirmed "no duplicate storage" constraint while keeping the count at five collections (Req).

**Eligibility (Req + Proposed guards):**

| # | Rule | Source |
| --- | --- | --- |
| 1 | The order must be **paid** — `paymentStatus === 'paid'` (a `refund_pending` or `unpaid` order has no invoice) | Req ("for paid orders") + Proposed guard |
| 2 | Only the owning buyer may download — filter by `buyerEmail` from the JWT | Req (token-scoping rule applied) |
| 3 | A `VALID` `payments` record must exist for the order and pass the consistency checks below | Req (payment flow) + Proposed guard |

**Data sources — no new fields, no duplication (Req):**

| Invoice element | Source fields | Collection |
| --- | --- | --- |
| Invoice number | `INV-` + `tranId` (derived at render time, never stored; no sequential numbering — **D19**) | `orders` |
| Order/invoice date | `createdAt` (order) and `createdAt` of the `VALID` payment | `orders`, `payments` |
| Buyer block | `buyerName`, `buyerEmail`, `buyerPhone`, `deliveryAddress`, `deliveryDistrict` | `orders` |
| Farm/seller block | `operatorName`, `operatorEmail`, `farmName` | `orders` (snapshots) |
| Item line | `cropName`, `batchTitle`, `harvestDate`, `quantityKg`, `pricePerKg`, `deliveryCharge` | `orders` (snapshots) |
| Line total | `totalAmount` (`quantityKg × pricePerKg + deliveryCharge`, server-calculated) | `orders` |
| Payment block | `amount`, `currency`, `status`, `gateway`, `paymentMethod`, `valId`, `createdAt` | `payments` (VALID record) |
| Tax/VAT lines | **None** — requirements define no tax fields; none are invented | — |

**Consistency rules (Proposed guards on Req data):**

1. **Single source at render time.** The PDF is generated from the same `orders`/`payments` documents on every request — there is no stored copy that could drift (satisfies "consistent with the original paid order").
2. **Cross-check before rendering:** the `VALID` payment's `orderId` matches the order, `payments.tranId === orders.tranId`, and `payments.amount` **equal to** `orders.totalAmount` — compared as **integer poisha** (monetary policy, Section 3 intro; **D5 resolved**). On mismatch → refuse to render and log (Proposed guard reusing the Req "check amount and tran_id" rule).
3. **Immutability dependency:** relies on the snapshot fields (`pricePerKg`, `deliveryCharge`, `totalAmount`, buyer/farm blocks) being immutable after order creation (Proposed, Section 3.4) — later crop/batch edits cannot alter a historical invoice.
4. **Determinism (D16 resolved — Proposed integrity safeguard, not an explicit Original Requirements rule):** the partial unique index `{ orderId: 1 }` with `partialFilterExpression: { status: 'VALID' }` (Sections 7.5, 10.6) enforces **at most one `VALID` payment per order**, so "the VALID payment" is unambiguous. A duplicate-VALID insert conflict (`E11000`) is handled as an idempotent/already-confirmed outcome (no duplicate confirmation, no double-decrement, no unhandled server error); the prior "newest VALID by `createdAt`" fallback is removed. Multiple FAILED/CANCELLED attempts remain allowed (Req), and a refunded payment stays `VALID` with refunds embedded in its existing record (D4).
5. **Gateway dependency:** the payment-method line renders `paymentMethod` (the generalised label — SSLCommerz `cardType` values and Stripe method labels alike, **D2 resolved**) and the gateway line renders `gateway`. **D20 resolved (Option B, currency capability only):** BDT is a supported Stripe presentment currency for eligible Stripe users (checked 2026-12-25); BDT settlement/payout support remains unconfirmed (must not be assumed). **D21 resolved (Option B, merchant-country eligibility only):** Bangladesh is not currently listed as a supported Stripe merchant-account country (https://stripe.com/global, checked 2026-12-25); Stripe is offered only for a supported, verified merchant account country under Stripe's local requirements, separately from BDT settlement/payout (unconfirmed) — no invoice-specific payment fields are added.
6. **Refund interaction:** a later `refund_pending` state (which persists through partial refunds) or the fully-**`refunded`** state (D4 refined, Section 10.7) does not rewrite an already-downloaded PDF (nothing is stored to rewrite); subsequent downloads are blocked by the paid-only eligibility rule (Proposed).

**Relationships:** view over `orders` (1) + its `VALID` `payments` (0..1…1) — both relationships already exist in Section 5.1; the invoice adds none.

**Deletion behaviour:** nothing to delete — the invoice is not a document. No PDF archives exist to purge (Req, confirmed — **D19**). Its data disappears only when its source order/payment data does, which no requirement rule permits for paid orders (Proposed reading); user deletion is not supported (**D15** resolved), so no user-deletion cascade affects invoice source data.

---

## 4. BetterAuth-Managed Collections (not application-owned)

These four collections exist because BetterAuth's MongoDB adapter creates them automatically. They are **excluded from the count of 5** (Req). The application must not define its own schema, model, or migrations for them.

> Field lists below describe BetterAuth's standard adapter output. They are **not** requirements of this project and must be verified against the installed BetterAuth version before use (Proposed reference only).

### 4.1 `user`

- **Core fields (BetterAuth-owned):** `id`, `name`, `email`, `emailVerified`, `image`, `createdAt`, `updatedAt`. BetterAuth's timestamp behavior on this physical collection (`createdAt`/`updatedAt`) is **governed by BetterAuth alone** — the application never adds, alters, or maintains these timestamps (D8A resolved; Section 6 item 7).
- **Application `additionalFields` (Req):** `role` (default `user`), `phone`, `district`, `address`, `farmName`, `isVerified` (default `false`).
- **Phone/district handling (Proposed — D7A/D7B resolved):** BetterAuth stores these `additionalFields` values **as-is** — it performs **no** format validation or normalization of `phone` and no district membership check; the application owns both, on every write path (credential registration, Google-login profile completion when a phone is supplied, profile updates — Section 8.9). Google-login users without a phone keep **no invented value** and phone authentication is **not** introduced (D7B); the 64-district list is a server constant, not a collection (D7A).
- **Relationship to `users`:** the requirements direct us to *treat `user` as the users collection* and add the extra fields with `additionalFields` (Req). **D1 is resolved (Option A):** the application's logical `users` domain maps onto this exact physical collection — the Mongoose `User` model declares `collection: 'user'`, so there is no separate `users` collection and no duplicated account record.
- **Application writes (D12 resolved — Option A with A-i):** BetterAuth's server API is the **exclusive** application write path for account updates. **Profile updates** use BetterAuth's server-side **`auth.api.updateUser`** for the editable fields `name`, `image`, `phone`, `district`, `address`, `farmName` (email and role remain read-only — Section 8.1). **Admin verify/unverify** uses the **BetterAuth Admin Plugin** — enabled as a **Proposed configuration addition** — and its supported server-side verification APIs for `isVerified`. The application **never** directly updates the mapped `user` collection through Mongoose for these flows: BetterAuth remains the **sole write owner**. All application-side validation and normalization runs **before** the API call (non-empty trimmed name, D7A district membership, D7B phone validation + E.164 normalization, existing role-specific profile rules — Sections 8.1, 8.9); BetterAuth owns `createdAt`/`updatedAt` and the application never sets either (D8A). **Implementation verification requirement:** the installed BetterAuth version's support for updating custom `additionalFields` through `updateUser`, and the Admin Plugin's verification APIs, must be verified during implementation — **no direct Mongoose fallback is silently introduced**. BetterAuth API errors map to application client errors under the existing **D9D convention-gap rule** (no new global error format). Scope: account **update paths only** — user deletion remains **D15**.

### 4.2 `session`

- BetterAuth-owned login sessions (session token, expiry, owning user, client metadata — per BetterAuth version).
- The application does not read or write it directly — **never** through Mongoose (Section 4.5). **Coexistence with the application JWT (D13 resolved — Option A):** BetterAuth remains responsible for email/password and Google authentication; **only after** BetterAuth confirms a successful login **server-side** does the application issue its own **JWT** — never trusting client-asserted identity or email — signed with **`JWT_SECRET`** from environment configuration, payload = the authenticated user's **email** (no authoritative `role`/`isVerified` claims), **proposed expiry 15 minutes**. The client sends it exactly as the requirements prescribe: **`Authorization: Bearer <token>`** — **no cookie-based JWT transport** and no replacement of the Bearer contract (client-side storage is a **Proposed** implementation detail; localStorage carries **XSS exposure** and is never claimed safe). Both credentials coexist: the **BetterAuth session** is used by BetterAuth-managed authentication and server API operations; the **application JWT** authenticates Express application API routes, where `verifyToken` verifies signature and expiry and sets the authenticated email on `req.user`, and `verifyUser`/`verifyOperator`/`verifyAdmin` perform a **fresh database lookup by that email on every protected request** to check current `role`/`isVerified` — missing/invalid token → **401**, insufficient role/verification → **403** (all Req). **Logout/revocation (Proposed):** logout terminates the BetterAuth session and clears the client's stored JWT; **no revocation collection or persistent storage exists**, so an already-issued JWT may remain valid **until its expiry** after logout if a copy was retained — the short proposed expiry **bounds** but does not eliminate this exposure, and immediate server-side revocation is deliberately not provided. **User deletion is not supported (D15 resolved)**, so no delete-driven session/JWT invalidation path is introduced. **D12 integration (D12 unchanged):** protected Express profile/verification routes authenticate callers with the application JWT, and before invoking BetterAuth's server APIs the server must establish the appropriate valid **BetterAuth session context** — client-supplied email/identity is never used to select the account being updated; the installed BetterAuth version's supported server-side session/context-forwarding mechanism is an **implementation verification requirement** — no invented APIs, no direct Mongoose fallback writes (Section 4.1).

### 4.3 `account`

- BetterAuth-owned provider accounts: the **credential** entry (password hash — never an application field) and the **Google** OAuth linkage (Req: email/password login plus Google login).
- Strictly no application reads or writes.

### 4.4 `verification`

- BetterAuth-owned one-time tokens (email verification, password reset).
- Strictly no application reads or writes.

### 4.5 Boundary rules

1. No application Mongoose model for `session`, `account`, `verification` (Proposed enforcement of the no-duplication rule).
2. No application field may store password material (Proposed enforcement; credentials are BetterAuth's, Req).
3. The four collections above are never counted when the requirements say "exactly 5 collections" (Req).
4. Adding application fields to `user` happens **only** through BetterAuth's `additionalFields` configuration (Req).

---

## 5. Relationships Between Collections

### 5.1 Relationship map (Req)

```mermaid
erDiagram
    users ||--o{ batches : "operator creates (operatorEmail)"
    crops ||--o{ batches : "cropId"
    batches ||--o{ orders : "batchId"
    users ||--o{ orders : "buyer places (buyerEmail)"
    orders ||--o{ payments : "orderId + tranId"
```

| Relationship | Cardinality | Join keys | Source |
| --- | --- | --- | --- |
| crops → batches | One crop has many batches | `batches.cropId` | Req |
| operator → batches | One operator has many batches | `batches.operatorEmail` | Req |
| batches → orders | One batch has many orders | `orders.batchId` | Req |
| buyer → orders | One buyer has many orders | `orders.buyerEmail` | Req |
| orders → payments | One order has **one or more** transaction records (a failed try, then a valid one), from either gateway — one canonical schema | `payments.orderId` **and** `tranId`; records distinguished by `gateway` (D2) | Req |
| orders → review | One order has **zero or one** embedded review (confirmed optional feature) | Embedded `orders.review` — not a cross-collection join | Req (feature) / Proposed (embedding, Section 3.6) |
| invoice → orders + payments | One invoice is a **derived view** of one paid order and its VALID payment — no stored link (confirmed optional feature) | Rendered at download time; nothing persisted | Req (feature) / Proposed (design, Section 3.7) |

### 5.2 Reference style

- **Primary link:** `ObjectId` references (`cropId`, `batchId`, `orderId`) — Proposal for existence checks in services (Req implies the references; the enforcement technique is Proposed).
- **Secondary link:** natural-key links by email (`operatorEmail`, `buyerEmail`) — required by the requirements for scoping and by the JWT rule *"always filter by the email from the token"* (Req). Note these are **not** foreign keys: an email is only valid if that account still exists (**D15** resolved — user deletion is not supported; admin user management is verify/filter only, so account rows are not removed by an admin delete flow).
- **Snapshot copies:** `cropName`, `category`, `batchTitle`, `image`, `harvestDate`, `pricePerKg`, `deliveryCharge`, `farmName`, `operatorEmail`, `buyerName`, `buyerEmail`, `cropName` on payments — written once at creation, never updated (Proposed immutability), so historical documents render correctly even after the source record changes.

### 5.3 Delete / cascade rules (Req)

| Rule | Behaviour |
| --- | --- |
| Crop referenced by any batch | Cannot be deleted — only set `isActive: false` |
| Batch with confirmed orders | Cannot be deleted |
| Batch with no confirmed orders | May be deleted (with confirmation modal) |
| Batch status | `delivered` and `cancelled` are final; no further transitions |
| Orders when a batch is cancelled | Confirmed orders → `cancelled`, `paymentStatus → refund_pending` |
| Cascading deletes | **None (D11 resolved — Option A).** A batch may be deleted when it has **no confirmed orders**, even if failed or cancelled orders still reference it (Req rule unchanged); **orders are never cascade-deleted** and their `orders.batchId` reference is preserved as-is after the batch document is gone. Snapshot fields (`batchTitle`, `cropName`, `image`, `harvestDate`) keep order history and order details displayable without the live batch; order-based analytics use order-owned fields and snapshots, batch-specific metrics tolerate missing batch references, and a deleted batch is never presented as an existing live batch (Section 7.6) |

---

## 6. Mongoose Schema Design Considerations

All **Proposed** unless marked Req.

1. **Model-per-module (Req).** Each of the five models lives inside its feature module (`modules/crop`, `modules/batch`, `modules/order`, `modules/payment`, plus the users model). Route → controller → service → model. **Placement of the users model (D1 resolved):** the prescribed Module 57 list contains no users module, so the model belongs in a `modules/user` module following the identical route → controller → service → model structure (Proposed). Its Mongoose model maps to the shared physical collection (item 3); auth flows (register, login, Google) stay BetterAuth's, and `modules/user` only houses the mapped model plus the application's profile/admin read paths.
2. **Model registration guard.** Use the `mongoose.models.X ?? mongoose.model(...)` pattern to avoid `OverwriteModelError` under `tsx watch` hot reload.
3. **Collection mapping (D1 resolved).** Mongoose pluralizes model names: `Crop → crops`, `Batch → batches`, `Order → orders`, `Payment → payments` all match the required names naturally. `User` would pluralize to `users`, which does **not** match BetterAuth's physical `user` — so the `User` model must declare an explicit `collection: 'user'` option (Proposed mechanism, confirmed by **D1 Option A**). The model's TypeScript interface still uses the logical `users` naming; only the physical `collection` option points at `user`. This is what lets domain #1 count toward the five without creating or duplicating a second collection.
4. **Enums in schema, business rules in service.** Status enums (`batch.status`, `order.status`, `order.paymentStatus`, `payments.status`, `payments.gateway`, `crops.category`, `users.role`) belong in schema `enum` validation. Cross-document rules (verified operator, active crop, quantity vs `availableKg`) cannot be expressed in Mongoose and must live in services (Req: server-side checks). `totalKg` immutability after creation (approved Option A) is enforced by the service with a clear 400 error and reinforced by `immutable: true` in the schema. Duplicate crop names are guarded by the unique `crops.name` index — the `E11000` duplicate-key failure maps to a clear client error on create **and** rename; a service pre-check may only improve the message and never replaces the index (**D9D**, Section 3.2).
5. **Number guards.** `min: 0` on `availableKg`, `min: 1` on `quantityKg`, positivity on `totalKg`, `pricePerKg`, `minOrderKg`, `deliveryCharge` (Req positivity + Proposed schema backing). Money fields additionally follow the **2-decimal precision policy** (monetary policy, Section 3 intro; **D5 resolved**) — `min` never enforces scale, so half-up rounding to 2 dp happens in the service layer at write time (Proposed). **Caveat:** Mongoose does not run validators on `findOneAndUpdate` unless `runValidators: true`; the atomic conditional filter in Section 9 is the real guard — schema `min` is defence-in-depth only, and must never be relied upon to stop overselling.
6. **Immutability.** Snapshot/copied fields (`cropName`, `pricePerKg`, `tranId`, `buyerEmail`, …) and `batches.totalKg` (approved Option A inventory policy) marked `immutable: true` so later edits of crops/batches cannot rewrite history or inventory totals.
7. **Timestamps (resolved — D8A, Option A: manual `createdAt` only).** The requirements specify `createdAt` on every collection and never mention `updatedAt`. The **application-owned** manual `createdAt` policy — `Date` with `default: Date.now` and **`immutable: true`** — applies only to the **four application-managed collections**: `crops`, `batches`, `orders`, `payments`. On the `users` domain the ownership differs: the logical `users` domain maps onto BetterAuth's physical `user` collection (**D1**), whose `createdAt` **and** `updatedAt` are **entirely BetterAuth-owned** — governed by BetterAuth's existing timestamp behavior (Sections 3.1, 4.1) and never introduced, altered, or maintained by the application. Mongoose **`timestamps: true` is never enabled** on any application schema, and no application-managed `updatedAt` field exists in any domain schema. **Upsert consideration (Proposed — not runtime-tested), scoped to the four application-managed collections:** wherever an insert-style `findOneAndUpdate` is used against `crops`, `batches`, `orders`, or `payments`, `createdAt` must be set at insertion, either through verified Mongoose default behavior (`setDefaultsOnInsert`) or an explicit `$setOnInsert: { createdAt: … }` — this has **not** been tested and must be verified against the installed Mongoose version at implementation time. Existing atomic update payloads (Sections 9, 10.7) are **not** changed merely to introduce timestamps, and all existing timestamp semantics in indexes, sorting, pagination, dashboards, invoices, payment records, and business rules (Sections 3.7, 7, 10) are preserved unchanged. **Scope boundary:** the nested fields `review.createdAt` (Section 3.6) and `refunds[].createdAt` (Section 10.6) are **not** governed by D8A — their definitions and write semantics remain exactly as specified.
8. **Strict mode.** Keep `strict: true` (default) so unknown client-supplied keys are silently dropped rather than persisted (Proposed hardening of the "never trust the client" rule).
9. **Population vs copies.** Prefer snapshot copies over `.populate()` in read paths; targeted `$lookup` only where a live value is genuinely required (e.g. checking a crop is still active). This is the direct consequence of the requirements' copy-fields design (Req fields + Proposed read strategy).
10. **Lean reads.** Use `.lean()` for list/aggregation endpoints (Proposed performance habit; irrelevant to correctness).
11. **Validation asymmetry.** Schema validation runs on `save()`; service-level checks must additionally guard every `update` path (Proposed) — especially payment callbacks (the only writers of `order.status`, `order.paymentStatus`, and the canonical `payments.*` fields) and the admin refund flow, the only writer of the embedded `payments.refunds[]` entries and the derived refund summary fields (Section 10.7, D4).
12. **TypeScript.** One exported interface per schema, matching field tables above (Proposed; consistent with the TypeScript stack requirement).
13. **Embedded review sub-schema (Proposed, Section 3.6).** Model `orders.review` as an optional nested sub-schema (`rating` min 1/max 5 integer, `comment` with length validation, `createdAt`), `default: null`. Its write path is the single conditional `findOneAndUpdate` — like `availableKg` in Section 9, the **filter is the real guard**; schema validation is defence-in-depth. Mark the subdocument `immutable: true` once set — review immutability is confirmed (**D18**), so no edit path exists.
14. **No invoice schema (Proposed, Section 3.7).** The PDF invoice is a render-time view; no Mongoose model, collection, or migration exists for it. Any invoice-specific code belongs in the order/payment services, not a new module model.

---

## 7. Indexing Strategy

Principles (Proposed): index what is filtered, sorted, or grouped; keep write cost low by not over-indexing; the seed scale (8+ crops, 10+ batches) is small, but indexes are still specified because search/filter/sort/pagination and aggregations are **graded requirements** (Req: server-side MongoDB queries, 9-per-page pagination, aggregation dashboards).

### 7.1 `users` / mapped account collection

| Index | Purpose | Source |
| --- | --- | --- |
| `email` **unique** | Registration uniqueness ("email already exists") | Req (uniqueness), created by BetterAuth |
| `{ role: 1 }` | Admin user list filter by role | Proposed |
| `{ role: 1, isVerified: 1 }` | Admin stat: operators awaiting verification | Proposed |

### 7.2 `crops`

| Index | Purpose | Source |
| --- | --- | --- |
| `name` **unique**, case-insensitive (collation `{ locale: 'en', strength: 2 }`) | Required uniqueness — **all** documents regardless of `isActive`; `E11000` mapped to a clear client error on create **and** rename (index stays authoritative) | Req (index) + Proposed (collation & error mapping, **D9A/D9C/D9D**) |
| `{ isActive: 1 }` | "Active crop only" check at batch creation; admin status filter | Proposed |

### 7.3 `batches`

| Index | Purpose | Source |
| --- | --- | --- |
| `{ status: 1, createdAt: -1 }` | Home: 6 latest open batches with `availableKg > 0`; default list ordering | Proposed (Req query, Proposed index) |
| `{ status: 1, category: 1, district: 1 }` | `/batches` filters | Proposed |
| `{ status: 1, pricePerKg: 1 }` | Sort price ascending **and** descending | Proposed |
| `{ status: 1, harvestDate: 1 }` | Sort by soonest harvest | Proposed |
| `{ operatorEmail: 1, status: 1 }` | Operator dashboard: total/open batches, "my batches" | Proposed |
| `{ cropId: 1 }` | Crop → batches lookups; "crop used by a batch" delete guard | Proposed |
> **Search (resolved — D10):** `?search=` runs **server-side in MongoDB** (Req — never client-side filtering) as an **unanchored, case-insensitive `$or` regex** over `title` and `cropName` — **substring** matching (`mango` matches "Himsagar Mango"), terms trimmed and whitespace-split with **every term required to match at least one of the two fields** (per-term `$or` groups combined with AND), missing/empty/whitespace-only input **omitting the search condition entirely**, and **all user terms `escapeRegExp`-escaped** so special characters match literally and cannot alter regex behavior (D10 resolved). **No search index exists:** the provisional text index was removed and no replacement is introduced — unanchored case-insensitive regex substring searches may require **collection scans**, which is acceptable at the currently defined seed scale (8+ crops, 10+ batches); **revisit the indexing/search strategy if batch volume grows**. Category/district filters, price/soonest-harvest sorts, and 9-per-page pagination are unchanged.
> Pagination uses `skip/limit` with `limit = 9` (Req pattern). At seed scale `skip` is acceptable; if data grows, `{ status: 1, createdAt: -1, _id: -1 }` supports cursor pagination (Proposed future option).

### 7.4 `orders`

| Index | Purpose | Source |
| --- | --- | --- |
| `tranId` **unique** | Unique transaction ID per order (Req) — also the payments join key; a duplicate-key (E11000) failure at order creation is handled by **regenerating with a fresh CSPRNG segment and retrying the insert, with bounded retries** (Proposed — **D6 resolved**) | Req (index); Proposed (collision retry) |
| `{ buyerEmail: 1, createdAt: -1 }` | "My orders" list, user history | Proposed |
| `{ buyerEmail: 1, status: 1 }` | User stats (active orders = confirmed + dispatched) and status filter | Proposed |
| `{ batchId: 1 }` | Batch's order list; status cascade when a batch is dispatched/delivered/cancelled | Proposed |
| `{ operatorEmail: 1, 'review.rating': 1 }` | Farm/operator average rating on batch cards (confirmed optional feature — Section 3.6.1) | Proposed |

> **Review submission needs no index** (Proposed): the eligibility filter runs on `_id` plus equality predicates (`buyerEmail`, `status`, `review: null`), and duplicate prevention is a document-level guard, not a unique index. The invoice needs no index either — it reads by `orderId`/`tranId`, already covered above (Section 3.7).

### 7.5 `payments`

| Index | Purpose | Source |
| --- | --- | --- |
| `{ orderId: 1 }` | All transaction attempts for one order | Proposed |
| `{ status: 1, createdAt: -1 }` | Admin transactions filter + total valid revenue | Proposed |
| `{ operatorEmail: 1, status: 1 }` | Operator revenue (valid payments) | Proposed |
| `{ buyerEmail: 1, createdAt: -1 }` | User payment history | Proposed |
| `{ gateway: 1, createdAt: -1 }` | Per-gateway transaction lists and reporting (SSLCommerz vs Stripe) | Proposed — **D2** |
| Partial unique `{ orderId: 1 }` with `partialFilterExpression: { status: 'VALID' }` | At most one `VALID` payment per order (**D16 resolved** — Proposed integrity safeguard, not an explicit Original Requirements rule); multiple FAILED/CANCELLED attempts remain allowed (Req). A duplicate-VALID `E11000` is handled as an idempotent/already-confirmed outcome (no double-confirmation, no double-decrement, no unhandled server error). D3 `stripeEventId` idempotency and D6 non-unique `payments.tranId` unchanged; refunded payment stays `VALID` with embedded refunds (D4) | Proposed — **D16** (resolved) |
| Partial unique `{ stripeEventId: 1 }` where `stripeEventId: { $type: 'string' }` | Stripe webhook idempotency for payment-outcome events — a replayed event id cannot create a second record. **Partial, not sparse:** only string ids are indexed, so records without the field are skipped and explicit `null`s cannot collide (D3 resolved) | Proposed |
| Partial unique multikey `{ 'refunds.stripeEventIds': 1 }` with `partialFilterExpression: { 'refunds.stripeEventIds': { $type: 'string' } }` (dot notation for the nested array) | Cross-document backstop: no **two payment documents** may record the same refund event id. **Partial:** only documents containing at least one string in `refunds.stripeEventIds` are indexed; empty `refunds` arrays and empty `stripeEventIds` arrays are excluded, so they cannot generate conflicting unique-index sentinel keys (`null`/`undefined`). **Known limitation:** a unique multikey index does **not** reject duplicate values *inside the same document's multikey entries* (index keys are deduplicated per document) — same-Payment "record once" claiming must be enforced transactionally by the future refund webhook/application logic through the atomic conditional event-ID claim inside the webhook transaction (Section 10.9), never by this index | Proposed — **D4** |
| `{ refundStatus: 1 }` | Admin refund queue + reconciliation job (payment-level derived summary — records with a refund `pending`/`processing`/`failed`) | Proposed — **D4** |
| `{ 'refunds.status': 1 }` (multikey) | Per-attempt refund views: find payments with entries in a given state (queue, reconciliation, history) | Proposed — **D4 refined** |

### 7.6 Aggregation support (Req: `$match`, `$group`, `$sum`)

Dashboard pipelines `$match` on `operatorEmail`/`buyerEmail`/`role`/`status`/`createdAt` — the compound indexes above are chosen to cover those match stages. Money totals produced by `$sum` are computed on **integer poisha** (or rounded to 2 dp after summation) and presented in major units — monetary policy, Section 3 intro (**D5 resolved**). No materialized/summary collections are permitted: statistics are always computed live (Req), which also means no sixth collection for analytics (Req).

**Deleted-batch handling (D11 resolved — Option A):** a batch may be deleted while failed/cancelled orders still reference it (Section 5.3), so pipelines must not assume `batchId` always resolves. **Order-based metrics** (revenue, order counts, buyer/operator history) rely on order-owned fields and snapshots and **never require the live batch document**. **Batch-specific metrics** must tolerate an unresolvable `batchId`: a deleted batch is **never presented as an existing live batch**. At the same time, **no order is blanket-excluded from all analytics** merely because its batch reference no longer resolves — each metric follows its own meaning and uses available order-owned data where appropriate (Proposed mechanism for the Req aggregation dashboards).

---

## 8. Data Integrity and Referential Rules

MongoDB enforces **no** foreign keys, so every rule below is implemented in service code (Proposed mechanism for Req rules). All original business rules are preserved verbatim in intent.

### 8.1 Account rules (Req)

1. Register as `user` or `operator`; operators are saved with `isVerified: false`.
2. On the server, save any role other than `user` or `operator` as `user`; `admin` cannot be chosen at registration; Google login users get role `user`.
3. Only the Admin sets `isVerified: true`. Unverified operators may log in but cannot create batches (Add Batch blocked).
4. Password: at least 6 characters, one uppercase and one lowercase letter (enforced by BetterAuth, Req).
5. Profile: email and role are read-only; name, photo, phone, district, address (and farm name for operators) are editable.
6. **Reference-data and phone validation (Proposed — D7A/D7B resolved):** `district` is validated server-side against the canonical 64-district constant (Section 8.9) at registration, profile update, and batch creation; `phone` is validated and normalized to E.164 `+8801XXXXXXXXX` at registration and at every profile update (Section 8.9). BetterAuth does **not** validate or normalize `additionalFields.phone` itself — the application does, on every write path. Google-login users who do not yet have a phone receive **no invented value**, and phone authentication is **not** introduced (D7B).

### 8.2 Crop and batch rules (Req)

6. Only a verified operator can create a batch, and only from an **active** crop.
7. A batch is created with `status: 'open'` and `availableKg = totalKg`.
8. All numeric batch inputs (total kg, price, minimum order, delivery charge) are positive.
9. A batch can be edited only while `open`, and `totalKg` is **immutable after creation** (approved Option A inventory policy — any `PATCH /api/batches/:id` containing `totalKg`, even with the same value, is rejected with 400; `availableKg` is never editable through the batch update API).
10. A batch can be deleted only if it has **no confirmed orders**.
11. A crop used by any batch can't be deleted, only made inactive.
12. At `availableKg = 0` the batch shows **Sold Out** and can't be ordered.

### 8.3 Batch status state machine (Req)

Only the operator who **owns** the batch (`operatorEmail` matches the token email) may change its status.

| From | To | Effect on orders |
| --- | --- | --- |
| `open` | `dispatched` | Confirmed → dispatched |
| `open` | `cancelled` | Confirmed → cancelled, `paymentStatus → refund_pending` |
| `dispatched` | `delivered` | Dispatched → delivered |

`delivered` and `cancelled` are **final**. No other change is allowed.

```mermaid
stateDiagram-v2
    [*] --> open : verified operator creates
    open --> dispatched : Mark Dispatched
    open --> cancelled : Cancel Batch (harvest fails)
    dispatched --> delivered : Mark Delivered
    delivered --> [*]
    cancelled --> [*]
```

### 8.4 Order rules (Req)

13. A buyer can order only from an **open** batch whose `harvestDate` has not passed.
14. `quantityKg` must be a whole number, at least the batch's `minOrderKg`, and no more than `availableKg`.
15. `totalAmount` is always calculated on the server (`quantityKg × pricePerKg + deliveryCharge`), never taken from the client. *(Proposed: the computed result is rounded to 2 decimal places, half-up, before storage — monetary policy, Section 3 intro; **D5 resolved**.)*
16. A new order is saved as `pending` / `unpaid` with a unique `tranId` before payment starts (format **`KH-<UTC YYYYMMDDHHMMSS>-<10-char uppercase alphanumeric CSPRNG>`**, exactly 28 characters, generated once per order with a cryptographically secure RNG — **D6 resolved**; whether SSLCommerz accepts a repeated order-level `tran_id` on re-initialization remains open, **D22**).
17. `availableKg` drops **only after a validated payment**; creating an Order never reserves or deducts inventory (approved Option A inventory policy, Section 9).
18. Cancelling an open batch makes its confirmed orders `cancelled` with `paymentStatus: refund_pending`. Executing those refunds is the admin gateway flow of Section 10.7 (D4 resolved) — **multiple partial refunds per payment are allowed**, capped so cumulative `succeeded` refunds never exceed the payment `amount`; Req specifies only the state, not the execution.
19. Scope: buyers see only their own orders; operators see only their own batches and those batches' orders; always filter by the email from the token — never one from the URL or body.

> **Reference data and phones (D7A/D7B resolved — Proposed):** order creation validates `buyerPhone` under the D7B policy (national `01XXXXXXXXX` / international `+8801XXXXXXXXX` accepted, normalized to E.164 `+8801XXXXXXXXX`, server-side — Section 8.9) and `deliveryDistrict` against the canonical 64-district constant shared with registration and batch creation (D7A) — **one list, one phone policy, no extra collection**.

### 8.5 Payment rules (Req)

20. Validate with the gateway before confirming: SSLCommerz Validation API using `val_id`, checking **amount** and **tran_id**; only then mark the order `confirmed`/`paid`, save a `VALID` payment, and reduce `availableKg`.
21. On failure/cancel: order → `failed`, save a `FAILED` or `CANCELLED` payment record.
22. Never trust an amount sent by the client.
23. One order may hold several payment records (failed try, then a valid one), linked by `orderId` and `tranId`.
24. If the atomic inventory update fails after a valid payment: order → `cancelled` / `refund_pending`, **keep** the `VALID` payment record, show "sold out, refund pending" (Req — see Section 9).

> **Both gateways share these rules (D2 resolved):** rules 20–24 are written gateway-agnostically. Stripe verification runs through **webhooks (D3 resolved — Option A)** and must feed the *same* server-side confirmation path — verify server-side, check amount (**compared as integer poisha** — monetary policy, Section 3 intro; **D5 resolved**) + `tran_id`, mark the order `confirmed`/`paid`, save a `VALID` record, then run the identical atomic decrement (Section 9). The gateway changes only *how* payment is verified, never the order-confirmation or inventory-integrity rules (Section 10.8).
>
> **Redirects are never proof of payment (D3):** a frontend success/cancel redirect only returns the browser — it never confirms, and the client-side URL is never trusted. Confirmation happens exclusively server-side: the SSLCommerz Validation API (Req) or the signature-verified Stripe webhook (Section 10.9).

### 8.6 Integrity techniques (Proposed)

| Technique | Purpose |
| --- | --- |
| Snapshot immutability | Historical documents stay accurate after crop/batch/user edits |
| Server-only writers for status fields | Only payment callbacks and operator status endpoints mutate `status`/`paymentStatus`/`availableKg` |
| Idempotent payment confirmation | A repeated callback/validation must not double-confirm or double-decrement (webhooks + **transactional event claim** — `stripeEventId` / `refunds[].stripeEventIds` dedup for Stripe — **D3 resolved**, **D4**) |
| Derived, not stored, flags | `soldOut` computed from `availableKg`; no redundant flag to drift |
| Enum + service dual validation | Schema rejects invalid literals; services enforce cross-document invariants |
| Invoice render-time cross-check | `payments.amount` equal to `orders.totalAmount` — compared as **integer poisha** (monetary policy, Section 3 intro; **D5 resolved**) — plus `tranId` match before PDF generation — reuse of the Req payment-validation rule (Section 3.7) |

### 8.7 Rating and Review rules (confirmed optional feature)

25. A buyer may review **only their own order** — the submitter's email comes from the JWT and must equal `order.buyerEmail` (Req: token-scoping rule applied to the confirmed feature).
26. The order must have `status: 'delivered'` before a review is accepted (Req: "only after an order is delivered").
27. **One review per order** — a duplicate submission for an already-reviewed order is rejected by the atomic `review: null` filter (Req: confirmed; mechanism Proposed, Section 3.6).
28. `rating` is an integer 1–5; `comment` is a non-empty written review (Req; length bounds Proposed).
29. Only `role: 'user'` accounts submit reviews; operators and admins have no orders and therefore no review path (Req).
30. The farm/operator average shown on batch cards is computed live from stored reviews — never stored as a counter that could drift (Req outcome; Proposed technique, Section 3.6.1).
31. Reviews are immutable after submission — the buyer cannot edit or delete a review, and no admin moderation or removal functionality exists (Req, confirmed — **D18**, resolved).

### 8.8 PDF Invoice rules (confirmed optional feature)

32. Invoices exist **only for paid orders** (`paymentStatus: 'paid'`) (Req).
33. Only the owning buyer may generate an invoice — JWT email must equal `order.buyerEmail` (Req: token-scoping rule applied).
34. Invoice data comes **exclusively from existing `orders` + `payments` documents** — no duplicate order/payment fields, no invoice collection, no stored sequential invoice numbers, no archived PDF files; numbers are the derived `INV-<tranId>` and PDFs are generated on demand (Req: confirmed constraint + **D19**; design Section 3.7).
35. Before rendering, cross-check the VALID payment against the order: matching `orderId`, `tranId`, and `amount` equal to `totalAmount` **compared as integer poisha** (monetary policy; **D5 resolved**); refuse on mismatch (Proposed guard built on the Req "check amount and tran_id" rule).
36. Snapshot immutability of order fields is a hard dependency — an invoice must never change after the underlying paid order was written (Proposed consequence of the Req consistency constraint).
37. No tax, VAT, or discount fields exist in the requirements; the invoice must not invent them (Req scope boundary).

### 8.9 Reference data and phone policy (D7A & D7B resolved — Proposed)

**Districts (D7A resolved — Option A, static server constants):**

- The canonical list of all **64 districts of Bangladesh** lives in **server code** at `server/src/constants/bangladesh-districts.ts` (Proposed location) — a plain constant. **No collection, no Mongoose model, no MongoDB query**: the exactly-five-domain-collections rule is preserved (a districts collection would violate it).
- **One source for every consumer:** credential registration, Google-login profile completion, batch creation, order creation, and profile updates all validate `district` **server-side against this same constant**, and the register-form/order-form dropdowns render from it. No second copy of the list exists anywhere in the application.
- **Proposed public endpoint (clearly *not* a Req requirement):** `GET /api/v1/reference-data/districts` — public (no auth), read-only; returns the canonical list as JSON **directly from the constant, with no database query**. Req only mandates a 64-option dropdown on the register form (00 line 242); this endpoint is a **Proposed** convenience so the frontend never hardcodes its own divergent copy.
- **Canonical list — exactly these 64 names, alphabetical (the content the constant must hold; do not invent, rename, or omit any):** Bagerhat, Bandarban, Barguna, Barishal, Bhola, Bogura, Brahmanbaria, Chandpur, Chapainawabganj, Chattogram, Chuadanga, Cox's Bazar, Cumilla, Dhaka, Dinajpur, Faridpur, Feni, Gaibandha, Gazipur, Gopalganj, Habiganj, Jamalpur, Jashore, Jhalokathi, Jhenaidah, Joypurhat, Khagrachhari, Khulna, Kishoreganj, Kurigram, Kushtia, Lakshmipur, Lalmonirhat, Madaripur, Magura, Manikganj, Meherpur, Moulvibazar, Munshiganj, Mymensingh, Naogaon, Narail, Narayanganj, Narsingdi, Natore, Netrokona, Nilphamari, Noakhali, Pabna, Panchagarh, Patuakhali, Pirojpur, Rajbari, Rajshahi, Rangamati, Rangpur, Satkhira, Shariatpur, Sherpur, Sirajganj, Sunamganj, Sylhet, Tangail, Thakurgaon. *(64 = Barishal 6 + Chattogram 11 + Dhaka 13 + Khulna 10 + Mymensingh 4 + Rajshahi 8 + Rangpur 8 + Sylhet 4.)*

**Phone numbers (D7B resolved — confirmed policy):**

- **Bangladesh mobile numbers only**, stored as **strings**, always in **E.164 canonical form `+8801XXXXXXXXX`** (14 characters).
- **Two accepted input formats:** national `01XXXXXXXXX` (11 characters) and international `+8801XXXXXXXXX` (14 characters). **Both normalize to the same E.164 value:** for the national form the leading `0` is dropped and `+880` is prefixed — e.g. `01712345678` and `+8801712345678` both store as `+8801712345678` (illustrative example). The international form is already canonical and is stored unchanged: `+880` is **never** treated as an extra digit, and the national leading `0` is **never** retained after normalization.
- **Validation is server-side** (client-side checks are UX only, never the enforcement point): before normalization the value must match `^01[3-9]\d{8}$` (national) or `^\+8801[3-9]\d{8}$` (international). Wrong length, wrong country code, non-Bangladesh numbers, and invalid operator prefixes are **rejected**.
- **Identical policy on both write paths:** `users.phone` (registration, profile update) and `orders.buyerPhone` (order creation) — same formats, same normalization, same rejection rules (Sections 3.1, 3.4).
- **BetterAuth boundary:** `additionalFields.phone` passes through BetterAuth's registration/profile APIs, which do **not** normalize or validate it — the application must validate + normalize **before every write**. Identified validation points: (1) credential registration, (2) Google-login profile completion *only when the user supplies a phone*, (3) profile update, (4) order creation (Section 4.1).
- **Google-login users:** a Google user who has not yet provided a phone keeps **no phone value** — none is invented, phone authentication is **not** made mandatory, and no new profile-completion step is added; existing profile-completion behavior is preserved. The first validation point for such a user is their first phone write (profile update), and every later one.
- **Explicitly out of scope (confirmed):** no OTP, no phone authentication, no SMS verification, no additional feature of any kind.

---

## 9. Atomic Inventory Update and Overselling Prevention

**Approved inventory policy (Option A):** `totalKg` is defined when a Batch is created and is **immutable afterward**; `availableKg` starts equal to `totalKg` and can decrease **only** through a successfully validated payment using the atomic conditional update below. Creating an Order never reserves or deducts inventory. The accounting invariant is `totalKg = availableKg + paidKg`, where `paidKg` is the actual quantity deducted for successful payments. No restock, coupled quantity update, or manual stock adjustment policy is defined yet.

**Rule (Req):** `availableKg` must never go below 0, even if two buyers pay for the last kilogram at the same time. After validating the payment, use **one atomic conditional update** — never read `availableKg`, subtract in JavaScript, and save it back.

```js
const updated = await Batch.findOneAndUpdate(
  { _id: order.batchId, status: 'open', availableKg: { $gte: order.quantityKg } },
  { $inc: { availableKg: -order.quantityKg } },
  { new: true }
);
```

### 9.1 Why this is safe

| Aspect | Explanation |
| --- | --- |
| Single document | MongoDB guarantees atomicity for writes on one document, so the filter + decrement execute as one indivisible operation |
| Filter acts as a guard | The predicate requires `status: 'open'` **and** `availableKg ≥ quantityKg`; the database refuses the update if either fails — no check-then-act race |
| `$inc` | Delegates arithmetic to the database; the application never computes the new value |
| Concurrency proof | Two buyers racing for the last 5 kg: both validations may succeed, but only one decrement matches the filter; the second receives `null` |

### 9.2 Failure path (Req)

If `updated === null`:

1. Set the order to `cancelled` with `paymentStatus: refund_pending`.
2. **Keep** the `VALID` payment record (the money was genuinely captured).
3. Redirect to the success page with a **"sold out, refund pending"** message.

### 9.3 Ordering of operations (Req)

```
validate payment with gateway
        │
        ├─ VALID ─▶ save VALID payment record
        │                │
        │                ▼
        │         atomic decrement (Section 9.1)
        │                │
        │        ┌───────┴────────┐
        │     updated ≠ null   updated === null
        │        │                │
        │   order confirmed    order cancelled
        │   paymentStatus paid  paymentStatus refund_pending
        │   → /payment/success  → /payment/success ("sold out, refund pending")
        │
        └─ FAILED/CANCELLED ─▶ save FAILED/CANCELLED record
                               order failed → /payment/fail or /payment/cancel
```

### 9.4 Explicit prohibitions (Req)

- **Never** read `availableKg`, subtract in JavaScript, and save it back.
- **Never** decrement before the payment is validated.
- **Never** accept an amount or quantity from the client as authoritative.

**Proposed note:** the requirements deliberately prescribe a single-document conditional update for the inventory guard instead of relying on multi-document transactions. Implement exactly the prescribed pattern — the guard itself needs no transaction layer and behaves identically whether run standalone or inside one. The webhook orchestration in Section 10.9 additionally wraps each event's **claim and business writes** in a single MongoDB transaction (which requires a replica set or sharded cluster); within it, the decrement remains the prescribed conditional update of Section 9.

---

## 10. Payment Transaction Record Design (SSLCommerz + Stripe)

The requirements define the `payments` collection around **SSLCommerz** (sandbox mode). The project additionally supports **Stripe as the primary international gateway option** (per `docs/01-project-overview.md`), using a **Stripe Checkout Session** architecture finalized in **D23**. The SSLCommerz fields alone are **not sufficient** for Stripe. **Storage design is ready; Stripe production activation is disabled by default until legitimate merchant eligibility is established (D25, D20, D21) — no live Stripe availability is claimed.**

**D2 is resolved (Option A):** one application-owned `payments` collection holds both gateways' records, discriminated by a **required `gateway` field** (`sslcommerz` | `stripe`). The canonical status enum stays `VALID` / `FAILED` / `CANCELLED`, raw gateway statuses live in a separate `gatewayStatus` field, and the method label is generalised to `paymentMethod`. **D20 resolved (Option B, currency capability only):** BDT is a supported Stripe presentment currency for eligible Stripe users per Stripe supported-currencies docs (https://docs.stripe.com/currencies, checked 2026-12-25); **BDT settlement/payout support remains unconfirmed** and must not be assumed. **D21 resolved (Option B, merchant-country eligibility only):** Bangladesh is not currently listed as a supported Stripe merchant-account country (https://stripe.com/global, checked 2026-12-25); Stripe is offered only where the merchant's account country is supported and the merchant has opened/verified an eligible Stripe account there under Stripe's local requirements (https://support.stripe.com/questions/requirements-to-open-a-stripe-account-in-another-country), with no cross-country/Atlas/Treasury workaround assumed. Separate from the amount-unit decision (**D5**).

### 10.1 Why the SSLCommerz shape is insufficient for Stripe

| Concern | SSLCommerz (Req) | Stripe (not covered by Req fields) | Consequence |
| --- | --- | --- | --- |
| Confirmation | Server calls the Validation API with `val_id` | **Webhooks are authoritative** (D3 resolved) — signature-verified event delivery | Needs its own identifier + idempotency key (`stripeEventId`) |
| Primary identifier | `valId` (valid payments only) | `pi_…` PaymentIntent / `cs_…` Session ID | No field to store Stripe's identifier |
| Status vocabulary | `VALID`, `FAILED`, `CANCELLED` | `succeeded`, `payment_failed`, `canceled`, `requires_action`, … | Mapping required; the raw Stripe status is kept in `gatewayStatus`, never in `status` (**D2**) |
| Method label | `cardType` (e.g. `bKash`, `VISA`) | `payment_method_types` / card brand | Generalised as `paymentMethod` on the canonical record (**D2**) |
| Amount units | Major units, BDT (2 dp — **D5 resolved**) | Minor units (integer poisha) for API calls | One canonical unit: stored values are major-unit BDT; every exact comparison runs on **integer poisha** (monetary policy, Section 3 intro) |
| Amount conversion | None — `total_amount` stays a major-unit decimal exactly as Req specifies | `amountMinor = round(amountMajor × 100)` outbound · `amountMajor = amountMinor / 100` inbound (exact) | Conversion lives **only** in the Stripe adapter; one shared rounding mode — **half-up** — at the boundary (monetary policy; **D5 resolved**) |
| Currency | `BDT` fixed | Set explicitly as `currency: 'BDT'` on requests. **D20 resolved (Option B, currency capability only):** BDT is a supported Stripe presentment currency for eligible Stripe users (Stripe supported-currencies docs, checked 2026-12-25); **BDT settlement/payout support remains unconfirmed** (presentment ≠ settlement) and must not be assumed. **D21 resolved (Option B, merchant-country eligibility only):** Bangladesh is not currently listed as a supported Stripe merchant-account country (https://stripe.com/global, checked 2026-12-25); Stripe offered only for a supported, verified account country under Stripe's local requirements (https://support.stripe.com/questions/requirements-to-open-a-stripe-account-in-another-country); no cross-country/Atlas/Treasury workaround assumed | Amount units resolved (**D5**); D20 currency capability resolved (presentment verified / settlement unconfirmed); D21 merchant-country eligibility resolved (Bangladesh unsupported; other countries only when supported and verified) |
| Callbacks / endpoints | `success_url`, `fail_url`, `cancel_url` (must point at the deployed **Express server**, not localhost — Req, unchanged) | **Proposed (D17):** Checkout `success_url`/`cancel_url` = deployed **Next.js frontend routes** (browser return/UX only — never proof of payment, never a confirmation/inventory trigger); **webhook endpoint** = deployed **Express server** (authoritative — D3). Stripe return/webhook URLs are constructed **server-side from trusted environment configuration**; arbitrary client-supplied URLs are never accepted | Webhook processing designed in Section 10.9; redirects are not proof of payment; no DB/schema/index change |
| Refunds | Not specified by Req (only `refund_pending` on orders) | Refunds API with its own ids/status | Embedded `refunds[]` array on `payments` for **both** gateways, supporting **multiple partial refunds** (**D4 refined**, Section 10.3/10.7); execution still depends on merchant/gateway capability (**D21** resolved: Bangladesh not a supported Stripe merchant-account country; Stripe only for supported/verified merchant account countries; D20: BDT presentment supported for eligible users, BDT settlement/payout unconfirmed — not assumed) |

### 10.2 Canonical payment record (Req — preserved exactly)

`_id`, `orderId`, `batchId`, `tranId`, `valId`, `amount`, `currency` (`BDT`), `status` (`VALID` | `FAILED` | `CANCELLED`), `paymentMethod` (generalised from Req's `cardType`), `buyerEmail`, `operatorEmail`, `cropName`, `createdAt` — as specified in Section 3.5. These fields remain the **canonical, gateway-independent core**: one order → one or more records, joined by `orderId` + `tranId` (Req).

**D2-confirmed additions to the core (Proposed, confirmed):** `gateway` (required discriminator), `gatewayStatus` (raw gateway status, audit-only), and — for Stripe records only — the identifiers in Section 10.3. Both gateways' records therefore share **one shape, one collection, one status vocabulary**.

### 10.3 Dual-gateway extension fields

| Field | Type | Required / Optional | Default | Validation rules |
| --- | --- | --- | --- | --- |
| `gateway` | String | **Required** (core field — D2) | — | Enum `sslcommerz`, `stripe` — **discriminator**; every record must declare its gateway so `valId`/`paymentMethod`/`gatewayStatus` semantics are unambiguous (now also listed in Section 3.5) |
| `gatewayStatus` | String | Optional (core field — D2) | Absent | Raw gateway status verbatim (e.g. Stripe `succeeded`) — audit/debug only; canonical `status` remains authoritative (Section 3.5) |
| `stripePaymentIntentId` | String | Optional — `gateway = 'stripe'` only | Absent | Present only when `gateway = 'stripe'`; format `pi_…` (Proposed) |
| `stripeSessionId` | String | Optional | Absent | Checkout Session id `cs_…` for the finalized Checkout Session flow (**D23**), written on the webhook-created payment record when present in the event/related Session — Session retrieval and browser return are **never** the confirmation mechanism (D3) |
| `stripeChargeId` | String | Optional — `gateway = 'stripe'` only | Absent | Charge id `ch_…`, written when the gateway returns it; supplies the refund-listing `charge` scope when no PaymentIntent id is stored (Section 10.7 item 7) (Proposed) |
| `stripeEventId` | String | **Required on the record created by each webhook-processed payment-outcome event**, partial unique index (`$type: 'string'`) | Absent | Stripe webhook event id `evt_…` for the **payment confirmation/failure event** that created this record — the scalar idempotency key: a seen event id is acknowledged and never reprocessed (D3 resolved, Section 10.9). Refund-scoped events do **not** write here (a second id would clobber the first) — their ids live append-only in `refunds[].stripeEventIds` (D4) |
| `refunds` | Array of embedded refund subdocuments | Optional until a refund is initiated (D4 refined) | `[]` (Proposed) | **Append-only refund history** — one entry per attempt; previous entries are **never overwritten** when another refund is initiated. Entry schema below. **Multiple partial refunds are supported**; the sum of `succeeded` entries must never exceed `amount` (D4 refined, Section 10.7) |
| `refundStatus` | String | Optional — **derived** from `refunds[]` | Absent = no refund entries | Payment-level **summary**, recomputed from the entries (never hand-written): absent → no entries; `processing` → any entry `pending`/`processing` (in-flight dominates); `failed` → ≥1 entry and all `failed`; `succeeded` → ≥1 `succeeded` and none in flight (partial **or** full). Separate from the canonical `status` — a refunded payment stays `VALID`; recomputed only by the admin refund flow / reconciliation (Section 10.7) |
| `refundAmount` | Number | Optional — **derived** from `refunds[]` | `0` | `totalSucceededRefundAmount` = Σ `amount` of entries with `status = 'succeeded'` — failed/in-flight attempts **never** count. The refundable remainder is `refundableAmount = amount − refundAmount`, computed server-side on read, rounded to 2 dp, never persisted, never allowed to go below `0`. All sums and exact comparisons (cap, remainder, full-refund equality) are evaluated on **integer poisha** — monetary policy, Section 3 intro (**D5 resolved**) |
| *`refunds[]` entry* | Object | One per refund attempt | — | **`refundAttemptId`** String, **required** — unique internal attempt id (server-generated, e.g. UUID); the key every update to *that* entry targets. **`gatewayRefundId`** String, optional until the gateway answers — gateway refund id (`re_…` Stripe; SSLCommerz refund id), used for **direct retrieval** of that refund during recovery and to confirm its outcome (Section 10.7). **`amount`** Number, required — this attempt's amount in **major-unit BDT, exactly 2 decimal places** (monetary policy; **D5 resolved**). **`status`** String, required — enum `pending`, `processing`, `succeeded`, `failed` (own state machine, unchanged by later attempts); `pending` = reserved but **not yet dispatched** to the gateway (the dispatch transition has not committed), `processing` = the dispatch transition has committed and the gateway call may have been sent — outcome pending or ambiguous (Section 10.7 item 7; the transition commits **before** the call, no code path may bypass it). **`createdAt`** Date, required — attempt initiation time. **`verifiedAt`** Date, required when `status = 'succeeded'` — time the **verified** gateway result arrived, never from a client redirect. **`gatewayIdempotencyKey`** String, **required for Stripe refund attempts** — the Stripe idempotency key, generated once at reservation and reused with **identical request parameters** on every controlled retry within Stripe's documented retention window; **absent / not applicable for SSLCommerz** unless its API documents an equivalent mechanism (Section 10.7 item 7). **`stripeEventIds`** Array of String, default `[]` — **append-only** list of `evt_…` ids of every Stripe refund event processed against **this** entry (`refund.created`, `refund.updated`, `refund.failed`); the entry's outcome is derived from the **Refund object's `status` in the event payload, never from the event name** (Section 10.7); ids are never cleared or replaced, so all previously processed event ids are preserved, and the array doubles as the atomic per-entry claim filter (Sections 10.6, 10.9). **`gatewayResponse`** Object, optional — sanitised gateway response/error for this attempt, **must contain no secrets**. **`initiatedBy`** ObjectId/Email, optional — the acting admin (Proposed audit note). **`absenceSearch`** Object, **required for every Stripe absence-search run** (absent when no run has occurred) — resume progress for one run, persisted on this entry (**no new collection**): **`scope`** String — the `payment_intent`/`charge` id the run is scoped to; **`lowerBound`** Date — fixed run lower bound (`createdAt` − safety allowance); **`searchUpperBound`** Date — **immutable**, fixed when the run begins: a resumed run always uses the same scope, lower bound, upper bound, and cursor, and an old cursor is **never** resumed against a newly expanded upper bound; **`startedAt`** Date — when the run began; **`cursor`** String — last Stripe pagination cursor; **`lastPageAt`** Date — last successful page fetch. A run completing at `has_more: false` over its full fixed range is marked complete, and a **subsequent** reconciliation cycle may then start a fresh run with a new `searchUpperBound`. Progress **never constitutes absence evidence by itself** — only a completed run combined with a resolved request outcome does (Section 10.7 item 7) (Proposed) |
| `rawGatewayResponse` | Object | Optional | Absent | Sanitised **payment-level** gateway payload (validation/webhook response) for dispute/debug — **must contain no secrets**; per-attempt refund payloads live in `refunds[].gatewayResponse` (D4 refined) |

**Generalisation rule (resolved by D2):** the canonical payment-method field is **`paymentMethod`** — one gateway-agnostic label on every record. For SSLCommerz records its value is written from the gateway's `cardType` response (`bKash`, `VISA` — Req values); for Stripe records it holds the Stripe method label (`card`, `visa`, …). The `cardType` name survives only as the SSLCommerz response key — **no second field is stored**, so nothing is duplicated. Application-facing reads (invoices, dashboards, operator revenue) use `paymentMethod`.

### 10.4 Status mapping (Resolved — D23)

The **canonical status enum stays `VALID` / `FAILED` / `CANCELLED`** (Req) so all dashboards, the Admin transactions page, and revenue aggregations remain gateway-agnostic. Each gateway's outcome is mapped onto it:

| Canonical (Req) | SSLCommerz | Stripe (`Checkout Session` + `payment_intent.*` events — **D23**) |
| --- | --- | --- |
| `VALID` | Validation API returns VALID (after amount + `tran_id` check) | `payment_intent.succeeded` only (after integer-poisha amount + `tran_id` + `orderId` check) |
| `FAILED` | Validation returns FAILED | `payment_intent.payment_failed` |
| `CANCELLED` | Validation returns CANCELLED / buyer cancels | `payment_intent.canceled`, or `checkout.session.expired` when no payment record exists for that order yet |

With **D23**, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, and `checkout.session.async_payment_failed` are **informational only** — acknowledged without writing canonical status or touching inventory. The underlying `payment_intent.*` events are the single authoritative source for `VALID`/`FAILED`, so a Session event and its PaymentIntent event cannot both create or promote a payment record. All payment-outcome and refund events are processed by the single handler in Section 10.9: event types outside the authoritative and refund sets are acknowledged and ignored without touching any record — **except refund-scoped events (`refund.created`, `refund.updated`, `refund.failed`, `charge.refunded`), which are explicitly excluded from this ignore rule and handled through Section 10.7** (entry-targeted, outcome read from the Refund object's `status`, promote-only; they never touch the canonical status) (D3 + D4).

Storing raw gateway statuses verbatim as the application status (a wider enum) was the rejected alternative under **D2**: it is now resolved — raw statuses are kept separately in `gatewayStatus` for audit, while the canonical enum stays three-valued because Req dashboards are written against that vocabulary.

### 10.5 Identifier rules

| Identifier | Rule | Source |
| --- | --- | --- |
| `tranId` | Generated **once per order** at creation, **before payment starts** (Req rule 16); **unique** on `orders`; copied onto **every** payment record for that order (including failed attempts) and **reused unchanged across all payment attempts and both gateways** — the cross-gateway correlation key (Req scope/uniqueness). **Format (D6 resolved):** `KH-<UTC YYYYMMDDHHMMSS>-<10-char uppercase alphanumeric CSPRNG>` — exactly **28 characters** from `A–Z`, `0–9`, `-` (`KH-` + 14-digit UTC timestamp + `-` + 10 random characters). **Generation (Proposed):** cryptographically secure RNG (`crypto.randomBytes` with rejection sampling — never `Math.random()`); the 10-character segment from a 36-symbol alphabet carries ≈ 51.7 bits, with the timestamp as an additional non-random uniqueness factor. **Collision handling (Proposed):** the unique `orders.tranId` index is authoritative — an E11000 duplicate-key failure **regenerates the random segment and retries the insert with bounded retries** (e.g. 3); never a check-then-insert race; a committed `tranId` is `immutable: true` (Section 6). **Gateway fit:** 28 characters ≤ SSLCommerz's documented **30-character `tran_id` limit**; well within Stripe metadata limits — the value travels in Stripe Checkout `payment_intent_data.metadata.tran_id` and `client_reference_id`, and in refund metadata (`tranId`, Section 10.7). **D22 resolved:** the order-level `tranId` is never regenerated; Stripe allows same-order retry via a new Checkout Session carrying the same `tranId`, while SSLCommerz does **not** re-initialize with the same `tran_id` — a failed/cancelled SSLCommerz attempt requires a **new order** (and therefore a new `tranId`) to retry (Section 10.8; API-11 in `docs/03-api-design.md`) | Req (scope, uniqueness, copy) + Proposed format (**D6 resolved**) + **D22 resolved** |
| `valId` | SSLCommerz only (`gateway = 'sslcommerz'`); written only for VALID records | Req |
| `stripePaymentIntentId` / `stripeSessionId` / `stripeChargeId` | Stripe only; written when the gateway returns them. `stripePaymentIntentId` (preferred) or `stripeChargeId` supplies the refund-listing scope for the absence check (Section 10.7 item 7) | Proposed |
| `stripeEventId` | Stripe only; **required** on the record created by each payment-outcome event (confirmation/failure) — unique, so a webhook with a seen event id is acknowledged and not reprocessed (idempotency). Refund events instead record their ids append-only in `refunds[].stripeEventIds` | Req-shaped outcome + **D3 resolved** / **D4** |
| Amount check | On confirmation, verify the captured amount equals `order.totalAmount` — Stripe's integer poisha converted to major units first, then compared as **integer poisha** (monetary policy; **D5 resolved**) (SSLCommerz: Req, unchanged major units; Stripe: Proposed equivalent) | Req / Proposed |
| `refundAttemptId` | Server-generated, unique per refund attempt inside `payments.refunds[]`; every status transition targets exactly this entry (positional/filtered update) — never the whole array. Also passed to Stripe as refund `metadata.refundAttemptId`, the fallback match key when a webhook arrives before `gatewayRefundId` is stored (Section 10.7), and the value **compared locally** against Refund objects returned by `charge`/`payment_intent`-scoped refund listings (Section 10.7 item 7) | Proposed — **D4 refined** |
| `gatewayRefundId` | Gateway-issued refund id per attempt (`re_…` Stripe; SSLCommerz refund id); written when the gateway answers, used to re-query an ambiguous refund and for idempotent retries | Proposed — **D4** |
| `gatewayIdempotencyKey` | **Stripe only — required** on every Stripe refund attempt: generated **once per attempt at reservation**, persisted in `refunds[]`, and reused **with identical request parameters** (amount, currency, payment reference, metadata) on every controlled retry within Stripe's documented retention window — never regenerated while the entry is `pending`/`processing`. **Not a lookup mechanism** — locating an existing refund uses direct retrieval on `gatewayRefundId`, or a refund listing scoped by `charge`/`payment_intent` with each object's `metadata.refundAttemptId` compared locally (Section 10.7, item 7). **Not applicable for SSLCommerz** unless its API supports an equivalent mechanism; SSLCommerz recovery is inquiry-based | Proposed — **D4 refined** |

### 10.6 Uniqueness and idempotency

| Constraint | Source |
| --- | --- |
| **No** unique index on `payments.tranId` — multiple records per order are legal (failed try, then valid) | Req |
| At most one `VALID` record per order → partial unique index `{ orderId: 1 }` with `partialFilterExpression: { status: 'VALID' }` (**D16 resolved** — Proposed integrity safeguard, not an explicit Original Requirements rule). Multiple FAILED/CANCELLED attempts remain allowed (Req); `payments.tranId` remains non-unique (D6) and D3 `stripeEventId` idempotency is unchanged. A duplicate-VALID `E11000` is treated as an idempotent/already-confirmed outcome (no double-confirmation, no double-decrement, no unhandled server error). A refunded payment stays `VALID` with embedded `refunds[]` (D4) | Proposed (**D16** resolved) |
| Partial unique `{ stripeEventId: 1 }` where `stripeEventId: { $type: 'string' }` → a replayed payment-outcome event id cannot be recorded twice (D3 resolved); partial rather than sparse so explicit `null`s cannot collide | Proposed |
| Partial unique multikey on `refunds.stripeEventIds` with `partialFilterExpression: { 'refunds.stripeEventIds': { $type: 'string' } }` → **cross-document backstop only**: only documents containing at least one string in `refunds.stripeEventIds` are indexed (empty `refunds` arrays and empty `stripeEventIds` arrays are excluded, avoiding conflicting unique-index sentinel keys), and no **two payment documents** may record the same refund event id. MongoDB does **not** prevent duplicate values inside one document's multikey entries (index keys are deduplicated per document). Same-Payment duplicate protection must be enforced transactionally by the future refund webhook/application logic through the **atomic conditional event-ID claim** — the update filter requires `refunds[].stripeEventIds: { $ne: evt }` and runs in the same MongoDB statement/transaction as the mutation (Section 10.9) | Proposed — **D4** |
| Confirmation must be idempotent: a repeated validation/webhook must not re-confirm the order or decrement inventory twice — every Stripe event is **claimed and applied inside one MongoDB transaction** (Section 10.9): a duplicate event fails the conditional claim (or trips the unique index / transaction write-conflict) and is acknowledged without processing; a failed transaction **rolls back the claim**, so Stripe's retry reprocesses from a clean state — no process-then-claim sequence outside a transaction | Proposed mechanism for a Req outcome (double-decrement would corrupt `availableKg`) |
| **Refund execution idempotency (D4, refined for partial refunds):** refunds are initiated through one **atomic conditional `findOneAndUpdate`** whose filter re-checks the remainder *at update time* — `amount − (Σ succeeded + Σ in-flight entries) ≥ requested` — and whose update `$push`es a **new** `refunds[]` entry (never mutates existing ones), so concurrent admin clicks each reserve their amount against the same document and **cannot jointly over-refund**; each attempt carries a unique `refundAttemptId`; **Stripe** attempts additionally carry a `gatewayIdempotencyKey` generated once at reservation and **persisted for reuse with identical request parameters on every controlled retry** within Stripe's retention window (Section 10.7 item 7), so a replay resolves to the original outcome instead of creating a second refund. `refundableAmount` itself is `amount − Σ succeeded` (failed attempts release their reservation and never reduce it; an ambiguous attempt keeps its reservation until settled) | Proposed (D4 refined) |

### 10.7 Refund execution and recording (D4 resolved — Option A; refined for multiple partial refunds)

**Req baseline (preserved):** cancelling a batch sets its confirmed orders to `cancelled` with `paymentStatus: refund_pending`. The requirements never say who executes refunds, through which gateway API, or how refunds are recorded on `payments` — the design below is **Proposed, confirmed as Option A (gateway APIs)**.

**Confirmed business rule (D4 refinement):** **multiple partial refunds are supported for one payment.** A single payment may carry any number of refund attempts, and **the cumulative `succeeded` refund amount may never exceed the original payment `amount`** — `refundableAmount = payment.amount − totalSucceededRefundAmount`, enforced atomically at every initiation (items 4–5 below). Amounts are **major-unit BDT, 2 dp**; the cap and the remainder are evaluated on **integer poisha**, so floating-point error can neither over-refund nor block a valid remainder (monetary policy, Section 3 intro; **D5 resolved**).

**1. Execution through gateway APIs (instruction 1).**

| Gateway | Execution path | Identifier |
| --- | --- | --- |
| SSLCommerz | The gateway's refund / refund-inquiry API against the original validated transaction (subject to the merchant's refund settings) | SSLCommerz refund id stored as `refunds[].gatewayRefundId` |
| Stripe | The Stripe Refunds API against the PaymentIntent/charge | `re_…` stored as `refunds[].gatewayRefundId` |

Refunds are executed **server-side only** — never from a browser redirect or client-supplied data.

**Execution boundary and safe sequence (Proposed — external API vs MongoDB transactions).** The gateway API call runs **outside any MongoDB transaction**: an external HTTP call must never be held inside a MongoDB session (it would keep the transaction open across a network round-trip, and its side effects cannot be rolled back anyway). Transactions cover **local MongoDB writes only** — the refund reservation, the webhook event claim, payment/refund-entry updates, and related order updates. The safe sequence for every refund is:

1. **Reserve (transaction).** One conditional `$push` creates the local `refunds[]` entry (`refundAttemptId`, `pending`) and re-checks/reserves the refundable remainder (item 4), committed **before** any gateway call — so a local entry and its reserved amount always exist before Stripe can emit a webhook for that refund.
2. **Execute (outside any transaction).** For **Stripe**, the `gatewayIdempotencyKey` is generated **once at reservation (step 1)**, persisted on the entry, and reused **with identical request parameters** (amount, currency, payment reference, metadata) on every controlled retry — never regenerated (item 7); **no such key is created for SSLCommerz**, whose recovery is inquiry-based (item 7). The dispatch transition **must commit before the external gateway call begins**: the entry is flipped `pending` → `processing` in a short conditional update that **commits first**, and only after that commit may the HTTP call be sent — **no code path may bypass this ordering** (a call sent before the transition commits would make a `pending` entry ambiguous). The committed transition is the marker that distinguishes a call that was **never started** from one with an **ambiguous outcome** (item 7). Then call the Stripe Refunds API with **`metadata: { refundAttemptId, tranId }`** and that `gatewayIdempotencyKey`; SSLCommerz has no metadata field and no client idempotency key, so correlation there relies on the refund/inquiry API response.
3. **Persist (short transaction / conditional update).** Record the verified result on that same entry — `gatewayRefundId` from the API response, promote-only `status`, `verifiedAt` — and recompute the derived summary.
4. **Reconcile.** Webhooks (item 7) and the reconciliation job close any gap between steps 2 and 3; a crash after the gateway call leaves the entry `processing` until a verified result arrives — never a duplicate gateway refund, because step 1 already committed the reservation and every later initiation is gated on it.

**2. Recording — the embedded `refunds` array (instructions 2–4, refined).** All refund state lives on the **existing `payments` record** as an embedded, **append-only** `refunds` array (Section 10.3) — **no refund collection, no second payment collection** (five-collection rule holds).

- **One entry per attempt.** Initiating a refund `$push`es a **new** entry (`refundAttemptId`, `gatewayRefundId`, `amount`, `status`, `createdAt`, `verifiedAt`, `gatewayIdempotencyKey` (Stripe only), `stripeEventIds`, `gatewayResponse`, `initiatedBy`). **Previous entries are never overwritten, rewritten, or removed** when another refund is initiated — the full history of attempts is preserved (instruction 4). Only the targeted entry's own fields transition, via a positional/filtered update keyed on `refundAttemptId` — never a whole-array write.
- **Entry states.** Each entry runs its own state machine `pending` → `processing` → `succeeded` | `failed`; a later attempt can never change an earlier entry's `status` (instruction 4).
- **Payment-level summary (instruction 5).** `refundStatus` and `refundAmount` are **derived** from the entries and never hand-written:
  - `refundStatus`: absent (no entries) → `processing` (any entry `pending`/`processing` — in-flight dominates) → `failed` (≥1 entry, all `failed`) → `succeeded` (≥1 `succeeded`, none in flight; covers partial **and** full refunds).
  - `refundAmount` = `totalSucceededRefundAmount` = Σ `amount` of entries with `status = 'succeeded'` — failed and in-flight attempts **never** count; sums are evaluated on **integer poisha**, then presented in major units (monetary policy).
  - `refundableAmount = amount − refundAmount` is computed server-side on read and never persisted — rounded to 2 dp, with exact comparisons on poisha (monetary policy).
  The summary is rewritten in the same atomic update that advances an entry, and is always recomputable from `refunds[]` (reconciliation repairs drift, item 7).
- **Separation of concerns:** the canonical `status` (`VALID`/`FAILED`/`CANCELLED`) is **immutable with respect to refunds** — a fully refunded payment remains `VALID`. Net revenue = Σ `amount` of `VALID` records − Σ `refundAmount` of `succeeded` refunds (sums computed on **integer poisha**, presented in major units — monetary policy); nothing is overwritten (instruction 4).

**3. Authorization (instruction 5, unchanged):** only an authenticated **Admin** (`verifyAdmin`) may initiate a refund — operators and buyers have no refund path. Every initiation is recorded on the new entry as `initiatedBy` (Proposed audit note).

**4. Server-side amount validation and the atomic remainder re-check (instructions 6–7, refined).** The refundable remainder is computed on the server:

`refundableAmount = payment.amount − totalSucceededRefundAmount` (Σ amounts of `succeeded` entries only)

The requested amount must be `> 0` and `≤ refundableAmount`, and the check is re-evaluated **atomically inside the conditional `findOneAndUpdate` that pushes the new entry** — the filter also reserves in-flight amounts (`Σ succeeded + Σ pending/processing`), so two concurrent initiations are evaluated against the same document at update time and **cannot jointly over-refund** (instruction 7). The sum-over-array predicate can be expressed with `$expr` in the update filter, with every operand normalized to **integer poisha** (× 100, rounded) before comparison so floating-point error can neither break the cap nor block a valid remainder (monetary policy; **D5 resolved**); where that is unavailable for the deployment, the fallback is an optimistic `refundRevision` counter read before validation and matched in the filter, incremented in the same update (Proposed technique). Client-supplied amounts are never trusted (consistent with Req rule 22). The conditional `$push` **is** the reservation: it commits **before** the gateway API call (item 1), so the local attempt and its reserved amount exist ahead of any webhook Stripe may already be sending.

**5. Failed attempts, retries, and duplicate-refund prevention (instructions 7–8, refined).**

- A **`failed`** entry reduces nothing: it counts toward neither `refundAmount` (succeeded only) nor the in-flight reservation — its reservation is released the moment it becomes `failed`, and it **may be retried safely** by initiating a **new** attempt (a new entry; the failed one stays as history) (instruction 8).
- Guarded at three layers: (a) the atomic conditional push of item 4 (concurrent clicks each pass or fail the remainder filter against the live document); (b) the unique `refundAttemptId`, plus a `gatewayIdempotencyKey` **required for Stripe** — a replay with the same persisted key and **identical request parameters** returns Stripe's original outcome instead of executing a second gateway refund (SSLCommerz has no such key: it relies on layer (a) plus inquiry-based recovery, item 7); (c) re-validation of the remainder on every retry (Section 10.6).
- A retry of an already-`succeeded` attempt is a no-op that returns the stored `gatewayRefundId` — it never pushes a second entry.

**6. Order-level state (instruction 8, refined for partial refunds).** Order `paymentStatus` follows **verified** gateway results only:

| Refund outcome | `refunds[]` entry | Derived `payments.refundStatus` | Order `paymentStatus` |
| --- | --- | --- | --- |
| Attempt initiated | new entry `pending` | `processing` | `refund_pending` (Req value, unchanged) |
| In flight | entry `processing` | `processing` | `refund_pending` |
| Gateway confirms success — **partial** (cumulative `< amount`) | entry `succeeded` (+ `gatewayRefundId`, `verifiedAt`) | `succeeded` | stays `refund_pending` — **not yet fully refunded** (Proposed) |
| Gateway confirms success — **full** (cumulative `= amount`) | entry `succeeded` | `succeeded` | **`refunded`** (Proposed fourth enum value, Section 3.4) — order stays `cancelled` |
| Gateway confirms failure | entry `failed` (counts toward nothing) | unchanged by the failure (stays `succeeded` if an earlier refund succeeded, `failed` if all attempts failed) | unchanged (`refund_pending`) — safe to retry (instruction 8) |
| Timeout / unknown | entry stays `processing` | `processing` | `refund_pending` until reconciliation settles it |

A verified `succeeded` refund never rewrites the payment's canonical `status` (instruction 4), an unverified client claim never moves any refund field (instruction 7's redirect rule, Section 8.5), and `refunded` is reached **only** when cumulative `succeeded` refunds equal `amount` — **exact equality on integer-poisha values** (monetary policy) — a partially refunded order remains `refund_pending` (whether to expose a separate `partially_refunded` order value is an open design concern, reported with this revision).

**7. Failure, timeout, retry, reconciliation (instruction 9, refined).**

- **Timeout / ambiguous outcome:** the entry stays `processing`; the flow first **locates** the refund — direct retrieval by `gatewayRefundId` when one is stored, otherwise a refund listing **scoped by the supported parameters (`charge` or `payment_intent`)**, inspecting each returned Refund object and **comparing its `metadata.refundAttemptId` locally**, **continuing pagination until the relevant time range is covered** (range and completeness rules: the **Stripe absence check** below; the standard Refund List API does **not** support server-side filtering by metadata — item 7) — before ever re-issuing the refund call — an ambiguous result is *resolved*, not retried blindly.
- **Stale reservation recovery — crash between Reserve and Execute (Proposed).** The entry's own state distinguishes the two cases: an entry still `pending` was **never dispatched** (step 2 flips it to `processing` and commits **before** the call), while `processing` means the call **may** have been sent and the outcome is **unknown** — a crash in the small window between the flip and the send is conservatively treated as ambiguous. **A `pending` entry may therefore become `failed` and release its reservation without any Stripe refund-list absence search — but only under the system invariant that no gateway API call can occur before the conditional `pending` → `processing` transition commits (step 2). If the implementation cannot establish that the transition never committed, the attempt must be treated as ambiguous under the `processing` rules below — never assumed never-dispatched.** Across any controlled retry the request-defining parameters — **amount, currency, payment reference (`tranId` / PaymentIntent), and metadata — are immutable**: they are read from the reserved entry and never re-derived, so a replay with the same persisted key always carries an identical request (Stripe's idempotency contract). Recovery rules:
  - **Never started (`pending` past a short dispatch grace period):** the call may be started now. For Stripe this is a **controlled retry, not a lookup**: a replay with the **same persisted `gatewayIdempotencyKey` and identical request parameters** within **Stripe's documented retention window** returns the original outcome for a request Stripe already received — and executes the call if Stripe never did — so a second refund cannot be created; the key is never regenerated for an existing entry. **Beyond that window**, a `pending` entry must first pass the same verified-evidence check as an ambiguous one before any re-dispatch.
  - **Ambiguous (`processing`):** **never re-dispatch blindly, and never treat the idempotency key as a lookup.** The first action is always **locating the refund**: (1) **direct retrieval by `gatewayRefundId`** when one is stored; (2) otherwise run the **Stripe absence check** defined below — a `charge`/`payment_intent`-scoped refund listing with each object's `metadata.refundAttemptId` **compared locally** (the standard Refund List API provides **no direct server-side filter** on `metadata.refundAttemptId`, so an unscoped or shallow search proves nothing). An incomplete search does **not** verify absence: the reservation stays held and **no further refund is initiated** until a **complete** search or verified gateway evidence settles the entry. The verified result settles the entry promote-only (item 6). If no refund can be located by a **complete** search and we are **within Stripe's documented retention window**, a **controlled retry** may be issued — same persisted `gatewayIdempotencyKey`, **identical request parameters** — which returns the original outcome rather than creating a second refund. **Beyond that window there is no automatic re-dispatch**: only verified evidence (reconciliation / gateway inquiry) may settle the entry, and any re-dispatch requires that evidence first.
  - **Reservation held while ambiguous:** a `pending`/`processing` entry's amount stays reserved — `refundableAmount` excludes in-flight sums (item 4) — and is **never** released on age, timeout, or crash alone.
  - **When the entry may become `failed` (releasing its reservation):** only on verified evidence, written through the conditional promote-only path: (a) an explicit gateway **failure** response for this attempt; (b) **verified absence with a resolved request outcome** for a **`processing`** entry — the **Stripe absence check** below reports a **complete** search that found no refund for this attempt **and** the original gateway request's outcome is no longer unresolved (the **resolved-outcome rule** below); a **`pending`** entry instead resolves through the **never-dispatch invariant** in that same rule — **no Stripe refund-list absence search required**, provided the invariant holds; SSLCommerz: refund-inquiry against the original `tran_id` + amount under the same outcome-resolved requirement. **Complete pagination alone never proves absence** — a listing only shows that no refund exists *at that moment*; while the original request may still be executing or its outcome is unresolved, the reservation is **not** released and **no other refund is initiated**. Absence additionally fails on an incomplete scope, uncovered pagination, interrupted search, or unusable scope identifier (an abandoned never-started `pending` entry settles via the invariant path, not via a search); or (c) a reconciliation finding of a gateway-side failure. **Elapsed time alone never suffices**; until one of these lands, the reservation stays held.
  - **Stripe absence check — scope source, time range, and pagination completeness (Proposed):** the listing rules used by the rules above:
    - **Scope source (persisted payment field):** prefer the stored **`stripePaymentIntentId`** as the `payment_intent` scope; use the stored **`stripeChargeId`** as the `charge` scope when no PaymentIntent id is stored (both fields, Section 10.3). If **neither** usable identifier exists, absence **cannot** be verified through this listing path — the reservation stays held and settlement requires another verified gateway evidence path (webhook, direct `gatewayRefundId` retrieval, or the reconciliation job); this path never releases the entry.
    - **Time range:** the lower bound is the persisted reservation/attempt creation timestamp **`refunds[].createdAt` minus a documented safety allowance for clock skew and request timing (Proposed: 5 minutes)** — chosen so the range **can never exclude a refund created by the original ambiguous API request** (Stripe may have received the request slightly before our local timestamp was written, and clocks may drift); the upper bound is **fixed once per run** in the immutable **`searchUpperBound`** when the run begins and used for every page of that run (a fresh run in a later reconciliation cycle may set a new one — resume rules below). A **partial** time range — one not starting at that lower bound or not reaching the run's fixed upper bound — is **never** proof of absence.
    - **Pagination completeness:** continue with Stripe's **cursor** pagination until **`has_more` is `false`**. An **API error, an interrupted or restarted search, an invalid or expired cursor, or an incomplete page retrieval** marks the search **incomplete**. An incomplete search **never verifies absence, never releases the reservation, and never authorizes another refund** — it only records where to resume.
    - **Resume progress and upper-bound consistency:** each run persists on the **refund entry itself** (`refunds[].absenceSearch`, Section 10.3 — **no new collection**): the scope id, the lower bound, the **immutable `searchUpperBound` fixed when the run begins**, the run's **`startedAt`**, the current cursor, and the last successful page timestamp. An interrupted run resumes with the **same scope, same lower bound, same `searchUpperBound`, and the stored cursor** — an old cursor is **never** resumed against a newly expanded upper bound. Only a run that reaches `has_more: false` over its full fixed range counts as a **complete** search; **after a run completes, a subsequent reconciliation cycle may start a fresh run with a new `searchUpperBound`**.
    - **Absence alone is not enough — resolved-outcome rule (Proposed):** a **complete** listing only proves no refund exists *at that moment* — it cannot prove that the original ambiguous request, which may still be executing, will never produce a refund later. Marking the entry `failed` (and releasing its reserved amount) therefore additionally requires **a resolved outcome for the original request**, established by one of:
      - **Controlled-retry settlement (within Stripe's documented retention window):** a replay with the same persisted `gatewayIdempotencyKey` and **identical request parameters** returns a definitive outcome — a returned refund settles the entry `succeeded`; a definitive gateway failure settles it `failed` and releases the reservation (controlled-retry rules and idempotency-window constraints above unchanged).
      - **Gateway-reported terminal evidence:** an explicit gateway failure response for this attempt, a `refund.failed` event for it, or reconciliation evidence taken from the gateway's own records that the request terminated without creating a refund — **never inferred from silence** (an absent webhook or an absent refund proves nothing on its own).
      - **Never-dispatch marker (no absence search required):** for a `pending` entry, the **system invariant** that no gateway API call can begin before the conditional `pending` → `processing` transition commits (step 2) is itself the resolved outcome — the dispatch transition provably never committed, so no request was ever sent and no refund can exist for this attempt; the entry may become `failed` and release its reserved amount **without any Stripe refund-list absence search** (the normal end state for an abandoned never-started attempt). This path applies **only** when the implementation can establish that the transition never committed; **if it cannot, the attempt is treated as ambiguous** and falls under the `processing` evidence rules above — never assumed never-dispatched.
      If the outcome remains unresolved (for example the retention window has passed with no settled retry), the reservation **stays held**: settlement then waits for webhook/reconciliation evidence or an **explicit, recorded admin decision** (mirroring the SSLCommerz rule) — **elapsed time alone is never the evidence, and no arbitrary timeout is invented.**
  - **SSLCommerz (no client idempotency key, no metadata — separate rules):** Stripe-style controlled-retry safety does not exist there, so rule (b) is the **only** permissible re-issue path — before any re-issue of a refund call, the SSLCommerz refund-inquiry API must show no refund for this attempt (matched on the stored `gatewayRefundId` or the original `tran_id` + amount; **no idempotency key exists for SSLCommerz** unless its API documents an equivalent mechanism). If the inquiry cannot settle the question, the entry stays `processing` with its reservation held until reconciliation or an explicit admin decision — **never a blind re-issue**, which could create a duplicate gateway refund with no key to dedupe it.
- **Definite failure:** only that entry → `failed`, with the gateway error kept in `refunds[].gatewayResponse` (sanitised, no secrets); it reduces neither `refundAmount` nor the reservation, and an admin may initiate a new attempt (new entry), which re-runs the full amount validation (item 4).
- **Retries:** always idempotent per item 5 — a retry of a `succeeded` attempt is a no-op returning the stored `gatewayRefundId`.
- **Reconciliation (Proposed):** a periodic server-side job compares gateway refund records against local `refunds[]` entries — matched by **direct retrieval on `gatewayRefundId`**, otherwise by a refund listing **scoped by the supported parameters (`charge` / `payment_intent`) and comparing each returned object's `metadata.refundAttemptId` locally across the fully paginated time range defined by the Stripe absence check (item 7)** (never by treating the idempotency key as a lookup, and never by implying the Refund List API filters on metadata) — and repairs drift **positionally** — e.g. a `processing` entry the gateway already completed → `succeeded` + `verifiedAt`, then recompute the derived summary and advance order `paymentStatus` (→ `refunded` if the cumulative total now equals `amount`, compared as **integer poisha**); a gateway-side failure → `failed`. Existing entries are updated in place only by this verified path — never overwritten by a new initiation. It is also the final backstop for refund webhooks that expired unmatched — a gateway refund with no matching local entry is **flagged for review rather than silently dropped**. Reads use `{ refundStatus: 1 }` and `{ 'refunds.status': 1 }` (Section 7.5).
- **Webhook note (D3 rules unchanged, D4 entry rules):** Stripe refund events flow through the same signature-verified webhook handler as Section 10.9 — same security rules, with these entry-scoped rules:
  - **Strict matching (in order):** (1) `event.data.object.id` (`re_…`) against the entry's `gatewayRefundId`; (2) if that gateway id is not stored locally yet — the webhook beat the API-response write — fall back to **`event.data.object.metadata.refundAttemptId`**, which is safe because the entry is reserved *before* the gateway call (item 1) and therefore always exists; (3) **only after ownership is established** — the event verified as ours (signing secret + account context) and its PaymentIntent/charge resolved to a `payments` record we hold (Section 10.9) — if neither key matches, the event is **relevant but unmatched**: it is **not** acknowledged and discarded — the handler returns a retryable failure so Stripe redelivers it, with the reconciliation job as final backstop (item 7); an event for another account or for a payment we do not hold is **acknowledged with success and ignored** instead, never retried (Section 10.9). The authoritative per-attempt events are **`refund.created`, `refund.updated`, and `refund.failed`** — Stripe publishes **no `refund.succeeded` event**. **The outcome comes from the Refund object's `status` in the payload, not from the event name:** `status: 'succeeded'` → promote the entry to `succeeded`; `status: 'failed'` or `'canceled'` → `failed`; still in flight (`'pending'`, `'requires_action'`) → `processing` (Proposed mapping; applied promote-only as below).
  - **Existing entries only:** a webhook may **only advance an existing entry** — it can never `$push` a new `refunds[]` entry (entries are created solely by the admin initiation flow, item 2), so a duplicate or stray event can never fabricate or duplicate refund history.
  - **Atomic claim, promote-only:** the event id is recorded in that entry's `refunds[].stripeEventIds` through an **atomic conditional claim** (`refunds[].stripeEventIds: { $ne: evt }` in the update filter, `$addToSet` in the update) executed **in the same MongoDB transaction** as the entry mutation (Section 10.9) — a duplicate delivery matches nothing and is acknowledged without processing. Status transitions are **promote-only**: `succeeded` is never downgraded to `processing` or `failed`, mirroring the order-status rule in Section 10.9.
  - **`charge.refunded` is informational:** its cumulative `amount_refunded` describes the charge as a whole, is **never** treated as a separate refund attempt or written to any `amount`, and causes no state change — authoritative per-attempt data comes only from `refund.created` / `refund.updated` / `refund.failed`, matched as above and judged by the Refund object's `status`.
  - Refund events **never** touch the canonical `status`; separate partial refunds arrive as separate events, each individually claimed, and the derived summary is recomputed in the same transaction.

**8. Availability caveat (instruction 10, unchanged).** This design specifies *how* refunds are executed and recorded, **not** whether a given merchant can issue them: actual refund availability, partial-refund windows, and execution depend on the **merchant account and gateway capabilities** (SSLCommerz merchant refund settings, Stripe account state). **D20 resolved (Option B, currency capability only):** BDT is a supported Stripe presentment currency for eligible Stripe users (Stripe supported-currencies docs, checked 2026-12-25); **BDT settlement/payout support remains unconfirmed** and must not be assumed. **D21 resolved (Option B, merchant-country eligibility only):** Bangladesh is not currently listed as a supported Stripe merchant-account country (https://stripe.com/global, checked 2026-12-25); Stripe is offered only for a supported, verified merchant account country under Stripe's local requirements (https://support.stripe.com/questions/requirements-to-open-a-stripe-account-in-another-country), with no cross-country/Atlas/Treasury workaround assumed. If a gateway cannot execute a refund for a given transaction, no entry ever reaches `succeeded` - no alternative collection or off-platform mechanism is invented here.

### 10.8 Confirmation checklist per gateway

**D2 resolved:** both columns below run through the **same** confirmation and inventory-integrity path. The gateway only changes how payment is verified server-side; after verification, the order-confirmation sequence (**save `VALID` record → atomic decrement → confirm order only if the decrement succeeds**, Section 9.3) and every rule in Section 8.5 are identical for `sslcommerz` and `stripe`. Each gateway's raw status is additionally recorded in `gatewayStatus` on both paths — audit only, never logic.

**D3 resolved:** the Stripe column's verification is the **webhook** (Section 10.9) — the browser's success/cancel redirect is a navigation convenience only and is never treated as proof of payment for either gateway. **D17 (Proposed, URL placement):** SSLCommerz callback URLs remain deployed Express server endpoints per Req; Stripe Checkout `success_url`/`cancel_url` are deployed Next.js frontend routes (UX only) constructed server-side from trusted environment configuration (never arbitrary client-supplied URLs); the Stripe webhook endpoint remains on the deployed Express server. No DB/schema/index change.

| Step | SSLCommerz (Req) | Stripe (Proposed) |
| --- | --- | --- |
| 1 | Init with `total_amount`, `currency: BDT`, `tran_id` (the immutable order-level `tranId` — **D6/D22 resolved**; **no same-`tran_id` re-initialization** — retry requires a new order), buyer details, three callback URLs on the **deployed Express server** (Req, unchanged) | Create a **Checkout Session** (**D23**) with `mode: 'payment'`, `currency: 'BDT'`, integer-poisha `unit_amount` from the server's `totalAmount`, `client_reference_id: tranId`, `payment_intent_data.metadata: { orderId, tran_id, buyerEmail, batchId }`, and Checkout `success_url`/`cancel_url` set to deployed **Next.js frontend routes** (D17, UX only), constructed server-side from trusted env config (never client-supplied). Enabled only when the Stripe eligibility/configuration gate passes (**D26**) |
| 2 | Return `GatewayPageURL`; client redirects | Return `checkoutUrl` (Session `url`); client redirects to Stripe-hosted Checkout |
| 3 | Validate via Validation API with `val_id` (browser callbacks + optional IPN, both idempotent) | **Webhook (deployed Express server, D17):** verify the signature using the **raw request body** and the webhook signing secret, then process the event idempotently (Section 10.9). Session `success_url` is never proof of payment |
| 4 | Check **amount** and **tran_id** match (Req — major units, unchanged) | Check `payment_intent.currency === 'BDT'` and amount — Stripe's integer poisha compared as **integer poisha** against `order.totalAmount` (monetary policy; **D5 resolved**) — plus `metadata.tran_id` and `metadata.orderId` match |
| 5 | Only if VALID: save `VALID` record, atomic decrement, confirm order only if decrement succeeds (Section 9) | Only on `payment_intent.succeeded`: save `VALID` record, same atomic decrement, confirm order only if decrement succeeds (Section 9) |
| 6 | Fail/cancel: `FAILED`/`CANCELLED` record, order `failed` | Same canonical outcome via mapping (Section 10.4); `payment_intent.payment_failed` → `FAILED`; `payment_intent.canceled` / `checkout.session.expired` → `CANCELLED` (only when no payment record exists yet) |

### 10.9 Stripe webhook processing (D3 resolved — Option A)

**Authoritative mechanism:** Stripe confirms payments **only** through webhooks. The endpoint receives Stripe's event deliveries on the **deployed Express server** (Proposed — D17); frontend success/cancel redirects return the browser to deployed Next.js frontend routes (UX only) and are **never** proof of payment (Section 8.5). This satisfies the confirmed Option A and keeps the D2 canonical flow untouched. No DB/schema/index change.

**Processing pipeline (Proposed design):**

1. **Signature verification.** `STRIPE_WEBHOOK_SECRET` (`whsec_`) is **strictly required** and never bypassed, even though it is not needed for Checkout Session init. Every delivery is verified against the **webhook signing secret** (Stripe's standard signature scheme, read from the server's `.env` — never from the client) using the **raw request body** (Proposed — D17; required for Stripe signature verification). Missing/invalid secret or failed verification → reject with an error status (`400`), log safely, and write nothing.
2. **Transactional claim (idempotency).** Each event is **claimed and applied inside one MongoDB transaction** (a session; requires a replica set or sharded cluster). The claim is a **conditional write evaluated at update time**: for payment-outcome events it is the unique-indexed record insert carrying `stripeEventId`; for refund events it is the `updateOne` whose filter requires `refunds[].stripeEventIds: { $ne: evt }` and whose update `$addToSet`s the id — in the same statement as the entry mutation (Section 10.7). A duplicate delivery (concurrent or later) fails the claim, or aborts on the unique index / transaction write-conflict, and is **acknowledged without processing**. All writes of one event — claim and mutation — **commit or abort together**: there is **no process-then-claim sequence outside a transaction**, so a failure before commit **rolls back the claim** and Stripe's retry reprocesses from a clean state. The transaction contains **local MongoDB writes only** — event claim, payment/refund-entry updates, and related order updates; **no external HTTP call (Stripe or otherwise) is made inside it** (gateway re-queries happen outside, Section 10.7).
3. **Map to canonical status.** Relevant payment-outcome events map onto the canonical enum (Section 10.4, **D23**): `payment_intent.succeeded` → `VALID`, `payment_intent.payment_failed` → `FAILED`, `payment_intent.canceled` and `checkout.session.expired` (only when no payment record exists for the order yet) → `CANCELLED`. `checkout.session.completed`, `checkout.session.async_payment_succeeded`, and `checkout.session.async_payment_failed` are informational only and acknowledged without mutation — the authoritative outcome always arrives on the corresponding `payment_intent.*` event. Other event types outside this set are acknowledged with success and ignored — no record is touched — **except refund-scoped events (`refund.created`, `refund.updated`, `refund.failed`, `charge.refunded`), which are handled through Section 10.7** (entry-targeted, outcome read from the Refund object's `status`, promote-only, never touching the canonical status).
4. **Apply the mutation in the same transaction as the claim.** A `VALID` outcome runs the exact D2/Section 9.3 operation order inside the claiming transaction: server-side amount + `tran_id`/`orderId` check against the order (Stripe's event `amount` is integer poisha — compared as **integer poisha** against `order.totalAmount`, monetary policy; **D5 resolved**) → **save `VALID` record** (with `gateway: 'stripe'`, `stripeEventId`) → **atomic conditional decrement** (Section 9) → **only if the decrement succeeds**, mark the order `confirmed`/`paid`; if it returns `null`, set the order `cancelled`/`refund_pending` and **keep** the `VALID` record. `FAILED`/`CANCELLED` outcomes write their canonical record and set the order `failed` — same rules as SSLCommerz. A refund event's mutation is the positional, promote-only `refunds[]` entry update plus derived-summary recompute (Section 10.7). The transaction commits only after every write of the event succeeds; any failure aborts all of them.
5. **Acknowledge after commit.** Return a success status only after the transaction commits (or after recognising a duplicate claim); an aborted transaction returns a non-success status so Stripe **retries the delivery**.

**Repeated-delivery guarantees (why redelivery is safe):**

| Risk on redelivery | Guard |
| --- | --- |
| Duplicate payment record | The transactional claim: the conditional `stripeEventId` write, with the partial unique index as backstop, runs inside the transaction — a concurrent duplicate aborts on the unique index or write-conflict, a later duplicate fails the claim, and both are acknowledged without processing |
| Refund event applied twice / history duplicated | The per-entry atomic claim (`refunds[].stripeEventIds: { $ne: evt }` in the filter, `$addToSet` in the update) is in the same statement and transaction as the promote-only entry mutation — a duplicate matches nothing; webhooks can never `$push` a new entry (Section 10.7) |
| Order confirmed more than once | Confirmation only runs for events that win the claim; the order-status transition itself is a conditional update — an already-`confirmed` order cannot be re-confirmed |
| Inventory decremented more than once | The decrement is the atomic conditional `findOneAndUpdate` of Section 9 — the filter fails on a second attempt; `availableKg` cannot go negative (defense in depth: transactional claim first, atomic filter second) |

**Failure handling and retry safety:**

- **Stripe retries** failed deliveries with backoff over several days. Because the claim and the business writes commit as **one transaction**, a failure at any point **rolls the claim back** — the retry reprocesses the event from a clean state with no partial writes to repair; once committed, a retry fails the claim and is acknowledged as a harmless duplicate no-op.
- **Order of events:** events may arrive late or out of order. Canonical status is only ever *promoted* by a `VALID` outcome — a late `payment_failed` for an order already `VALID` (with the amount + `tran_id` check passed) is logged and ignored; it never downgrades a confirmed order or restores inventory.
- **Unknown/irrelevant event types** (and events for other accounts, or for objects/payments not held by this deployment) are acknowledged with success and ignored, so Stripe does not retry them endlessly.
- **Ownership gate, then classify (refund events):** before any retry decision the handler verifies **(a) account ownership** — the signature verified against this deployment's signing secret and the event's account/key context match ours — and **(b) payment context** — the Refund's PaymentIntent/charge resolves to a `payments` record we hold (metadata `tranId` / stored PaymentIntent id). An event failing (a), or passing (a) but belonging to **no payment we hold**, is **acknowledged with success and logged** — never retried, because a retry cannot make it matchable — and reconciliation flags any such gateway refund for review. Only an event that passes **both** checks yet cannot be located in `refunds[]` is **relevant but unmatched**: it is **never acknowledged and discarded** — the handler returns a retryable failure so Stripe redelivers it (matching normally succeeds on redelivery via `metadata.refundAttemptId` or the now-stored `gatewayRefundId`); if the redelivery window expires while still unmatched, the event is logged and the reconciliation job **flags any gateway refund with no matching local entry** for review (Section 10.7 item 7). Irrelevant event *types* are still acknowledged immediately (previous bullet).
- **Secrets:** the signing secret lives only in the server environment; no signature material, and no unverified payload, is ever trusted or logged in full.
- **No new storage:** events are not kept in their own collection — processed event ids live on the `payments` record itself: payment-outcome ids in the scalar `stripeEventId`, refund-event ids append-only in `refunds[].stripeEventIds` (all previously processed ids preserved), preserving the five-collection rule. Sanitised payload copies are permitted under **D4** with no secrets: payment-level in `rawGatewayResponse`, per refund attempt in `refunds[].gatewayResponse` (Section 10.3).
- **Scope boundary:** this design assumes nothing about Stripe merchant accounts or BDT settlement eligibility beyond the D20 currency-capability finding. **D20 resolved (Option B, currency capability only):** BDT is a supported Stripe presentment currency for eligible Stripe users per Stripe supported-currencies docs (https://docs.stripe.com/currencies, checked 2026-12-25); **BDT settlement/payout support remains unconfirmed** and must not be assumed. **D21 resolved (Option B, merchant-country eligibility only):** Bangladesh is not currently listed as a supported Stripe merchant-account country (https://stripe.com/global, checked 2026-12-25); Stripe is offered only where the merchant's account country is supported and the merchant has opened/verified an eligible Stripe account there under Stripe's local requirements (https://support.stripe.com/questions/requirements-to-open-a-stripe-account-in-another-country), with no cross-country/Atlas/Treasury workaround assumed. Separate from BDT settlement/payout (unconfirmed under D20). D5 (amount units) remains resolved.

---

## 11. Unresolved Database Decisions

All decisions D1–D25 below are **resolved**. They are design decisions (Proposed where labelled), not confirmed Original Requirements; they document chosen architecture, not implemented or runtime-tested behavior.

### Resolved since last revision

| ID | Decision | Resolution |
| --- | --- | --- |
| **D1** | Physical mapping of `users` | **RESOLVED — Option A (single shared collection).** The application's logical `users` domain maps onto BetterAuth's physical `user` collection: the Mongoose `User` model declares `collection: 'user'` explicitly (no separate `users` collection, no duplicated account records), application-specific fields stay aligned with BetterAuth `additionalFields` (`role`, `phone`, `district`, `address`, `farmName`, `isVerified`), and the model lives in a `modules/user` module following the standard route → controller → service → model structure (Proposed placement). The five-domain count is satisfied without duplication; authentication, JWT architecture, and the write-mechanism question (**D12**) are unchanged. Full design: Sections 1.3, 2.1, 3.1, 4.1, 6 (items 1 and 3). |
| **D2** | `payments` shape for dual gateways | **RESOLVED — Option A (one canonical payment schema).** A single `payments` collection serves both gateways: a **required `gateway` discriminator** (`sslcommerz` \| `stripe`), the **canonical status enum** `VALID`/`FAILED`/`CANCELLED` for both, raw gateway statuses kept separately in the audit-only `gatewayStatus` field, the Section 10.3 Stripe identifiers added, and `cardType` generalised to **`paymentMethod`** (SSLCommerz `cardType` response written into it; no second field). Both gateways funnel into the same server-side confirmation and atomic-inventory path (Sections 8.5, 9, 10.8). No second payment collection; SSLCommerz support unchanged; Stripe BDT currency capability resolved separately (**D20**: BDT presentment supported for eligible Stripe users per Stripe supported-currencies docs, checked 2026-12-25; BDT settlement/payout unconfirmed — not assumed); merchant-country eligibility resolved separately (**D21**, Option B: Bangladesh not currently a supported Stripe merchant-account country per https://stripe.com/global, checked 2026-12-25; Stripe only for supported/verified merchant account countries under Stripe's local requirements; no cross-country/Atlas/Treasury workaround assumed), split out of D5. Confirmation mechanism resolved separately (**D3**). Full design: Sections 3.5, 5.1, 7.5, 8.5, 10. |
| **D3** | Stripe confirmation mechanism | **RESOLVED — Option A (webhooks with idempotent event processing).** Stripe payments are confirmed **only** by signature-verified webhooks (signing secret kept server-side); every payment-outcome event stores its `stripeEventId` under a unique **partial** index and every refund event id is claimed append-only in `refunds[].stripeEventIds`, with each event's claim and mutation committed in **one MongoDB transaction**, so redelivery cannot create a duplicate payment record, confirm an order twice, decrement inventory twice, or apply a refund event twice (transactional claim → conditional order transition → atomic Section 9 decrement). Events map to the canonical `VALID`/`FAILED`/`CANCELLED` statuses through the unchanged D2 flow; frontend redirects are never proof of payment; retry/failure handling is documented in Section 10.9. No new collection; D4 resolved separately; D6 resolved separately (format only, D22 open); D7 resolved separately (D7A/D7B); D8 resolved separately (D8A/D8B); D9 resolved separately (D9A–D9D); D10 resolved separately; D11 resolved separately; D12 resolved separately; D13 resolved separately; D14 resolved separately; D15 resolved separately; D16 resolved separately; D17 resolved separately; D20 resolved separately (BDT presentment supported for eligible Stripe users per Stripe supported-currencies docs, checked 2026-12-25; BDT settlement/payout unconfirmed — not assumed); D21 resolved separately (Option B: Bangladesh not currently a supported Stripe merchant-account country per https://stripe.com/global, checked 2026-12-25; Stripe only for supported/verified merchant account countries under Stripe's local requirements; no cross-country/Atlas/Treasury workaround assumed). Full design: Sections 8.5, 10.1, 10.4, 10.6, 10.8, 10.9. |
| **D4** | Refund execution & recording | **RESOLVED — Option A (gateway APIs), refined for multiple partial refunds.** Refunds are executed server-side through the relevant gateway APIs (SSLCommerz refund API; Stripe Refunds API) and recorded on the existing `payments` record as an embedded, **append-only `refunds[]` array** — one entry per attempt (`refundAttemptId`, `gatewayRefundId`, `amount`, `status` `pending`/`processing`/`succeeded`/`failed`, `createdAt`, `verifiedAt`, `gatewayIdempotencyKey` (Stripe only), append-only `stripeEventIds` (refund webhook event ids), sanitised `gatewayResponse`); previous entries are never overwritten. **Multiple partial refunds are supported; cumulative `succeeded` refunds may never exceed `amount`** — `refundableAmount = amount − totalSucceededRefundAmount`, re-checked **atomically** in the conditional `$push` update with in-flight reservation — committed **before** the gateway API call, which runs **outside** any MongoDB transaction (transactions cover local writes only) — so concurrent requests cannot over-refund; failed attempts count toward nothing and may be retried safely as new entries. Payment-level `refundStatus`/`refundAmount` are **derived** summaries. The canonical `status` is never overwritten (a refunded payment stays `VALID`); only an **Admin** may initiate; order `paymentStatus` advances to the **Proposed** `refunded` value only when the payment is **fully** refunded. D3 security rules (signature verification, transactional event claiming via `stripeEventId` / `refunds[].stripeEventIds`), reconciliation, and gateway-availability caveats unchanged — no refund collection, no second payment collection; D20 resolved separately (BDT presentment supported for eligible Stripe users per Stripe supported-currencies docs, checked 2026-12-25; BDT settlement/payout unconfirmed — not assumed); D21 resolved separately (Option B: Bangladesh not currently a supported Stripe merchant-account country per https://stripe.com/global, checked 2026-12-25; Stripe only for supported/verified merchant account countries under Stripe's local requirements; no cross-country/Atlas/Treasury workaround assumed); D2/D3 unchanged; D6 resolved separately (format only, D22 open); D7 resolved separately (D7A/D7B); D8 resolved separately (D8A/D8B); D9 resolved separately (D9A–D9D); D10 resolved separately; D11 resolved separately; D12 resolved separately; D13 resolved separately; D14 resolved separately; D15 resolved separately; D16 resolved separately; D17 resolved separately. Full design: Sections 3.4, 3.5, 7.5, 10.1, 10.3, 10.5, 10.6, 10.7. |
| **D5** | Stripe currency & amount units | **RESOLVED — Option A (major-unit BDT storage); this resolves only the amount-unit question.** All persisted monetary values (`pricePerKg`, `deliveryCharge`, `totalAmount`, `payments.amount`, `refunds[].amount`, derived refund summaries) are stored in **major-unit BDT with exactly 2 decimal places**, preserving the Req representation and D2's canonical payment schema; SSLCommerz's major-unit `total_amount` is unchanged. **Precision policy (Proposed):** one rounding mode — **half-up** — at every write and gateway boundary; every **exact** operation (refund cap, `refundableAmount`, full-refund equality, confirmation amount check, invoice cross-check) is evaluated on **integer poisha** (`round(amount × 100)`), where float arithmetic is exact up to 2^53, so floating-point error cannot break D4's invariants. **Stripe conversion:** `amountMinor = round(amountMajor × 100)` outbound, `amountMajor = amountMinor / 100` inbound (exact), confined to the Stripe adapter; **SSLCommerz** needs no conversion. **BSON Decimal128 evaluated and not adopted** (no native JavaScript arithmetic; Mongoose/`$expr`/serialization friction; poisha normalization already guarantees exactness). **Split out / resolved separately:** Stripe BDT **platform currency capability** resolved by **D20** (Option B, currency capability only): BDT is a supported Stripe presentment currency for eligible Stripe users per Stripe supported-currencies docs (https://docs.stripe.com/currencies, checked 2026-12-25); **BDT settlement/payout support remains unconfirmed** and must not be assumed. Stripe **merchant-country eligibility** resolved separately (**D21**, Option B: Bangladesh not currently a supported Stripe merchant-account country per https://stripe.com/global, checked 2026-12-25; Stripe only for supported/verified merchant account countries under Stripe's local requirements; no cross-country/Atlas/Treasury workaround assumed). D1–D4, D14, D18, D19 unchanged; five-collection rule unchanged. Full design: Sections 3 (monetary precision policy), 3.4, 3.5, 3.7, 6, 7.6, 8.4, 8.5, 8.8, 10.1, 10.3, 10.5, 10.7, 10.8, 10.9. |
| **D6** | `tranId` generation scheme | **RESOLVED — format & generation policy only; SSLCommerz same-ID re-initialization compatibility split out to D22.** Format: **`KH-<UTC YYYYMMDDHHMMSS>-<10-char uppercase alphanumeric CSPRNG>`** — exactly **28 characters** (`KH-` + 14-digit UTC timestamp + `-` + 10 random characters), charset limited to `A–Z`, `0–9`, `-` (URL-safe, no case ambiguity). **Generation (Proposed):** server-side, **once per order at order creation, before payment starts** (Req rule 16), via a cryptographically secure RNG (`crypto.randomBytes` with rejection sampling — never `Math.random()`); ≈ 51.7 bits from the 10-character segment plus the timestamp's non-random uniqueness factor. **Collision handling (Proposed):** the existing unique `orders.tranId` index is authoritative — an E11000 duplicate-key failure **regenerates the random segment and retries the insert with bounded retries** (e.g. 3); never check-then-insert; a committed value is `immutable: true`. **Reuse:** the same immutable `tranId` is copied onto **every** `payments` record for that order — across all payment attempts and both gateways (Req); **no unique index on `payments.tranId`** (Req, unchanged). **Gateway fit:** 28 ≤ SSLCommerz's documented **30-character `tran_id` limit**; within Stripe metadata limits (`tran_id`/`tranId` in checkout, refund, and webhook metadata). **Preserved:** D2 (canonical schema join), D3 (webhook `tran_id` check), D4 (refund metadata + immutable retry payment reference), D19 (`INV-<tranId>` → `INV-` + 28 = 32-char invoice number). **Still open (D22):** whether SSLCommerz accepts re-initialization with the same order-level `tran_id`. Full design: Sections 3.4, 3.5, 7.4, 8.4, 10.5, 10.8. |
| **D7A** | Bangladesh district reference list | **RESOLVED — Option A (static server constants).** The canonical list of all **64 districts of Bangladesh** lives in server code at `server/src/constants/bangladesh-districts.ts` (Proposed location; full canonical list in Section 8.9) — **no new collection, no model, no MongoDB read**; the exactly-five-domain-collections rule is preserved (a districts collection would violate it). The **single** canonical list is used by registration, Google-login profile completion, batch creation, order creation, and profile updates — all server-side validation checks against the same constant, and the dropdowns render from it. **Proposed public read-only endpoint:** `GET /api/v1/reference-data/districts` returns the list directly from the constant **without a database query** — explicitly a **Proposed** API convenience, not a Req requirement (Req only mandates the 64-option register-form dropdown). Full design: Sections 3.1, 3.2, 3.4, 4.1, 8.1, 8.4, 8.9. |
| **D7B** | Bangladesh mobile phone policy | **RESOLVED (confirmed policy).** Bangladesh mobile numbers only, kept as **strings** in **E.164 canonical form `+8801XXXXXXXXX`**: accept national `01XXXXXXXXX` and international `+8801XXXXXXXXX`; **both normalize to the same E.164 value** — the national leading `0` is dropped, `+880` is prefixed, `+880` is never treated as an extra digit, and the leading `0` is never retained. The **identical** validation + normalization applies to **`users.phone` and `orders.buyerPhone`**, enforced **server-side** at every write point (credential registration, Google-login profile completion when a phone is supplied, profile update, order creation); client validation is UX only; unsupported formats and invalid BD mobile numbers are rejected. **No new feature:** no OTP, no phone authentication, no SMS verification. Google-login users without a phone get **no invented value** and phone auth stays non-mandatory — existing profile-completion behavior is preserved (the validation point is any write that sets/changes `phone`). BetterAuth does **not** normalize or validate `additionalFields.phone` — the application owns it on every write path. Full design: Sections 3.1, 3.4, 4.1, 8.1, 8.4, 8.9. |
| **D8A** | Timestamp policy (application-managed collections) | **RESOLVED — Option A (manual `createdAt` only).** The **application-owned** manual `createdAt` policy — `Date` with `default: Date.now` and **`immutable: true`** — applies to the **four application-managed collections**: `crops`, `batches`, `orders`, `payments`. The `users` domain is excluded by ownership: it maps onto BetterAuth's physical `user` collection (**D1**), where `createdAt` **and** `updatedAt` remain **entirely BetterAuth-owned** — the application never introduces, alters, or maintains their timestamp behavior (Sections 3.1, 4.1). Mongoose **`timestamps: true` is never enabled** on any application schema; no application-managed `updatedAt` is introduced anywhere. **Upsert note (Proposed — not runtime-tested), scoped to the four application-managed collections:** insert-style `findOneAndUpdate` paths must set `createdAt` at insertion through verified `setDefaultsOnInsert` behavior or an explicit `$setOnInsert` — to be confirmed against the installed Mongoose version at implementation time; existing atomic update payloads (Sections 9, 10.7) are unchanged. All existing timestamp semantics in indexes, sorting, pagination, dashboards, invoices, payment records, and business rules are preserved. **Out of scope for D8A (unchanged):** nested `review.createdAt` and `refunds[].createdAt`. Full design: Sections 3.1, 3.2, 3.3, 3.4, 3.5, 4.1, 6, 7. |
| **D8B** | Concrete types for the four `orders` snapshot fields | **RESOLVED (confirmed types).** `batchTitle` → **String**, `cropName` → **String**, `image` → **String (URL)**, `harvestDate` → **Date** — all **Required**. They are **four separate scalar snapshot fields**, not one nested Mixed object: the requirements grouped them in a single `Mixed` row without specifying individual types (Req), and this decision confirms the concrete types as a **Proposed refinement** (the original requirements wording is unchanged). Values are copied **server-side from the corresponding batch at order creation** and keep their snapshot + immutability semantics after creation (Proposed, unchanged); `batchId` remains the separate ObjectId reference and is not replaced by these snapshots. Full design: Sections 3.4, 6. |
| **D9A** | `crops.name` uniqueness semantics (case) | **RESOLVED — Option B (case-insensitive unique index via collation).** The required unique database index on `crops.name` is kept and given collation `{ locale: 'en', strength: 2 }`: case-only variations are rejected as duplicates — `Himsagar Mango` and `himsagar mango` cannot coexist — while the **original display casing of the stored name is preserved** (never lowercased). Equality queries intended to use this index must pass the matching collation where required; crop lookups by `cropId` need no change (they do not use this index). **Deployed MongoDB collation behavior must be verified during implementation — no runtime behavior has been tested.** **Option C (application-level checking without a database unique index) is rejected**: it contradicts the required unique-index design (Req) and is vulnerable to concurrent-write races. Full design: Sections 3.2, 6, 7.2. |
| **D9B** | Crop-name normalization and validation | **RESOLVED.** Server-side `trim()` before **creating and renaming** a crop; empty or whitespace-only names are rejected; the trimmed value is stored **with its original letter casing intact**; the same normalization and validation applies to both operations. Client-side validation may improve the UX but is **never authoritative** — server-side checks are the enforcement point. Full design: Section 3.2. |
| **D9C** | Uniqueness scope vs `isActive` | **RESOLVED.** Uniqueness applies to **all** crop documents regardless of `isActive`: deactivating a crop does **not** release its name, and **no partial unique index** on `isActive: true` is used. A name can be reused only after the original crop document is legitimately deleted under the existing unused-crop deletion rule (Req: a crop used by any batch cannot be deleted, only deactivated). Full design: Sections 3.2, 7.2. |
| **D9D** | Duplicate crop-name error handling | **RESOLVED.** The database unique index remains the **authoritative** duplicate protection for both **create and rename**; any service-level pre-check exists only to provide a friendlier error and **never replaces the index**; an `E11000` duplicate-key failure is mapped to a clear, appropriate client error on both paths. Check-then-insert / check-then-update as the sole uniqueness protection is **rejected** (race-prone; contradicts the required unique index). **API error-convention gap (documented):** this document defines no global HTTP status/response format for duplicate-name errors — the exact status and body must follow the project's existing API error conventions; if those conventions are not defined, that gap must be documented rather than inventing a new global error format here (API design documents are out of scope for this decision). Full design: Sections 3.2, 6, 7.2. |
| **D10** | Search implementation for `?search=` | **RESOLVED — Option B (case-insensitive `$or` regex, substring matching).** The batch service builds one **server-side MongoDB** query (Req unchanged — never client-side): search runs over **`batches.title` and `batches.cropName`** as an **unanchored, case-insensitive** per-term `$or` group, so **substring** matching applies regardless of the casing of stored text or input — `mango` matches "Himsagar Mango" (no whole-word or prefix-only limitation). **Multiple terms (AND):** the input is trimmed and split on whitespace; **every term must match at least one of the two fields** — each term forms an `$or` group and all groups are combined with **AND** semantics. **Empty query:** if `search` is missing, empty, or whitespace-only, the search condition is **omitted entirely** and all otherwise-filtered batches are returned — category/district filters, price/soonest-harvest sorts, and 9-per-page pagination continue to work normally. **Special characters:** every user-provided term is escaped (`escapeRegExp`) before the regex is built — regex metacharacters are matched **literally** and user input can never alter regex behavior. **Text index removed:** the provisional text index on `title`/`cropName` is **deleted from the §7.3 index list** and **no replacement search index** is introduced — unanchored case-insensitive regex substring searches may require **collection scans**, acceptable at the currently defined seed scale; the indexing/search strategy is revisited if batch volume grows. **Case-insensitive** in both directions (stored text and input). Full design: Section 7.3. |
| **D11** | Orders referencing a deleted batch | **RESOLVED — Option A (deletion allowed with no confirmed orders; explicit aggregation handling).** A batch may be deleted when it has **no confirmed orders**, even if failed or cancelled orders still reference it (Req delete rule unchanged). **No cascade:** orders are **never** cascade-deleted, and the original `orders.batchId` reference is **preserved** even after its batch document is gone. **Display:** order history and order details remain displayable entirely from the immutable order snapshots — `batchTitle`, `cropName`, `image`, `harvestDate` — with no live batch required. **Analytics:** order-based metrics do **not** require the live batch document (order-owned fields and snapshots used where appropriate); batch-specific metrics handle missing/deleted batch references safely — a deleted batch is **never** presented as an existing live batch; and **no order is blanket-excluded from every analytics view** just because its batch reference no longer resolves — aggregation behavior follows **each metric's meaning** and uses available order-owned data where appropriate. No new collections; the five-application-owned-collection rule and all unrelated schema/business rules unchanged. Full design: Sections 5.3, 7.6. |
| **D12** | Write path for account fields | **RESOLVED — Option A with A-i (BetterAuth server API as the exclusive write path).** **Profile updates** go through BetterAuth's server-side **`auth.api.updateUser`** for the editable fields `name`, `image`, `phone`, `district`, `address`, `farmName` (email and role stay read-only — Section 8.1). **Admin verify/unverify:** the **BetterAuth Admin Plugin** is enabled as a **Proposed configuration addition** and its supported server-side verification APIs write `isVerified`. **Single-writer rule:** application code must **never** directly update the mapped BetterAuth `user` collection through Mongoose for these flows — BetterAuth remains the sole write owner. **Validation before the API call (unchanged):** non-empty trimmed name, D7A district membership, D7B phone validation + E.164 normalization, existing role-specific profile rules. **Timestamps:** BetterAuth owns `createdAt` and `updatedAt` (D8A) — application code never sets or updates either. **Version compatibility (implementation verification requirement):** the installed BetterAuth version's support for updating custom `additionalFields` through `updateUser`, and the Admin Plugin's verification APIs, must be verified during implementation — **no direct Mongoose fallback is silently introduced**. **Errors:** BetterAuth API errors map to application client errors under the existing **D9D convention-gap rule** — no new global error format. **Scope:** account **update paths only** — user deletion remains unresolved under **D15**. Five-collection rule unchanged. Full design: Sections 1.3, 2.1, 3.1, 4.1, 8.1, 8.9. |
| **D13** | Relationship between BetterAuth sessions and the app JWT | **RESOLVED — Option A (application JWT + BetterAuth sessions; both coexist).** **Authentication flow (Req):** BetterAuth remains responsible for email/password and Google authentication; **only after** BetterAuth confirms a successful login **server-side** does the application issue **its own JWT** — never trusting client-asserted identity or email — and the two credentials coexist: the **BetterAuth session** is used by BetterAuth-managed authentication and server API operations, the **application JWT** authenticates Express application API routes. BetterAuth's `session` collection is **never** accessed or modified directly through Mongoose (Sections 4.2, 4.5). **Application JWT:** signed with **`JWT_SECRET`** from environment configuration (Req); payload contains the authenticated user's **email** and does **not** embed `role`/`isVerified` as authoritative claims (Proposed); **proposed expiry 15 minutes**; `verifyToken` verifies signature and expiry and sets the authenticated email on `req.user` (Req). Middleware contract preserved: `verifyToken`, `verifyUser`, `verifyOperator`, `verifyAdmin` (Req); role middlewares perform a **fresh database lookup by that email on every protected request** and check the current `role`/`isVerified` (Req) — missing/invalid token → **401**, authenticated but insufficient role/verification → **403** (Req). **Transport (Req):** the client sends the application JWT as **`Authorization: Bearer <token>`** — **no HttpOnly-cookie JWT transport**, and the Bearer contract is never silently replaced with cookie authentication; client-side token handling is a **Proposed** implementation detail (if localStorage is used, its **XSS exposure** and the need for appropriate frontend security controls are documented — localStorage is **never** claimed inherently safe, and no new storage requirement is introduced). **Logout/revocation (Proposed):** logout terminates the BetterAuth session and clears the client's stored application JWT; **no new token-revocation collection or persistent storage** is introduced; an already-issued JWT may remain valid **until expiry** after logout or account deletion if a copy has been retained — the proposed short expiry **bounds** the exposure but does **not** provide immediate server-side revocation (clearly documented limitation). **User deletion and its authentication implications remain under unresolved D15.** **D12 integration (D12 unchanged):** BetterAuth server APIs remain the exclusive write path for profile/verification updates; protected Express profile/verification routes authenticate callers with the application JWT, and before invoking BetterAuth server APIs the server establishes the appropriate valid **BetterAuth session context** — client-supplied email/identity is **never** trusted to select the account being updated; the installed BetterAuth version's supported server-side session/context-forwarding mechanism must be verified during implementation — **no invented APIs, no direct Mongoose fallback writes** (D9D error-mapping rule unchanged). BetterAuth remains sole owner of its auth collections; no new application-owned collections, models, or domain fields; `Authorization: Bearer <token>` and `req.user` email behavior preserved (Req). Full design: Sections 4.1, 4.2, 4.5. |
| **D14** | Storage for the optional **Rating & Review** feature | **RESOLVED — feature confirmed.** Embedded as `orders.review` (one order → zero or one review), chosen to keep the count at exactly 5 collections, enable one atomic eligibility/dedup update, and preserve reviews against batch deletion. Full design: Section 3.6. |
| **D15** | User deletion semantics | **RESOLVED — Option A (no user deletion).** Admin user management is limited to **view/list users, filter users by role, and verify/unverify operators** (Req). Admin **cannot delete users** — **no user DELETE API and no delete UI action**. No hard-delete, soft-delete, anonymization, ban, or disable-user mechanism is introduced. BetterAuth `user`, `session`, `account`, and `verification` ownership remains unchanged; existing batches, orders, payments, reviews, and invoice source data remain **untouched**. Existing batch-deletion rules remain unchanged (**D11**); D12's BetterAuth-only account-update write path remains unchanged; D13's JWT expiry and revocation limitation remains documented and **no new revocation mechanism** is introduced. No fields, collections, models, cascade jobs, or APIs are added. Full design: Sections 3.6.4, 3.7, 4.2, 5.2, 5.3. |
| **D16** | Partial unique index: one `VALID` payment per order | **RESOLVED — Adopt (Proposed integrity safeguard, not an explicit Original Requirements rule).** Enforce **at most one `VALID` payment per order** with a partial unique index on `payments`: `{ orderId: 1 }` with `partialFilterExpression: { status: 'VALID' }` (Sections 7.5, 10.6). Multiple `FAILED`/`CANCELLED` attempt records remain allowed (Req: one order may have several transaction records) and `payments.tranId` remains **non-unique** (**D6** unchanged). A refunded payment remains **`VALID`** and refunds stay embedded in its existing `payments.refunds[]` record (**D4** unchanged); D3's partial unique `stripeEventId` idempotency index is unchanged. A duplicate-VALID insert conflict (`E11000`) must be handled as an **idempotent/already-confirmed outcome** (no duplicate confirmation, no double-decrement, no unhandled server error) — consistent with D3/D9D. "The VALID payment" for a paid order is therefore unambiguous (invoice §3.7 updated; the prior "newest VALID by `createdAt`" fallback removed). Full design: Sections 3.7, 7.5, 10.6. |
| **D17** | Stripe callback URLs vs the Req SSLCommerz checklist | **RESOLVED — Gateway-specific URL placement (Proposed; Original Requirements unchanged).** **SSLCommerz (Req, unchanged):** `success_url`, `fail_url`, `cancel_url` remain **deployed Express server endpoints** (not localhost) per `00` L66/L319. **Stripe (Proposed):** Checkout `success_url`/`cancel_url` are **deployed Next.js frontend routes** for browser return/UX only — **never proof of payment** and never a confirmation/inventory trigger (D3, §8.5/§10.9). The Stripe **webhook endpoint** remains on the **deployed Express server** and is the **authoritative** payment-confirmation mechanism (D3). Webhook signature verification uses the **raw request body** + webhook signing secret from server env (consistent with D3 §10.9). Stripe return/webhook URLs are constructed **server-side from trusted environment configuration**; arbitrary client-supplied URLs are never accepted. No DB/schema/index change. Full design: Sections 8.5, 10.1, 10.8, 10.9. |
| **D18** | Review lifecycle after creation | **RESOLVED — Option A (immutable reviews).** A buyer submits one review per eligible delivered order; once submitted it cannot be edited or deleted by the buyer, and no admin moderation/removal functionality exists. The immutable subdocument design and atomic-write rules are kept. Full design: Section 3.6 (rules 25–31). |
| **D19** | Invoice identity and retention | **RESOLVED - Option A (derived invoice identity).** Invoice numbers are generated as `INV-<tranId>` at render time; PDFs are produced on demand for paid orders. No sequential numbers, no archived PDFs, no new collection, no duplicated order/payment data - the five-collection constraint holds. Full design: Section 3.7. |
| **D20** | Stripe BDT platform currency support | **RESOLVED — Option B (clarified; currency capability only; independent of D21 merchant-country eligibility, resolved separately).** Per Stripe supported-currencies documentation (https://docs.stripe.com/currencies, checked 2026-12-25), **BDT is a supported presentment currency for eligible Stripe users** (verified). **BDT settlement/payout support is NOT verified** by that source and remains **unconfirmed** — presentment support does not establish settlement/payout support. Therefore Stripe may be treated as **BDT-presentment-capable** only where the merchant is separately eligible (D21); **BDT settlement/payout must not be assumed** until separately verified. Existing rules unchanged: `payments.currency` remains `'BDT'` (Req/SSLCommerz; Stripe requests set `currency: 'BDT'` explicitly per D5), major-unit BDT + integer-poisha conversion remains per D5, no DB/schema/index change. Original Requirements unchanged (Req fixes BDT for SSLCommerz only). Full design: Sections 3 (intro), 3.5, 3.7, 10.1, 10.7, 10.8, 10.9. |
| **D21** | Stripe merchant-country eligibility | **RESOLVED — Option B (confirm target country before offering Stripe; no eligibility assumed by default).** Per official Stripe documentation (https://stripe.com/global, https://docs.stripe.com/get-started/account/set-up.md, https://support.stripe.com/questions/requirements-to-open-a-stripe-account-in-another-country; checked 2026-12-25), **Bangladesh is NOT currently listed as a supported Stripe merchant-account country** (absent from Stripe's "Global availability" list of countries/regions where Stripe supports accounts and payment processing). Stripe may be offered **only** when (1) the merchant's account country is confirmed against Stripe's current supported-country list, (2) the merchant has opened and verified an eligible Stripe account in that country, and (3) the merchant satisfies Stripe's applicable local requirements. For an account in another supported country, Stripe's stated requirements are: Stripe support for payment processing there, a **local legal entity registered in that country** (for Stripe business accounts), **tax ID**, **physical mailing address** (not a P.O. box), **phone number**, **government-issued ID**, **working website**, and a **physical (non-virtual) bank account in that country** denominated in a supported transfer currency — subject to Stripe's documented exceptions (Canada USD-denominated bank accounts; most, not all, European countries EUR-denominated bank accounts regardless of bank-account country where the country is supported). After live activation, the business origin country cannot be changed; a different supported country requires a new account. **No Bangladesh merchant onboarding or cross-country workaround is assumed** — neither opening an account in another country without meeting all of Stripe's local requirements, nor Stripe Atlas (US incorporation), nor Treasury/stablecoin accounts is treated as granting payment-processing eligibility. This is strictly separate from **D20** (BDT presentment supported for eligible Stripe users; BDT settlement/payout remains unconfirmed) and from customer location. Original Requirements and the SSLCommerz BDT flow are unchanged; **no DB/schema/index/enum change**. Full design: Sections 3 (intro), 3.5, 3.7, 10.1, 10.7, 10.9. |
| **D22** | SSLCommerz same-ID retry / re-initialization compatibility & same-order retry policy | **RESOLVED — no same-`tran_id` SSLCommerz re-initialization; Stripe allows same-order retry via a new Checkout Session.** Req's immutable order-level `tranId` (D6) is never regenerated or replaced by an attempt-scoped ID, so `payments.tranId` stays equal to the order's `tranId` on every record and across both gateways. **SSLCommerz:** because official SSLCommerz guidance requests a unique `tran_id` per init call and same-ID re-initialization is unverified, a FAILED/CANCELLED SSLCommerz attempt is **not** re-initialized with the same `tran_id`; the buyer creates a **new order** (new D6 `tranId`; order creation never deducts inventory) to retry. **Stripe:** a new Checkout Session may be created for the same `pending`/`unpaid` order with the same `tranId` in `payment_intent_data.metadata`; D16 permits at most one `VALID` payment per order and multiple FAILED/CANCELLED attempts. Full contract: `docs/03-api-design.md` API-11. |
| **D23** | Stripe Checkout Session vs PaymentIntent; authoritative event coverage | **RESOLVED — Stripe-hosted Checkout Session with `payment_intent_data.metadata`; authoritative verification exclusively via `payment_intent.*` webhooks.** Session creation sets `mode: 'payment'`, `currency: 'BDT'`, integer-poisha `unit_amount`, `client_reference_id: tranId`, `payment_intent_data.metadata: { orderId, tran_id, buyerEmail, batchId }`, and server-configured Next.js `success_url`/`cancel_url` (UX only). `payment_intent.succeeded` → `VALID`, `payment_intent.payment_failed` → `FAILED`, `payment_intent.canceled` and `checkout.session.expired` → `CANCELLED` (last only if no payment record exists for the order). `checkout.session.completed`, `checkout.session.async_payment_succeeded`, and `checkout.session.async_payment_failed` are informational only — never drive canonical status or inventory, eliminating Session+PI double-processing. Async payment outcomes are recorded only when their underlying `payment_intent.*` event arrives; no new canonical status is introduced. Storage/transaction rules unchanged (Sections 10.3–10.9); HTTP contract: `docs/03-api-design.md` API-05/API-10. |
| **D24** | Payment expiration, late success and out-of-order payment events | **RESOLVED — init-time 30-minute window (configurable), no new status enum value, Req §9.2 safety path for genuine late success.** A `pending`/`unpaid` order can initiate payment only within `PAYMENT_PENDING_TTL_MINUTES` (documented default 30) of `createdAt`; expiry is evaluated at init time and does **not** mutate existing orders or run a background job. A gateway-confirmed `VALID` payment arriving after that window is still evaluated on its own merits (amount, currency, `tran_id`, `orderId`): if the batch is still `open` and the atomic decrement succeeds, the order confirms normally; if the order/batch is no longer eligible (cancelled, dispatched, delivered, sold out, harvested), the exact Req §9.2 failure path applies — save/keep the `VALID` payment (D16), do **not** deduct inventory, set the order `cancelled`/`refund_pending`, show "sold out, refund pending". Duplicate or late `VALID` after an already-`confirmed`/`paid` order is an idempotent no-op; late `FAILED`/`CANCELLED` never downgrades a `VALID` order or restores inventory. Full contract: `docs/03-api-design.md` §8.6. |
| **D25** | Gateway selection, initialization split and production activation gate | **RESOLVED — `POST /api/orders` creates the order only; `POST /api/payment/init` initializes the server-selected gateway (Stripe only in current scope); Stripe disabled by default.** Gateway choice is **server configuration** (`PAYMENT_GATEWAY` + explicit enable flags), never a client-authoritative field. Stripe is the **only active gateway** in current scope: requirements-specified SSLCommerz sandbox is outside the current Stripe-only scope — there is **no automatic cross-gateway fallback**. Stripe activation is gated by mode: **test mode** requires `PAYMENT_STRIPE_ENABLED=true` plus a valid `sk_test_` key, which selects test mode automatically (no eligibility confirmation required; `PAYMENT_STRIPE_TEST_MODE=true` optionally pins test mode and rejects live keys); **live mode** additionally requires `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED=true` and a valid `sk_live_` key. Missing credentials or unmet live gates fail safely (`503`, no secrets/logged values). No `payments` record is created until a gateway actually captures money. Technical integration readiness is explicitly separate from production merchant eligibility (D20/D21). Full HTTP contract: `docs/03-api-design.md` API-05. |

### Remaining unresolved decisions

**None.** All database-level decisions D1–D25 are resolved. Non-database HTTP contract decisions that remain Open (outside the finalized payment surface) are tracked in `docs/03-api-design.md` §11.

---

*This document is based entirely on `docs/00-original-requirements.md`, with payment-gateway breadth (Stripe) per `docs/01-project-overview.md`, plus the two confirmed optional features (Rating & Review, PDF Invoice — Sections 3.6 and 3.7). Fields and rules marked **Proposed** are design suggestions pending confirmation; nothing marked **Req** may be altered.*
