# KrishiHaat: Project Requirements

Farm-to-Home Harvest Pre-Order Platform

## Project overview

KrishiHaat is a full-stack, role-based platform where verified farmer groups sell an upcoming harvest directly to city buyers before it is picked.

- An **Operator** (farmer cooperative or agro-entrepreneur) posts a Harvest Batch, such as “Rajshahi Himsagar Mango, 2,000 kg, harvest on 10 June, BDT 120/kg”.
- **Buyers** pre-order the number of kg they want and pay online with SSLCommerz.
- The **Admin** manages the crop list, verifies operators and watches the platform’s analytics.
- An **AI feature** powered by Google Gemini helps buyers or operators inside the app.

### Why build it

In Bangladesh, mangoes, lychees, aromatic rice, honey and river fish pass through 3 to 4 middlemen before they reach a city buyer. Farmers get a low price, and buyers pay more for produce they can’t trace. With pre-orders, the farmer knows the demand and gets paid before harvest, and the buyer gets fresh produce at a fair price straight from the source.

### How the system works

1. A user registers as a User (Buyer) or an Operator (Farmer group). An operator must be verified by the Admin before posting batches.
2. The Admin creates the Crop list (master data), for example Himsagar Mango, Lychee, Chinigura Rice, Sundarbans Honey.
3. A verified Operator creates a Harvest Batch for one crop, with the district, harvest date, total kg, price per kg, minimum order and delivery charge.
4. Buyers browse open batches, open the details page, pre-order N kg and pay with SSLCommerz.
5. After a validated payment, the order is confirmed and the batch’s available kg goes down. When nothing is left, the batch shows **Sold Out**.
6. The Operator moves the batch from Open → Dispatched → Delivered, and all of its orders follow. If the harvest fails (flood, storm), the Operator can cancel the batch, and all its paid orders become Refund Pending.
7. Operator and Admin dashboards show statistics built with MongoDB aggregation.

### Stakeholders

| Role | What they do |
| --- | --- |
| User (Buyer) | Browses batches, places pre-orders, pays with SSLCommerz, tracks orders, sees payment history, uses the AI feature |
| Operator (Farmer group) | Gets verified, creates and manages harvest batches, sees the buyer list for each batch, updates batch status, cancels a failed batch |
| Admin | Manages crops (CRUD), verifies operators, manages users, monitors all batches and transactions, sees platform analytics |

### Design inspiration

