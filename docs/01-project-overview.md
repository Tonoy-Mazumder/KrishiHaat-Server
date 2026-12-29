# KrishiHaat — Project Overview

> **Documentation series:** 01 — Project Overview
> **Primary source of truth:** [`docs/00-original-requirements.md`](./00-original-requirements.md)

---

## 1. Project Introduction

KrishiHaat is a full-stack, role-based **farm-to-home harvest pre-order platform** built for the Bangladeshi agricultural market. On this platform, verified farmer groups (Operators) publish an upcoming harvest as a **Harvest Batch** — for example, *"Rajshahi Himsagar Mango, 2,000 kg, harvest on 10 June, BDT 120/kg"* — before the crop is actually picked. City buyers browse these open batches, pre-order the number of kilograms they want, and pay online. When the harvest is ready, the Operator dispatches the orders and the buyers receive fresh produce directly from the source.

The platform brings together three participant roles — **User (Buyer)**, **Operator**, and **Admin** — each with a dedicated dashboard and a strictly defined set of permissions. It also includes an **AI assistant powered by Google Gemini** that helps buyers and operators inside the application, and it supports **Stripe as the primary payment gateway** for online payments. SSLCommerz (sandbox) is the requirements-specified option but is outside the current Stripe-only implementation scope.

KrishiHaat is delivered as a production-ready web application with a Next.js frontend, a modular Express API server, and a MongoDB database.

---

## 2. Problem Statement

In Bangladesh, high-value agricultural produce such as mangoes, lychees, aromatic rice, honey, and river fish typically passes through **3 to 4 middlemen** before it reaches a city buyer. This long supply chain causes two symmetrical problems:

- **Farmers receive a low price** for their harvest, because each intermediary takes a margin along the way.
- **Buyers pay more** for produce they cannot trace — they cannot verify where it came from, when it was harvested, or how fresh it is.

Neither party benefits: the farmer has no visibility of real demand before harvesting, and the buyer has no transparency or fairness in pricing.

**KrishiHaat solves this with a pre-order model.** By letting farmers sell the *upcoming* harvest directly to buyers:

- The **farmer knows the demand** in advance (how many kilograms were ordered) and **gets paid before the harvest** is even picked.
- The **buyer gets fresh, traceable produce at a fair price**, straight from the source, with no middlemen in between.

---

## 3. Project Objectives

1. **Connect farmer groups directly with city buyers** — remove the 3–4 middlemen between the farm and the consumer.
2. **Enable demand-driven pre-ordering** — let farmers sell an upcoming harvest before it is picked, so they know demand and receive payment ahead of harvest.
3. **Guarantee fair pricing and traceability** — buyers see the farm, district, harvest date, and price per kilogram for every batch.
4. **Provide secure online payments** — support **Stripe** as the selected payment gateway (production disabled until merchant eligibility is confirmed; SSLCommerz sandbox is requirements-specified but outside the current Stripe-only scope), with every transaction validated on the server before an order is confirmed.
5. **Enforce verified participation** — only Admin-verified Operators may create harvest batches, and only an Admin may manage the crop master data.
6. **Prevent overselling** — the available kilograms of a batch must never drop below zero, even under concurrent payments.
7. **Deliver actionable analytics** — Operator and Admin dashboards present statistics computed with MongoDB aggregation.
8. **Assist users with AI** — integrate Google Gemini for practical in-app help (recommendations, descriptions, tips, price suggestions).
9. **Ship a polished, production-grade application** — responsive UI, role-protected routes, secure credentials, and a fault-free deployment that meets the project's deployment checklist.

---

## 4. Target Users

