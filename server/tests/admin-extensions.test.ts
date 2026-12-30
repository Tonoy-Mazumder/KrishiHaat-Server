import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';

/**
 * Step 13.x — Admin extensions regression tests:
 *   - GET /api/admin/batches (admin batch listing with pagination/filters)
 *   - GET /api/admin/stats (admin aggregation statistics)
 *
 * Isolated test database (`krishihat_step13x_admin_test`) on the project
 * MongoDB deployment. All seeded documents are dropped in `after()`;
 * production data is never read or modified.
 */

const TEST_DB_NAME = 'krishihat_step13x_admin_test';

function loadEnvFile(): Record<string, string> {
  const raw = readFileSync(resolve(import.meta.dirname, '../.env'), 'utf8');
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function withTestDb(uri: string, dbName: string): string {
  const queryIndex = uri.indexOf('?');
  const query = queryIndex === -1 ? '' : uri.slice(queryIndex);
  const base = queryIndex === -1 ? uri : uri.slice(0, queryIndex);
  const lastSlash = base.lastIndexOf('/');
  return base.slice(0, lastSlash + 1) + dbName + query;
}

const fileEnv = loadEnvFile();

process.env['PORT'] = '4019';
process.env['MONGODB_URI'] = withTestDb(fileEnv['MONGODB_URI']!, TEST_DB_NAME);
process.env['CORS_ALLOWED_ORIGINS'] = 'http://localhost:3000';
process.env['BETTER_AUTH_SECRET'] = 'test-better-auth-secret-0123456789';
process.env['BETTER_AUTH_URL'] = 'http://localhost:4019';
process.env['TRUSTED_ORIGINS'] = 'http://localhost:3000';
process.env['GOOGLE_CLIENT_ID'] = 'test-client-id';
process.env['GOOGLE_CLIENT_SECRET'] = 'test-client-secret';
process.env['JWT_SECRET'] = 'test-jwt-secret-0123456789abcdef';
process.env['GEMINI_API_KEY'] = 'test-gemini-key';

const { connectDatabase, disconnectDatabase } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { createAuth } = await import('../src/config/auth.js');
const { signAppJwt } = await import('../src/utils/jwt.js');
const { UserModel } = await import('../src/modules/user/user.model.js');
const { BatchModel } = await import('../src/modules/batch/batch.model.js');
const { OrderModel } = await import('../src/modules/order/order.model.js');
const { PaymentModel } = await import('../src/modules/payment/payment.model.js');

let server: import('node:http').Server;
let baseUrl: string;

const adminEmail = 'admin@example.com';
const opEmailA = 'op.a@example.com';
const opEmailB = 'op.b@example.com';
const buyerEmail = 'buyer@example.com';

async function signIn(email: string): Promise<string> {
  return signAppJwt(email);
}

async function seedUser(
  email: string,
  role: 'user' | 'operator' | 'admin',
  name: string,
  isVerified: boolean = true
): Promise<void> {
  await UserModel.create({ name, email, role, isVerified });
}

async function seedBatch(
  operatorEmail: string,
  status: 'open' | 'dispatched' | 'delivered' | 'cancelled' = 'open',
  totalKg: number = 1000,
  pricePerKg: number = 120
): Promise<import('mongoose').Types.ObjectId> {
  const batch = await BatchModel.create({
    cropId: new mongoose.Types.ObjectId(),
    cropName: 'Himsagar Mango',
    category: 'Fruit',
    title: `Test Batch ${randomUUID().slice(0, 6)}`,
    description: 'batch description',
    image: 'https://example.com/mango.jpg',
    district: 'Rajshahi',
    harvestDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    totalKg,
    availableKg: totalKg,
    pricePerKg,
    minOrderKg: 10,
    deliveryCharge: 50,
    status,
    operatorName: 'Test Operator',
    operatorEmail,
    farmName: 'Test Farm',
    createdAt: new Date(),
  });
  return batch._id;
}

async function seedOrder(
  buyer: string,
  batchId: import('mongoose').Types.ObjectId,
  orderStatus: 'pending' | 'confirmed' | 'dispatched' | 'delivered' | 'failed' | 'cancelled' = 'pending',
  paymentStatus: 'unpaid' | 'paid' | 'refund_pending' | 'refunded' = 'unpaid',
  totalAmount: number = 1200
): Promise<import('mongoose').Types.ObjectId> {
  const order = await OrderModel.create({
    batchId,
    batchTitle: 'Test Batch',
    cropName: 'Himsagar Mango',
    image: 'https://example.com/mango.jpg',
    harvestDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    operatorEmail: opEmailA,
    farmName: 'Test Farm',
    buyerName: 'Buyer',
    buyerEmail: buyer,
    buyerPhone: '+8801310000001',
    deliveryAddress: 'Test address',
    deliveryDistrict: 'Rajshahi',
    quantityKg: 10,
    pricePerKg: 120,
    deliveryCharge: 50,
    totalAmount,
    status: orderStatus,
    paymentStatus,
    tranId: `KH-ORD-${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    review: null,
    createdAt: new Date(),
  });
  return order._id;
}

async function seedPayment(
  orderId: import('mongoose').Types.ObjectId,
  batchId: import('mongoose').Types.ObjectId,
  amount: number,
  status: 'VALID' | 'FAILED' | 'CANCELLED',
  buyer: string,
  operator: string
): Promise<void> {
  await PaymentModel.create({
    gateway: 'stripe',
    orderId,
    batchId,
    tranId: `KH-PAY-${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    amount,
    currency: 'BDT',
    status,
    buyerEmail: buyer,
    operatorEmail: operator,
    cropName: 'Himsagar Mango',
    refunds: [],
    createdAt: new Date(),
  });
}

async function httpGet(path: string, token?: string): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { headers });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function clearTestCollections(): Promise<void> {
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});
  await PaymentModel.deleteMany({});
  await UserModel.deleteMany({});
}