- [Chaldal](https://chaldal.com/): grocery delivery, Bangladesh
- [Khaas Food](https://www.khaasfood.com/): traceable produce, Bangladesh
- [LocalHarvest](https://www.localharvest.org/): Farmigo / Local Harvest style pre-order sites
- [ThemeForest organic farm templates](https://themeforest.net/search/organic%20farm)

Use these only for design ideas. Do not copy any website. Your design must be your own.

## Rules for full marks

**Missing any of these can cost all marks.**

- At least **20 meaningful commits** on the client and **12** on the server, with descriptive messages.
- A README.md with project name, purpose, live URL, admin credentials, key features and npm packages used.
- Frontend configuration keys secured in `.env.local`.
- MongoDB, BetterAuth, JWT, SSLCommerz and Gemini credentials secured in `.env`. The Gemini API key stays on the server only.
- The server follows the Module 57 modular pattern: feature-based modules (modules/crop, modules/batch, modules/order, modules/payment, modules/ai), each with its own route, controller, service and Mongoose model.
- A design that encourages recruiters: pleasing color contrast, proper alignment and spacing, and no “gobindo” design.
- A project similar to any module, conceptual or assignment project gets 0 and may miss upcoming rewards.

### Deployment checklist

A faulty deployment gets 0 and may miss upcoming rewards.

- The production server works with no CORS, 404 or 504 errors.
- The live link loads without errors.
- Reloading any route does not throw an error.
- A logged-in user is **not** redirected to Login when reloading a private route.
- The production domain is added to BetterAuth trusted origins and the server’s CORS allowed origins.
- SSLCommerz `success_url`, `fail_url` and `cancel_url` point to the deployed server, not localhost.

## Database design

Read this before writing any code. KrishiHaat uses exactly **5 MongoDB collections** for its own data: users, crops, batches, orders, payments. Create a Mongoose model for each inside its module.

**BetterAuth note:** its MongoDB adapter stores users in its own `user` collection and also creates `session`, `account` and `verification` automatically. Treat `user` as the users collection and add extra fields with `additionalFields`. The auto-created auth collections are not counted in the 5.

| Collection | Created / updated by | Purpose |
| --- | --- | --- |
| users | Register, Update Profile, Admin | Every account, its role and profile; operators also have a farm name and verified flag |
| crops | Admin (full CRUD) | Master list of crops that batches are created from |
| batches | Verified Operator | One upcoming harvest of one crop, with kg capacity and price |
| orders | User; status follows the batch | A buyer’s pre-order of N kg from one batch |
| payments | SSLCommerz payment flow | Every transaction record (valid, failed or cancelled) |

### users

| Field | Type | Description |
| --- | --- | --- |
| \_id | ObjectId | Auto generated |
| name, email, image | String | Basic profile (image uploaded via ImgBB or any image host) |
| role | String | user, operator or admin (default user) |
| phone | String | Contact number |
| district | String | One of the 64 districts of Bangladesh |
| address | String | Delivery address (users) or farm address (operators) |
| farmName | String | Operators only, e.g. “Barind Mango Growers” |
| isVerified | Boolean | Operators only; false on register, set to true by Admin |
| createdAt | Date | Account creation time |

### crops

| Field | Type | Description |
| --- | --- | --- |
| \_id | ObjectId | Auto generated |
| name | String | Unique, e.g. “Himsagar Mango” |
| category | String | Fruit, Vegetable, Rice & Grain, Fish, Honey & Dairy or Spice |
| image | String | Crop image URL |
| season | String | e.g. “May to July” |
| description | String | Short description |
| isActive | Boolean | Inactive crops can’t be used for new batches (default true) |
| createdAt | Date | Creation time |

### batches

| Field | Type | Description |
| --- | --- | --- |
| \_id | ObjectId | Auto generated |
| cropId | ObjectId | Reference to crops |
| cropName, category | String | Copied from the crop |
| title | String | e.g. “Rajshahi Himsagar Mango, early harvest” |
| description | String | Farm, quality and packing details |
| image | String | Batch image URL |
| district | String | Where it is grown |
| harvestDate | Date | Expected harvest date; orders close on this date |
| totalKg | Number | Total kg offered |
| availableKg | Number | Starts equal to totalKg; drops only after each validated payment via one atomic conditional update; creating an Order does not reserve or deduct inventory (approved Option A inventory policy) |
| pricePerKg | Number | Price in BDT |
| minOrderKg | Number | Smallest order allowed, e.g. 5 |
| deliveryCharge | Number | Flat delivery charge per order (BDT) |
| status | String | open, dispatched, delivered or cancelled (default open) |
| operatorName, operatorEmail, farmName | String | Copied from the logged-in operator |
| createdAt | Date | Creation time |

### orders

| Field | Type | Description |
| --- | --- | --- |
| \_id | ObjectId | Auto generated |
| batchId | ObjectId | Reference to batches |
| batchTitle, cropName, image, harvestDate | Mixed | Copied from the batch |
| operatorEmail, farmName | String | Copied from the batch |
| buyerName, buyerEmail | String | From the logged-in user |
| buyerPhone, deliveryAddress, deliveryDistrict | String | From the order form |
| quantityKg | Number | Kg ordered |
| pricePerKg, deliveryCharge | Number | Copied from the batch at order time |
| totalAmount | Number | quantityKg × pricePerKg + deliveryCharge, calculated on the server |
| status | String | pending, confirmed, dispatched, delivered, failed or cancelled (default pending) |
| paymentStatus | String | unpaid, paid or refund\_pending (default unpaid) |
| tranId | String | Unique transaction ID sent to SSLCommerz |
| createdAt | Date | Order time |

### payments

| Field | Type | Description |
| --- | --- | --- |
| \_id | ObjectId | Auto generated |
| orderId, batchId | ObjectId | The paid order and its batch |
| tranId | String | Same as the order’s tranId |
| valId | String | SSLCommerz validation ID (valid payments only) |
| amount | Number | Amount in BDT |
| currency | String | BDT |
| status | String | VALID, FAILED or CANCELLED |
| cardType | String | Payment method returned by SSLCommerz (e.g. bKash, VISA) |
| buyerEmail, operatorEmail, cropName | String | Copied for history and analytics |
| createdAt | Date | Transaction time |

### Relationships

- **crops → batches:** one crop has many batches (`batches.cropId`).
- **operator → batches:** one operator has many batches (`batches.operatorEmail`).
- **batches → orders:** one batch has many orders (`orders.batchId`).
- **buyer → orders:** one buyer has many orders (`orders.buyerEmail`).
- **orders → payments:** one order has one or more transaction records (a failed try, then a valid one), linked by `payments.orderId` and `tranId`.

## Workflow and business rules

### Step-by-step workflow

1. **Register:** as user or operator. An operator is saved with `isVerified: false`.
2. **Master data:** the Admin creates crops.
3. **Verification:** the Admin sets `isVerified: true`. Only verified operators can create batches.
4. **Batch:** the operator creates a batch from an active crop, saved with `status: open` and `availableKg = totalKg`.
5. **Pre-order:** a buyer orders N kg from an open batch. The server checks the rules, calculates totalAmount, saves the order as pending / unpaid with a unique tranId and starts the SSLCommerz payment.
6. **Payment:** on success the server validates with SSLCommerz. If valid, the order becomes confirmed / paid, a VALID record is saved and availableKg drops by quantityKg. On fail or cancel, the order becomes failed and a FAILED / CANCELLED record is saved.
7. **Fulfilment:** the operator moves the batch to dispatched, then delivered; confirmed orders follow. Cancelling an open batch makes its confirmed orders cancelled with `paymentStatus: refund_pending`.

### Batch status rules

Only the operator who owns the batch can change its status.

| From | To | Effect on orders |
| --- | --- | --- |
| open | dispatched | Confirmed → dispatched |
| open | cancelled | Confirmed → cancelled, paymentStatus → refund\_pending |
| dispatched | delivered | Dispatched → delivered |

`delivered` and `cancelled` are final. No other change is allowed.

### Business rules

- Only a verified operator can create a batch, and only from an active crop.
- A buyer can order only from an open batch whose harvestDate has not passed.
- quantityKg must be a whole number, at least minOrderKg and no more than availableKg.
- totalAmount is always calculated on the server, never taken from the client.
- availableKg drops only after a validated payment. At 0 the batch shows Sold Out and can’t be ordered.
- A batch can be edited only while open, and `totalKg` is immutable after creation (approved Option A inventory policy: any edit containing `totalKg` is rejected; `availableKg` drops only after a validated payment, with no restock or manual adjustment policy defined yet). It can be deleted only if it has no confirmed orders.
- A crop used by any batch can’t be deleted, only made inactive.
- Buyers see only their own orders. Operators see only their own batches and those batches’ orders.

## Main part (50 marks)

Covers everything from layout through UI design.

### Navbar and footer

- **Logo and brand name:** KrishiHaat with a leaf or basket icon, same style and size on every page.
- **Public links:** Home (/), Harvest Batches (/batches), AI Assistant (if it has a page), About (/about).
- **Logged out:** Login and Register buttons.
- **Logged in:** profile image opening a dropdown with name, role badge, Dashboard link (role-specific) and Logout.
- Sticky navbar, highlighted active route, hamburger menu on mobile.
- **Footer:** logo and tagline, quick links, crop categories, contact info (email, phone, address), copyright year and social links (use the new X logo).

### Pages and access

Public pages use the main layout (Navbar + page + Footer). Dashboard pages use a separate layout (sidebar + top bar).

| Page | Route | Access |
| --- | --- | --- |
| Home | / | Public |
| Harvest Batches | /batches | Public |
| Batch Details | /batches/\[id\] | Public (ordering needs User login) |
| About / How it works | /about | Public |
| Login / Register | /login, /register | Public (logged-in users go to dashboard) |
| Payment result | /payment/success, /payment/fail, /payment/cancel | User |
| User Dashboard | /dashboard/user, /orders, /payments | User |
| Operator Dashboard | /dashboard/operator, /add-batch, /my-batches, /my-batches/\[id\] | Operator |
| Admin Dashboard | /dashboard/admin, /crops, /users, /batches, /transactions | Admin |
| Profile | /dashboard/profile | All logged-in users |
| Not Found | any unknown route | Public |

Protect every dashboard route. Logged-out users go to /login. A user opening another role’s route goes to their own dashboard or sees a Forbidden page.

### Authentication

- **Setup:** BetterAuth with the MongoDB adapter. Additional fields: role (default user), phone, district, address, farmName, isVerified (default false).
- **Register fields:** Full Name, Email, Password, Phone, District (dropdown of 64), Account Type (User or Operator). Operators also need Farm / Group Name.
- Admin can’t be chosen. On the server, save any role other than user or operator as user.
- **Password:** at least 6 characters, one uppercase and one lowercase letter; show errors under the field.
- Success toast then redirect to dashboard; error toast on failure (e.g. email already exists).
- **Login:** email and password with validation and error toast, plus Google login (Google users get role user).
- After login, return to the page the user was trying to open, otherwise their dashboard.
- **Unverified operators** can log in, but the dashboard shows: “Your account is waiting for admin verification. You can create batches after you are verified.” Add Batch is blocked until verified.

### Home page

- **Hero:** headline about buying straight from the farm (e.g. “Pre-order This Season’s Harvest, Straight From the Farmer”), short subtitle, buttons **Browse Harvests** (/batches) and **Sell Your Harvest** (/register).
- **Animation:** Motion (framer-motion), at least on the banner and batch cards.
- **Open Harvest Batches:** the 6 latest open batches with availableKg > 0. Equal-size cards showing image, title, crop, district, harvest date, price per kg, available kg, farm name and View Details.
- **How KrishiHaat Works:** Choose a Harvest → Pre-order in kg → Pay Securely → Get It Delivered After Harvest.
- **One section of your own design:** e.g. Crops in Season, Top Districts, Why Buy From Farmers or Buyer Testimonials. Static data is fine if it looks professional and fits the theme.

### Harvest batches and details

- **/batches:** all open batches in a grid (3 / 2 / 1 columns on desktop / tablet / mobile), same card as Home. Sold Out badge and disabled order button at 0 kg. Friendly empty state.
- **/batches/\[id\]:** large image, title, crop and category, description, district, harvest date, price, minimum order, delivery charge, available of total kg (progress bar is a nice touch), operator summary (farm, operator, district). Missing batch shows Not Found.

### Pre-order flow (users only)

- Logged-out users go to /login, then return to the batch.
- Operators and Admins see the button hidden or disabled: “Only buyers can place orders.”
- Sold out, not open or past harvest date: disabled with the reason.
- **Form:** Name and Email (read-only), Phone, Delivery District, Delivery Address, Quantity (kg), with a live total: kg × price + delivery charge.
- Validate quantity on client and server.
- The server recalculates the total, creates a pending / unpaid order with a unique tranId and starts payment.

## Dashboards

One responsive layout with a collapsible sidebar, a top bar (photo, name, role) and a link to Home. The menu changes by role. Operator and Admin overview numbers must use MongoDB aggregation (`$match`, `$group`, `$sum`), per Module 60.

### User

| Route | Contents |
| --- | --- |
| /dashboard/user | Stats: Total Orders, Active Orders (confirmed + dispatched), Total Kg Purchased, Total Spent (BDT) |
| /dashboard/user/orders | Table (cards on mobile): image, batch, farm, kg, total, harvest date, order and payment badges. Filter: All, Confirmed, Dispatched, Delivered, Cancelled, Failed |
| /dashboard/user/payments | Batch / crop, amount, transaction ID, method, status, date |

### Operator

| Route | Contents |
| --- | --- |
| /dashboard/operator | Verification banner if unverified. Stats: Total Batches, Open Batches, Total Kg Sold, Total Revenue (valid payments) |
| /add-batch | Verified only. Form: active crop, title, description, image, district, future harvest date, total kg, price, minimum order, delivery charge (all numbers positive). Operator details read-only from session |
| /my-batches | Image, title, crop, harvest date, sold / total kg, price, status; actions below |
| /my-batches/\[id\] | Buyer name, phone, district, address, kg, amount, order and payment status. Summary: total orders, kg sold, kg left, revenue |

**My Batches actions**

- **Edit:** only while open, pre-filled; `totalKg` is immutable/read-only after creation (approved Option A), and `availableKg` cannot be edited directly.
- **Delete:** only with no confirmed orders, with a confirmation modal.
- **Status:** Mark Dispatched, Mark Delivered, Cancel Batch (modal warns paid orders become Refund Pending).
- **View Orders:** opens the batch’s order list.

### Admin

| Route | Contents |
| --- | --- |
| /dashboard/admin | Stats: Total Users, Total Operators (and how many await verification), Total Batches, Total Revenue. One aggregation chart (e.g. revenue by category or orders per month) |
| /crops | Image, name, category, season, status. Add, edit, activate / deactivate, delete (only if unused, else error toast) |
| /users | Photo, name, email, role, district, joined date, verification. Filter by role; verify / unverify operators |
| /batches | Read-only: operator, crop, harvest date, sold / total kg, status; status filter |
| /transactions | Transaction ID, buyer, operator, crop, amount, method, status, date; status filter and total valid revenue |

### Profile (all roles)

At /dashboard/profile, users can update name, photo, phone, district and address (plus farm name for operators). Email and role are read-only. The new name and photo appear in the navbar and top bar without logging out.

## SSLCommerz payment

Use **sandbox mode** (Module 59). Buyers pay the full amount in BDT when pre-ordering.

1. The client calls a protected API, e.g. `POST /api/orders` or `POST /api/payment/init`.
2. The server checks the rules, calculates totalAmount, saves a pending / unpaid order with a unique tranId and calls the SSLCommerz init API with `total_amount`, `currency: BDT`, `tran_id`, buyer details and the three callback URLs on your server.
3. The server returns `GatewayPageURL`; the client redirects the buyer.
4. **Success:** validate with the Validation API using `val_id` and check amount and tran\_id. Only if VALID: mark the order confirmed / paid, save a VALID payment, reduce availableKg and redirect to /payment/success.
5. **Fail / cancel:** mark the order failed, save a FAILED or CANCELLED payment and redirect to /payment/fail or /payment/cancel.

**Client pages**

- **/payment/success:** batch, kg, amount, transaction ID and a button to My Orders.
- **/payment/fail and /payment/cancel:** say nothing was charged, with a button back to the batch.

Test with sandbox cards or mobile banking numbers. Never trust an amount sent by the client.

## AI integration (must)

Build any useful AI feature with the **Google Gemini API** (Module 61). Every feature needs:

- **Server side:** key only in the Express `.env`; the client calls your API (`POST /api/ai/...`). Code lives in modules/ai.
- **Instructions:** a clear system instruction so it acts for KrishiHaat and stays on topic.
- **Real data:** send relevant database data (e.g. open batches, crop list) where it makes sense.
- **UI:** loading state and friendly error message, including free-tier limits.
- **Placement:** reachable from the navbar or the right dashboard; described in the README.

| Idea | For | What it does |
| --- | --- | --- |
| Harvest Assistant chatbot | Buyer | Answers requests like “10 kg of good mango in Dhaka this month” and recommends open batches |
| Batch description writer | Operator | Writes a description from keywords on Add Batch |
| Storage and recipe tips | Buyer | Tips and simple recipes on the batch page |
| Price suggestion | Operator | Suggests a fair price from crop, season and open batches |

## Additional and UI requirements

### Additional

- Custom loading state or skeleton (loading.tsx or spinner) on public and dashboard routes.
- Custom 404 (not-found.tsx) with a farm-themed illustration and Back to Home button.
- Toasts (sonner / react-hot-toast) for register, login, logout, create / update / delete, status changes, payments and errors. No browser alerts.
- Friendly empty states, and a confirmation modal before deleting or cancelling.
- **Seed data:** at least 8 crops, 2 verified operators, 10+ batches (some sold out, dispatched or delivered) and a few paid orders.

### UI design

- A unique design, unlike your earlier projects or module examples.
- Consistent main headings, buttons (as on Home) and logo.
- Readable, balanced paragraphs with good spacing and alignment.
- Grid layouts with uniform image sizes; equal-height, equal-width cards.
- New X logo instead of the Twitter bird.
- Responsive on mobile, tablet and desktop.

### Dashboard UI

- Full-width, responsive, consistent color theme.
- Stats cards and one chart (Admin overview).
- User profile section.
- Consistent status badge colors across dashboards.

### Resources

- [Uiverse](https://uiverse.io/)
- [DevMeetsDevs](https://devmeetsdevs.com/)
- [Free website design resources](https://bootcamp.uxdesign.cc/free-images-and-resources-collection-for-website-c77f2fc46ce5)
- [ThemeForest](https://themeforest.net/)
- [CodeCanyon](https://codecanyon.net/)

## Challenge part (10 marks)

Complete all 4.

### 1. Server-side search, filter and sort

- On /batches: search by batch title or crop name, filter by category and district, sort by price (both ways) or soonest harvest.
- All runs in MongoDB, not `.filter()` on the client.
- Keep values in URL params (`useSearchParams` + `router.push`) so reload keeps results.
- Build the query in the batch service.

```
GET /api/batches?search=mango&category=Fruit&district=Rajshahi&sort=price-asc
```

### 2. Token verification and role middlewares

As in Module 62: get the JWT after login and send it as `Authorization: Bearer <token>`. Create `verifyToken`, `verifyUser`, `verifyOperator` and `verifyAdmin`.

- No or invalid token → **401**; wrong role → **403**.
- `verifyToken` puts the user’s email on `req.user`.
- Role middlewares look up the user by that email and check role (and isVerified for batch create / update).
- Always filter by the email from the token, never one from the URL or body.

| API | Middlewares |
| --- | --- |
| POST /api/orders, GET /api/orders/my, GET /api/payments/my, POST /api/ai/... (buyer features) | verifyToken, verifyUser |
| POST /api/batches, PATCH and DELETE /api/batches/:id, PATCH /api/batches/:id/status, GET /api/batches/:id/orders, GET /api/operator/stats | verifyToken, verifyOperator |
| POST / PATCH / DELETE /api/crops, GET /api/admin/users, PATCH /api/admin/users/:id/verify, GET /api/admin/batches, GET /api/admin/payments, GET /api/admin/stats | verifyToken, verifyAdmin |
| GET /api/batches, GET /api/batches/:id, GET /api/crops | Public |

### 3. Server-side pagination

9 batches per page with Previous / Next and page numbers. The backend reads `page` and `limit` and returns the page plus total count. Reset to page 1 when search, filter or sort changes.

```js
const page = Math.max(1, Number(req.query.page) || 1);
const limit = Number(req.query.limit) || 9;
const [batches, total] = await Promise.all([
  Batch.find(query).sort(sortBy).skip((page - 1) * limit).limit(limit),
  Batch.countDocuments(query),
]);
res.send({ batches, total, page, totalPages: Math.ceil(total / limit) });
```

### 4. No overselling

availableKg must never go below 0, even if two buyers pay for the last kg at once. After validating payment, use one atomic conditional update:

```js
const updated = await Batch.findOneAndUpdate(
  { _id: order.batchId, status: 'open', availableKg: { $gte: order.quantityKg } },
  { $inc: { availableKg: -order.quantityKg } },
  { new: true }
);
```

- If `updated` is null, set the order to cancelled / refund\_pending, keep the VALID payment record and redirect to the success page with a “sold out, refund pending” message.
- Never read availableKg, subtract in JavaScript and save it back.

## Optional features and submission

### Optional (pick 2 to 5)

No marks, but they stand out to recruiters.

- Rating and review (1–5 stars) after delivery; show the farm’s average on batch cards.
- A second Gemini feature, or AI image generation for a batch banner.
- Downloadable PDF invoice for paid orders.
- Bangla / English toggle on main public pages.
- Dark / light mode for site and dashboard.

### Tech stack

| Area | Technology |
| --- | --- |
| Frontend | Next.js (App Router), Hero UI / Daisy UI / shadcn/ui, TypeScript / JavaScript, Motion |
| Auth | BetterAuth, MongoDB Adapter, JWT with role-based auth |
| Backend | Node.js, Express.js (modular), MongoDB with Mongoose, TypeScript / JavaScript |
| Payment | SSLCommerz (sandbox) |
| AI | Google Gemini API |