| Target user | Description |
| --- | --- |
| **City buyers (end consumers)** | Urban buyers across Bangladesh's 64 districts who want fresh, traceable farm produce at a fair price, and who are comfortable pre-ordering and paying online. |
| **Farmer groups and agro-entrepreneurs (Operators)** | Cooperatives and agro-entrepreneurs who want to sell their upcoming harvest directly to buyers, know demand in advance, and get paid before harvest. |
| **Platform administrators (Admin)** | The operators of the platform who maintain the crop master data, verify farmer accounts, monitor all batches and transactions, and review platform analytics. |

---

## 5. User Roles

KrishiHaat is a **role-based** platform. Every account carries exactly one role: `user`, `operator`, or `admin` (the default is `user`). Admin cannot be chosen during registration — on the server, any role other than `user` or `operator` is saved as `user`.

### 5.1 User (Buyer)

| Aspect | Details |
| --- | --- |
| **Primary purpose** | Browse and pre-order harvests. |
| **Responsibilities** | Browses open batches, opens batch details, places pre-orders in kilograms, pays online, tracks order status, reviews payment history, and uses the AI feature. |
| **Dashboard** | `/dashboard/user` with Total Orders, Active Orders, Total Kg Purchased, Total Spent (BDT), plus order and payment history pages. |
| **Permissions** | Sees only their own orders. Can only order from an **open** batch whose harvest date has not passed. Operators and Admins cannot place orders. |

### 5.2 Operator (Farmer group)

| Aspect | Details |
| --- | --- |
| **Primary purpose** | Publish and fulfil harvest batches. |
| **Responsibilities** | Registers with a farm/group name, waits for Admin verification, creates and manages harvest batches, views the buyer list for each batch, updates batch status (Open → Dispatched → Delivered), and cancels a failed batch (e.g. flood or storm). |
| **Dashboard** | `/dashboard/operator` with Total Batches, Open Batches, Total Kg Sold, Total Revenue (valid payments), plus Add Batch, My Batches, and per-batch order views. |
| **Permissions** | Saved as `isVerified: false` on registration; the Admin sets it to `true`. **Only a verified Operator can create batches**, and only from an active crop. An Operator sees only their own batches and those batches' orders, and can only change the status of batches they own. |

### 5.3 Admin

| Aspect | Details |
| --- | --- |
| **Primary purpose** | Govern the platform and monitor its health. |
| **Responsibilities** | Manages the crop list with full CRUD, verifies (and unverifies) Operators, manages users, monitors all batches and transactions, and reviews platform analytics. |
| **Dashboard** | `/dashboard/admin` with Total Users, Total Operators (including how many await verification), Total Batches, Total Revenue, plus an aggregation chart, and pages for crops, users, batches, and transactions. |
| **Permissions** | Full oversight of the platform. Crops used by any batch cannot be deleted — they can only be made inactive. |

### Role summary

| Role | What they do |
| --- | --- |
| **User (Buyer)** | Browses batches, places pre-orders, pays with Stripe (when enabled and eligible), tracks orders, sees payment history, uses the AI feature. |
| **Operator (Farmer group)** | Gets verified, creates and manages harvest batches, sees the buyer list for each batch, updates batch status, cancels a failed batch. |
| **Admin** | Manages crops (CRUD), verifies operators, manages users, monitors all batches and transactions, sees platform analytics. |

---

## 6. Core Features

All features below are drawn from the original requirements document.

### 6.1 Authentication and authorization

- **BetterAuth** with the MongoDB adapter; additional fields: `role` (default `user`), `phone`, `district`, `address`, `farmName`, `isVerified` (default `false`).
- Registration with Full Name, Email, Password, Phone, District (dropdown of 64), and Account Type (User or Operator); Operators additionally provide a Farm/Group Name.
- Password rules: at least 6 characters with one uppercase and one lowercase letter, with inline field errors; success/error toasts on register and login.
- **Google login** (Google users receive role `user`).
- After login, users return to the page they were trying to open, otherwise to their role's dashboard.
- JWT-based role middlewares — `verifyToken`, `verifyUser`, `verifyOperator`, `verifyAdmin` — returning **401** for missing/invalid tokens and **403** for wrong roles.
- Unverified operators can log in, but the dashboard shows a waiting-verification message and **Add Batch stays blocked** until the Admin verifies them.