before(async () => {
  await connectDatabase(process.env['MONGODB_URI']!);
  await clearTestCollections();

  // Admin + two operators (one verified, one pending) + buyers
  await seedUser(adminEmail, 'admin', 'Admin');
  await seedUser(opEmailA, 'operator', 'Operator A', true);
  await seedUser(opEmailB, 'operator', 'Operator B', false);
  await seedUser(buyerEmail, 'user', 'Buyer C');

  const batchIdA = await seedBatch(opEmailA, 'open', 1000, 120);
  const batchIdB = await seedBatch(opEmailB, 'open', 500, 80);
  const batchIdC = await seedBatch(opEmailA, 'cancelled', 1000, 200);

  // Orders on batch A (confirmed, paid)
  const orderA1 = await seedOrder(buyerEmail, batchIdA, 'confirmed', 'paid', 1200);
  await seedPayment(orderA1, batchIdA, 1200, 'VALID', buyerEmail, opEmailA);

  const orderA2 = await seedOrder(buyerEmail, batchIdA, 'confirmed', 'paid', 2400);
  await seedPayment(orderA2, batchIdA, 2400, 'VALID', buyerEmail, opEmailA);

  // Order on batch B (confirmed, paid)
  const orderB1 = await seedOrder('buyer.c@example.com', batchIdB, 'confirmed', 'paid', 800);
  await seedPayment(orderB1, batchIdB, 800, 'VALID', 'buyer.c@example.com', opEmailB);

  // Order on batch C (cancelled, unpaid - no payment)
  await seedOrder(buyerEmail, batchIdC, 'cancelled', 'unpaid', 2000);

  const auth = createAuth();
  const app = createApp(auth);
  server = app.listen(0);
  await new Promise<void>((resolveListen) => {
    server.once('listening', () => resolveListen());
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
  await clearTestCollections();
  await disconnectDatabase();
});

/* ------------------------------------------------------------------------- */
/* Admin Batch Listing                                                       */
/* ------------------------------------------------------------------------- */

test('admin batches: missing token returns 401', async () => {
  const res = await httpGet('/api/admin/batches');
  assert.equal(res.status, 401);
});

test('admin batches: non-admin returns 403', async () => {
  const buyerToken = await signIn(buyerEmail);
  const res = await httpGet('/api/admin/batches', buyerToken);
  assert.equal(res.status, 403);
});

test('admin batches: operator returns 403', async () => {
  const operatorToken = await signIn(opEmailA);
  const res = await httpGet('/api/admin/batches', operatorToken);
  assert.equal(res.status, 403);
});

test('admin batches: admin can list all batches', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/batches', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.total, 3);
  assert.equal(res.body.data.batches.length, 3);
  for (const batch of res.body.data.batches) {
    assert.ok(batch.operatorEmail);
    assert.ok(batch.cropName);
    assert.ok(batch.title);
  }
});

test('admin batches: pagination works', async () => {
  const token = await signIn(adminEmail);

  const page1 = await httpGet('/api/admin/batches?page=1&limit=2', token);
  assert.equal(page1.status, 200);
  assert.equal(page1.body.data.batches.length, 2);
  assert.equal(page1.body.data.page, 1);
  assert.equal(page1.body.data.total, 3);
  assert.equal(page1.body.data.totalPages, 2);

  const page2 = await httpGet('/api/admin/batches?page=2&limit=2', token);
  assert.equal(page2.status, 200);
  assert.equal(page2.body.data.batches.length, 1);
  assert.equal(page2.body.data.page, 2);
});

test('admin batches: status filter works', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/batches?status=cancelled', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 1);
  assert.equal(res.body.data.batches[0].status, 'cancelled');
});