### 6.2 Crop master data (Admin)

- Full CRUD over the crop list (e.g. Himsagar Mango, Lychee, Chinigura Rice, Sundarbans Honey) with name (unique), category (Fruit, Vegetable, Rice & Grain, Fish, Honey & Dairy, Spice), image, season, description, and an `isActive` flag.
- Inactive crops cannot be used for new batches; a crop used by any batch can only be deactivated, never deleted.

### 6.3 Harvest batch management (Operator)

- Verified Operators create a batch from an active crop with district, harvest date, total kg, price per kg, minimum order, and delivery charge — saved as `status: open` with `availableKg = totalKg`.
- Batch lifecycle: **Open → Dispatched → Delivered**, with **Cancelled** as an alternative path when a harvest fails. `delivered` and `cancelled` are final.
- Batches can be edited only while open (`totalKg` is immutable after creation under the approved Option A inventory policy; `availableKg` decreases only through validated payment deduction, and creating an Order does not reserve or deduct inventory) and deleted only when they have no confirmed orders.
- **Sold Out** state when `availableKg` reaches 0; the batch then cannot be ordered.
- Cancelling a batch turns its confirmed orders into `cancelled` with `paymentStatus: refund_pending`.

### 6.4 Pre-order flow (Buyers)

- Buyers pre-order a whole number of kilograms from an open batch whose harvest date has not passed — at least `minOrderKg` and no more than `availableKg`.
- Order form: read-only Name and Email, plus Phone, Delivery District, Delivery Address, and Quantity (kg) with a live total (`kg × price + delivery charge`).
- The **server always recalculates the total amount** — never trusting a client-sent value — and creates a `pending`/`unpaid` order with a unique `tranId` before starting payment.
- After a validated payment, the order becomes `confirmed`/`paid` and the batch's `availableKg` drops; when nothing is left, the batch shows **Sold Out**.

### 6.5 Payments — Stripe

**Stripe is the supported payment gateway.** Stripe is **disabled by default**; when enabled with valid test credentials it runs in **test mode**, and buyers pay the full amount in BDT when pre-ordering. Live Stripe payments stay disabled until legitimate merchant eligibility is confirmed (`PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED=true`).

Payment lifecycle:

1. The client calls a protected API (e.g. `POST /api/orders` or `POST /api/payment/init`).
2. The server validates the rules, calculates `totalAmount`, saves a pending/unpaid order with a unique `tranId`, and initiates Stripe Checkout when enabled and eligible.
3. The client is redirected to Stripe-hosted Checkout.
4. **Success:** the Stripe webhook verifies against the **raw request body** (amount, `BDT` currency, `tran_id`/`orderId` metadata). Only if VALID: the order becomes confirmed/paid, a `VALID` payment record is saved, `availableKg` is reduced, and the buyer lands on `/payment/success`.
5. **Fail / cancel:** the order becomes failed, a `FAILED` or `CANCELLED` payment record is saved, and the buyer is redirected to `/payment/fail` or `/payment/cancel`.

Every transaction is recorded in the `payments` collection (`VALID`, `FAILED`, or `CANCELLED`) for history and analytics. Amounts sent by the client are never trusted.

### 6.6 Order tracking and fulfilment

- Buyers see only their own orders; Operators see only their own batches and those batches' orders; Admin can monitor everything.
- Order statuses: `pending`, `confirmed`, `dispatched`, `delivered`, `failed`, `cancelled`, with payment statuses `unpaid`, `paid`, `refund_pending`.
- The Operator moves a batch from Open → Dispatched → Delivered, and all of its orders follow automatically.

### 6.7 Dashboards and analytics

- One responsive dashboard layout with a collapsible sidebar, top bar (photo, name, role), and role-specific menus.
- **User dashboard:** Total Orders, Active Orders (confirmed + dispatched), Total Kg Purchased, Total Spent; filterable order table; payment history.
- **Operator dashboard:** verification banner when unverified; Total Batches, Open Batches, Total Kg Sold, Total Revenue; Add Batch, My Batches, and per-batch buyer lists with a summary (total orders, kg sold, kg left, revenue).
- **Admin dashboard:** Total Users, Total Operators (and how many await verification), Total Batches, Total Revenue, plus one aggregation chart (e.g. revenue by category or orders per month).
- Operator and Admin overview numbers are built with **MongoDB aggregation** (`$match`, `$group`, `$sum`).
- Profile page for all roles: update name, photo, phone, district, address (and farm name for Operators); email and role are read-only.

### 6.8 Server-side search, filter, sort, and pagination

- `/batches` supports search by batch title or crop name, filter by category and district, and sort by price (both directions) or soonest harvest — all executed **in MongoDB**, with values kept in URL parameters so a reload preserves results.
- Server-side pagination at **9 batches per page** with Previous/Next and page numbers; the query is built in the batch service (e.g. `GET /api/batches?search=mango&category=Fruit&district=Rajshahi&sort=price-asc`).

### 6.9 AI assistant (Google Gemini)

- Built with the **Google Gemini API**; the API key lives **only in the server `.env`**, the client calls the server API (`POST /api/ai/chat`), and the code lives in `modules/ai`.
- Every feature has a clear system instruction so it stays on topic for KrishiHaat, relevant database data (open batches, crop list) is sent where it makes sense, and the UI includes a loading state plus a friendly error message covering free-tier limits.
- The feature is reachable from the navbar or the right dashboard and is described in the README.
- Candidate ideas from the requirements: **Harvest Assistant chatbot** (buyer), **Batch description writer** (operator), **Storage and recipe tips** (buyer), **Price suggestion** (operator).

### 6.10 UI and platform polish

- Public layout (sticky Navbar + Footer) with brand logo, public links, auth buttons, profile dropdown (name, role badge, dashboard link, logout), active-route highlighting, and a mobile hamburger menu; footer with tagline, quick links, crop categories, contact info, copyright, and social links (new X logo).
- Custom loading states/skeletons, a custom farm-themed 404 page, toasts (sonner / react-hot-toast) for all actions — never browser alerts — friendly empty states, and confirmation modals before delete/cancel.
- Motion (framer-motion) animation at least on the banner and batch cards; responsive grids with equal-size cards on desktop, tablet, and mobile.
- **Seed data:** at least 8 crops, 2 verified operators, 10+ batches (some sold out, dispatched, or delivered), and a few paid orders.

### 6.11 Key business rules

- Only a verified Operator can create a batch, and only from an active crop.
- `totalAmount` is always calculated on the server.
- `availableKg` drops **only after a validated payment**, using one atomic conditional update so it can never go below 0; if the atomic update fails, the order is cancelled with `refund_pending` while the VALID payment record is kept.
- A batch can be edited only while open; `totalKg` is immutable after creation (any PATCH containing `totalKg` is rejected with 400), and `availableKg` changes only via the documented atomic conditional payment deduction (no restock or manual adjustment policy is defined yet); a batch can be deleted only if it has no confirmed orders.
- Users are always filtered by the email taken from the JWT — never from the URL or body.

---

## 7. Technology Stack