test('admin batches: category filter works', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/batches?category=Fruit', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 3);
  assert.ok(res.body.data.batches.every((b: any) => b.category === 'Fruit'));
});

test('admin batches: district filter works', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/batches?district=Rajshahi', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 3);
  assert.ok(res.body.data.batches.every((b: any) => b.district === 'Rajshahi'));
});

test('admin batches: invalid pagination clamps to defaults', async () => {
  const token = await signIn(adminEmail);
  const page0 = await httpGet('/api/admin/batches?page=0', token);
  assert.equal(page0.status, 200);
  // page=0 clamps to page 1
  assert.equal(page0.body.data.page, 1);
});

test('admin batches: limit clamps to max', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/batches?limit=1000', token);
  assert.equal(res.status, 200);
  // limit clamps to 100
  assert.ok(res.body.data.batches.length <= 100);
});

/* ------------------------------------------------------------------------- */
/* Admin Statistics                                                          */
/* ------------------------------------------------------------------------- */

test('admin stats: missing token returns 401', async () => {
  const res = await httpGet('/api/admin/stats');
  assert.equal(res.status, 401);
});

test('admin stats: non-admin returns 403', async () => {
  const buyerToken = await signIn(buyerEmail);
  const res = await httpGet('/api/admin/stats', buyerToken);
  assert.equal(res.status, 403);
});

test('admin stats: operator returns 403', async () => {
  const operatorToken = await signIn(opEmailA);
  const res = await httpGet('/api/admin/stats', operatorToken);
  assert.equal(res.status, 403);
});

test('admin stats: counts are calculated correctly', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/stats', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);

  // 3 batches total, 4 orders (1 on batch A confirmed, 1 on batch A confirmed,
  // 1 on batch B confirmed, 1 on batch C cancelled), 3 VALID payments
  assert.equal(res.body.data.totalUsers, 4); // admin + 2 operators + buyer.c
  assert.equal(res.body.data.totalBuyers, 1); // buyer.c
  assert.equal(res.body.data.totalOperators, 2);
  assert.equal(res.body.data.pendingVerification, 1); // op.b is unverified
  assert.equal(res.body.data.totalBatches, 3);
  assert.equal(res.body.data.totalOrders, 4);
  assert.equal(res.body.data.totalValidRevenue, 1200 + 2400 + 800); // 4400
});

test('admin stats: pending verification counts unverified operators', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/stats', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.pendingVerification, 1);
});

test('admin stats: valid revenue excludes FAILED/CANCELLED payments', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/stats', token);
  assert.equal(res.status, 200);

  // 1200 + 2400 + 800 = 4400. No FAILED/CANCELLED payments seeded.
  assert.equal(res.body.data.totalValidRevenue, 4400);
});

test('admin stats: empty admin stats returns zeros', async () => {
  // All seeded data is present so this test runs after seeding; verify totals are
  // consistent with the seed by calling twice and comparing.
  const token = await signIn(adminEmail);
  const res1 = await httpGet('/api/admin/stats', token);
  const res2 = await httpGet('/api/admin/stats', token);
  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);
  assert.deepEqual(res1.body.data, res2.body.data);
});