| Area | Technology |
| --- | --- |
| **Frontend** | Next.js (App Router), Hero UI / Daisy UI / shadcn/ui, TypeScript / JavaScript, Motion (framer-motion) |
| **Auth** | BetterAuth, MongoDB Adapter, JWT with role-based auth (`verifyToken`, `verifyUser`, `verifyOperator`, `verifyAdmin`) |
| **Backend** | Node.js, Express.js (modular — feature-based modules: `modules/crop`, `modules/batch`, `modules/order`, `modules/payment`, `modules/ai`, each with its own route, controller, service, and Mongoose model) |
| **Database** | MongoDB with Mongoose — 5 collections (`users`, `crops`, `batches`, `orders`, `payments`), plus BetterAuth's automatic `user`, `session`, `account`, and `verification` collections |
| **Payment** | **Stripe** (primary; production disabled until merchant eligibility is confirmed) — SSLCommerz (sandbox) is requirements-specified but outside the current scope |
| **AI** | Google Gemini API (key stored server-side only, in the Express `.env`) |
| **Image hosting** | ImgBB or any image host for profile/crop/batch images |
| **Configuration** | Frontend keys in `.env.local`; MongoDB, BetterAuth, JWT, Stripe (test/live), and Gemini credentials in server `.env` — never committed |

---

## 8. Project Scope

### 8.1 In scope

- **Public website:** Home (hero, open batches, "How it Works", one custom section), Harvest Batches listing, Batch Details, About / How it works, Login / Register, payment result pages, and a custom 404.
- **Role-based dashboards:** User, Operator, and Admin dashboards plus the shared Profile page, all route-protected (logged-out users go to `/login`; wrong-role access shows a Forbidden page or the user's own dashboard).
- **Complete commerce workflow:** crop master data → operator verification → batch creation → pre-order → validated payment → fulfilment (Open → Dispatched → Delivered) or cancellation with refund-pending handling.
- **Stripe as the selected gateway** (production activation disabled by default pending legitimate merchant eligibility); SSLCommerz (sandbox) is outside the current scope and not enabled automatically.
- **AI integration:** at least one Google Gemini feature, server-keyed, with system instructions, real data, and proper UI states.
- **Challenge features (all 4 required):** server-side search/filter/sort, JWT verification and role middlewares, server-side pagination (9 per page), and atomic no-overselling inventory updates.
- **Platform quality:** seed data, loading states, toasts, empty states, confirmation modals, responsive design, and a unique visual identity.
- **Deployment:** production server with no CORS/404/504 errors, stable reloads on every route, trusted origins configured, and the Stripe webhook endpoint on the deployed Express server.
- **Optional features (choose 2–5):** rating and review after delivery, a second Gemini feature or AI image generation, downloadable PDF invoice, Bangla/English toggle, dark/light mode.

### 8.2 Out of scope / explicit boundaries

- **No copying of third-party designs.** The design inspiration sites (Chaldal, Khaas Food, LocalHarvest, ThemeForest organic farm templates) are for ideas only — the design must be original.
- **No self-service Admin accounts.** Admin cannot be chosen at registration; any role other than `user`/`operator` is saved as `user` on the server.
- **No client-authoritative money or stock.** Amounts and inventory changes are computed and validated exclusively on the server; a client-sent amount is never trusted.
- **No client-side list processing.** Search, filter, and sort for batches run in MongoDB, not with `.filter()` in the browser.
- **No destructive operations on referenced data.** Crops used by batches cannot be deleted (only deactivated); batches with confirmed orders cannot be deleted; `delivered` and `cancelled` batch statuses are final.
- **No ordering outside the rules.** No orders from non-open batches, expired harvest dates, unverified operators' batches, or quantities outside `minOrderKg`–`availableKg`.
- **Optional features are not required** for a complete submission — only 2–5 of them are expected, and they carry no marks.

---

## 9. High-Level System Overview

KrishiHaat follows a classic three-tier architecture with external service integrations: a **Next.js client** talks to a **modular Express API server** over REST with JWT bearer tokens; the server persists data in **MongoDB** and integrates with **payment gateways**, **BetterAuth**, and the **Google Gemini API**.

```mermaid
flowchart TB
    U["Users: Buyer, Operator, Admin"] -->|Browser| C["Next.js client (App Router)<br/>Public pages + role dashboards"]
    C -->|REST API + JWT Bearer| S["Express API server<br/>modules: crop · batch · order · payment · ai<br/>route → controller → service → model"]
    S --> M[("MongoDB<br/>users · crops · batches · orders · payments<br/>+ BetterAuth collections")]
    S --> P["Payment gateway<br/>Stripe Checkout (gated, disabled by default)"]
    S --> G["Google Gemini API<br/>(key kept server-side)"]
    S --> B["BetterAuth<br/>(MongoDB adapter, Google login)"]
    P -->|Redirect + server callbacks| C
```

### 9.1 Components

| Component | Responsibility |
| --- | --- |
| **Next.js client (App Router)** | Public pages (Home, Batches, Details, About, auth, payment results) and role-specific dashboards; sends `Authorization: Bearer <token>`; redirects buyers to the payment gateway and handles the return pages. |
| **Express API server** | Feature-based modules (`modules/crop`, `modules/batch`, `modules/order`, `modules/payment`, `modules/ai`), each with its own route, controller, service, and Mongoose model; enforces JWT role middlewares and all business rules. |
| **MongoDB** | Exactly **5 domain collections** — `users`, `crops`, `batches`, `orders`, `payments` — plus BetterAuth's automatic `user`, `session`, `account`, and `verification` collections (not counted among the 5). Aggregation pipelines power dashboard statistics. |
| **BetterAuth + JWT** | Registration/login (email/password and Google), role storage with `additionalFields`, and JWT verification/role middlewares (401 for bad tokens, 403 for wrong roles). |
| **Payment** | Stripe (primary; production disabled until merchant eligibility is confirmed) — SSLCommerz (sandbox) is requirements-specified but outside the current scope |
| **Google Gemini** | In-app AI assistance behind `POST /api/ai/...`, with system instructions and real database data; the key never reaches the client. |

### 9.2 Core workflow

1. A user registers as a **User (Buyer)** or **Operator (Farmer group)**. An operator is saved with `isVerified: false`.
2. The **Admin** creates the Crop list (master data), e.g. Himsagar Mango, Lychee, Chinigura Rice, Sundarbans Honey.
3. The **Admin verifies** the operator (`isVerified: true`). Only verified operators can post batches.
4. A verified **Operator creates a Harvest Batch** for one crop with district, harvest date, total kg, price per kg, minimum order, and delivery charge — saved as `open` with `availableKg = totalKg`.
5. **Buyers browse open batches**, open the details page, pre-order N kg, and initiate payment with Stripe Checkout (which must be configured/enabled; there is no automatic fallback — init returns `503` when unavailable).
6. After a **validated payment**, the order is confirmed and the batch's available kg goes down (atomic decrement — never below 0). When nothing is left, the batch shows **Sold Out**.
7. The **Operator moves the batch** Open → Dispatched → Delivered, and all of its orders follow. If the harvest fails (flood, storm), the Operator cancels the batch and all its paid orders become **Refund Pending**.
8. **Operator and Admin dashboards** show statistics built with MongoDB aggregation.

### 9.3 Data flow summary

| Collection | Created / updated by | Purpose |
| --- | --- | --- |
| `users` | Register, Update Profile, Admin | Every account, its role and profile; operators also have a farm name and verified flag. |
| `crops` | Admin (full CRUD) | Master list of crops that batches are created from. |
| `batches` | Verified Operator | One upcoming harvest of one crop, with kg capacity and price. |
| `orders` | User; status follows the batch | A buyer's pre-order of N kg from one batch. |
| `payments` | Payment flow (Stripe; SSLCommerz historical only) | Every transaction record (valid, failed, or cancelled). |

**Relationships:** one crop has many batches → one batch has many orders → one order has one or more payment records; one operator has many batches; one buyer has many orders.

---

*This overview is based entirely on `docs/00-original-requirements.md`. Any feature or rule not present in that document is intentionally excluded.*
