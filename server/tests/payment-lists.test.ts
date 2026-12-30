import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';

/**
 * Step 12.6 — Buyer payment history & admin payment listing integration tests.
 *
 * Isolated test database (`krishihat_step126_test`) on the project MongoDB
 * deployment. All seeded documents are dropped in `after()`; production data
 * is never read or modified.
 */

const TEST_DB_NAME = 'krishihat_step126_test';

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

// Configure env BEFORE importing app/env modules (env validates at import time).
process.env['PORT'] = '4017';
process.env['MONGODB_URI'] = withTestDb(fileEnv['MONGODB_URI']!, TEST_DB_NAME);
process.env['CORS_ALLOWED_ORIGINS'] = 'http://localhost:3000';
process.env['BETTER_AUTH_SECRET'] = 'test-better-auth-secret-0123456789';
process.env['BETTER_AUTH_URL'] = 'http://localhost:4017';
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

const buyerEmail = 'buyer.a@example.com';
const buyerBEmail = 'buyer.b@example.com';
const buyerCEmail = 'buyer.c@example.com';
const buyerDEmail = 'buyer.d@example.com';
const adminEmail = 'admin@example.com';
const operatorEmail = 'operator@example.com';

async function signIn(email: string): Promise<string> {
  return signAppJwt(email);
}

async function seedUser(
  email: string,
  role: 'user' | 'operator' | 'admin',
  name: string
): Promise<void> {
  await UserModel.create({ name, email, role, isVerified: true });
}

async function seedBatch(): Promise<import('mongoose').Types.ObjectId> {
  const batch = await BatchModel.create({
    cropId: new mongoose.Types.ObjectId(),
    cropName: 'Himsagar Mango',
    category: 'Fruit',
    title: 'Test Mango Batch',
    description: 'batch description',
    image: 'https://example.com/mango.jpg',
    district: 'Rajshahi',
    harvestDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    totalKg: 1000,
    availableKg: 1000,
    pricePerKg: 120,
    minOrderKg: 10,
    deliveryCharge: 50,
    status: 'open',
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
  totalAmount: number,
  createdAt: Date,
  status: 'pending' | 'confirmed' | 'failed' | 'cancelled' = 'pending'
): Promise<import('mongoose').Types.ObjectId> {
  const order = await OrderModel.create({
    batchId,
    batchTitle: 'Test Mango Batch',
    cropName: 'Himsagar Mango',
    image: 'https://example.com/mango.jpg',
    harvestDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    operatorEmail,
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
    status,
    paymentStatus: status === 'confirmed' ? 'paid' : 'unpaid',
    tranId: `KH-TEST-${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    review: null,
    createdAt,
  });
  return order._id;
}

interface SeedPaymentOpts {
  buyerEmail: string;
  orderId: import('mongoose').Types.ObjectId;
  batchId: import('mongoose').Types.ObjectId;
  amount: number;
  status: 'VALID' | 'FAILED' | 'CANCELLED';
  createdAt: Date;
  refunds?: Array<{
    refundAttemptId: string;
    amount: number;
    status: 'pending' | 'processing' | 'succeeded' | 'failed';
  }>;
}

async function seedPayment(opts: SeedPaymentOpts): Promise<void> {
  await PaymentModel.create({
    gateway: 'stripe',
    orderId: opts.orderId,
    batchId: opts.batchId,
    tranId: `KH-PAY-${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    amount: opts.amount,
    currency: 'BDT',
    status: opts.status,
    buyerEmail: opts.buyerEmail,
    operatorEmail,
    cropName: 'Himsagar Mango',
    refunds: opts.refunds ?? [],
    createdAt: opts.createdAt,
  });
}

async function httpGet(
  path: string,
  token?: string
): Promise<{ status: number; body: any }> {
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
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});
  await UserModel.deleteMany({});
}

before(async () => {
  await connectDatabase(process.env['MONGODB_URI']!);
  await clearTestCollections();

  await seedUser(buyerEmail, 'user', 'Buyer A');
  await seedUser(buyerBEmail, 'user', 'Buyer B');
  await seedUser(buyerCEmail, 'user', 'Buyer C');
  await seedUser(buyerDEmail, 'user', 'Buyer D');
  await seedUser(adminEmail, 'admin', 'Admin');
  await seedUser(operatorEmail, 'operator', 'Operator');

  const batchId = await seedBatch();
  const now = Date.now();
  const hour = 60 * 60 * 1000;

  // Buyer A: one VALID with succeeded refund (net 700), one VALID with failed
  // refund (net 500), one FAILED payment (excluded from revenue).
  const orderA1 = await seedOrder(buyerEmail, batchId, 1000, new Date(now - 4 * hour));
  const orderA2 = await seedOrder(buyerEmail, batchId, 500, new Date(now - 3 * hour));
  const orderA3 = await seedOrder(buyerEmail, batchId, 9999, new Date(now - 2 * hour), 'failed');

  await seedPayment({
    buyerEmail,
    orderId: orderA1,
    batchId,
    amount: 1000,
    status: 'VALID',
    createdAt: new Date(now - 4 * hour),
    refunds: [{ refundAttemptId: 'r1', amount: 300, status: 'succeeded' }],
  });
  await seedPayment({
    buyerEmail,
    orderId: orderA2,
    batchId,
    amount: 500,
    status: 'VALID',
    createdAt: new Date(now - 3 * hour),
    refunds: [{ refundAttemptId: 'r2', amount: 400, status: 'failed' }],
  });
  await seedPayment({
    buyerEmail,
    orderId: orderA3,
    batchId,
    amount: 9999,
    status: 'FAILED',
    createdAt: new Date(now - 2 * hour),
  });

  // Buyer B: VALID, no refunds.
  const orderB1 = await seedOrder(buyerBEmail, batchId, 250, new Date(now - 1 * hour));
  await seedPayment({
    buyerEmail: buyerBEmail,
    orderId: orderB1,
    batchId,
    amount: 250,
    status: 'VALID',
    createdAt: new Date(now - 1 * hour),
  });

  // Buyer C: 12 VALID payments for pagination.
  for (let i = 0; i < 12; i += 1) {
    const orderId = await seedOrder(
      buyerCEmail,
      batchId,
      10,
      new Date(now - (12 - i) * 1000)
    );
    await seedPayment({
      buyerEmail: buyerCEmail,
      orderId,
      batchId,
      amount: 10,
      status: 'VALID',
      createdAt: new Date(now - (12 - i) * 1000),
    });
  }

  // Buyer D: one CANCELLED payment for admin filtering + empty VALID history.
  const orderCancelled = await seedOrder(
    buyerDEmail,
    batchId,
    777,
    new Date(now - 5 * hour),
    'cancelled'
  );
  await seedPayment({
    buyerEmail: buyerDEmail,
    orderId: orderCancelled,
    batchId,
    amount: 777,
    status: 'CANCELLED',
    createdAt: new Date(now - 5 * hour),
  });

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
/* Buyer: GET /api/payments/my                                                */
/* ------------------------------------------------------------------------- */

test('buyer history: missing token returns 401', async () => {
  const res = await httpGet('/api/payments/my');
  assert.equal(res.status, 401);
  assert.equal(res.body.success, false);
});

test('buyer history: non-buyer role returns 403', async () => {
  const adminToken = await signIn(adminEmail);
  const res = await httpGet('/api/payments/my', adminToken);
  assert.equal(res.status, 403);
});

test('buyer history: returns only the authenticated buyer\'s payments', async () => {
  const token = await signIn(buyerEmail);
  const res = await httpGet('/api/payments/my', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.total, 3);
  assert.ok(Array.isArray(res.body.data.payments));
  for (const payment of res.body.data.payments) {
    assert.equal(payment.cropName, 'Himsagar Mango');
    assert.equal('buyerEmail' in payment, false);
    assert.equal('operatorEmail' in payment, false);
    assert.equal('rawGatewayResponse' in payment, false);
    assert.equal('stripePaymentIntentId' in payment, false);
    assert.equal('valId' in payment, false);
  }
  const statuses = res.body.data.payments.map((p: any) => p.status).sort();
  assert.deepEqual(statuses, ['FAILED', 'VALID', 'VALID']);
});

test('buyer history: ignores a buyerEmail query parameter', async () => {
  const token = await signIn(buyerEmail);
  const res = await httpGet(
    `/api/payments/my?buyerEmail=${encodeURIComponent(buyerBEmail)}`,
    token
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 3);
});

test('buyer history: status filter VALID', async () => {
  const token = await signIn(buyerEmail);
  const res = await httpGet('/api/payments/my?status=VALID', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 2);
  assert.ok(res.body.data.payments.every((p: any) => p.status === 'VALID'));
});

test('buyer history: status filter FAILED', async () => {
  const token = await signIn(buyerEmail);
  const res = await httpGet('/api/payments/my?status=FAILED', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 1);
  assert.ok(res.body.data.payments.every((p: any) => p.status === 'FAILED'));
});

test('buyer history: invalid status returns 400', async () => {
  const token = await signIn(buyerEmail);
  const res = await httpGet('/api/payments/my?status=REFUNDED', token);
  assert.equal(res.status, 400);
});

test('buyer history: default page size is 9 and newest first', async () => {
  const token = await signIn(buyerCEmail);
  const res = await httpGet('/api/payments/my', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 12);
  assert.equal(res.body.data.payments.length, 9);
  assert.equal(res.body.data.page, 1);
  assert.equal(res.body.data.totalPages, 2);
  const createdAts = res.body.data.payments.map((p: any) => new Date(p.createdAt).getTime());
  for (let i = 1; i < createdAts.length; i += 1) {
    assert.ok(createdAts[i - 1]! >= createdAts[i]!, 'payments must be newest first');
  }
});

test('buyer history: maximum limit is 50, larger returns 400', async () => {
  const token = await signIn(buyerCEmail);
  const ok = await httpGet('/api/payments/my?limit=50', token);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.payments.length, 12);

  const tooLarge = await httpGet('/api/payments/my?limit=51', token);
  assert.equal(tooLarge.status, 400);
});

test('buyer history: invalid pagination returns 400', async () => {
  const token = await signIn(buyerEmail);
  assert.equal((await httpGet('/api/payments/my?page=0', token)).status, 400);
  assert.equal((await httpGet('/api/payments/my?limit=0', token)).status, 400);
  assert.equal((await httpGet('/api/payments/my?page=abc', token)).status, 400);
  assert.equal((await httpGet('/api/payments/my?limit=1.5', token)).status, 400);
});

test('buyer history: empty history returns empty array with total 0', async () => {
  const token = await signIn(buyerDEmail);
  const res = await httpGet('/api/payments/my?status=VALID', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 0);
  assert.deepEqual(res.body.data.payments, []);
  assert.equal(res.body.data.page, 1);
  assert.equal(res.body.data.totalPages, 0);
});

test('buyer history: entry includes documented fields and refund summary', async () => {
  const token = await signIn(buyerEmail);
  const res = await httpGet('/api/payments/my', token);
  assert.equal(res.status, 200);
  const payment = res.body.data.payments.find((p: any) => p.amount === 1000);
  assert.ok(payment);
  assert.equal(payment.currency, 'BDT');
  assert.equal(payment.gateway, 'stripe');
  assert.equal(payment.refundAmount, 300);
  assert.equal(payment.refundStatus, 'succeeded');
  assert.equal(payment.batchTitle, 'Test Mango Batch');
  assert.equal(typeof payment.orderId, 'string');
  assert.equal(typeof payment.tranId, 'string');
  assert.ok(Array.isArray(payment.refunds));
  assert.equal(payment.refunds[0].amount, 300);
  assert.equal(payment.refunds[0].status, 'succeeded');
  assert.equal('gatewayResponse' in (payment.refunds[0] ?? {}), false);
});

/* ------------------------------------------------------------------------- */
/* Admin: GET /api/admin/payments                                            */
/* ------------------------------------------------------------------------- */

test('admin payments: missing token returns 401', async () => {
  const res = await httpGet('/api/admin/payments');
  assert.equal(res.status, 401);
});

test('admin payments: non-admin returns 403', async () => {
  const buyerToken = await signIn(buyerEmail);
  const res = await httpGet('/api/admin/payments', buyerToken);
  assert.equal(res.status, 403);
});

test('admin payments: retrieves records for admin', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/payments', token);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  // 3 (buyerA) + 1 (buyerB) + 12 (buyerC) + 1 (buyerD) = 17
  assert.equal(res.body.data.total, 17);
  assert.ok(Array.isArray(res.body.data.payments));
  assert.equal('buyerEmail' in res.body.data.payments[0]!, false);
  assert.equal('operatorEmail' in res.body.data.payments[0]!, false);
  assert.equal('rawGatewayResponse' in res.body.data.payments[0]!, false);
  assert.equal('stripePaymentIntentId' in res.body.data.payments[0]!, false);
});

test('admin payments: totalValidRevenue net of succeeded refunds only', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/payments', token);
  assert.equal(res.status, 200);
  // VALID: 1000 (buyerA) + 500 (buyerA) + 250 (buyerB) + 12*10 (buyerC) = 1870
  // minus succeeded refund 300 = 1570.
  // FAILED 9999 and CANCELLED 777 are excluded from revenue.
  assert.equal(res.body.data.totalValidRevenue, 1570);
});

test('admin payments: failed refunds do not reduce valid revenue', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/payments', token);
  assert.equal(res.status, 200);
  // If the failed 400 refund were subtracted, revenue would be 1170.
  assert.notEqual(res.body.data.totalValidRevenue, 1170);
  assert.equal(res.body.data.totalValidRevenue, 1570);
});

test('admin payments: status filter', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/payments?status=VALID', token);
  assert.equal(res.status, 200);
  // VALID: buyerA 2 + buyerB 1 + buyerC 12 = 15
  assert.equal(res.body.data.total, 15);
  assert.ok(res.body.data.payments.every((p: any) => p.status === 'VALID'));
});

test('admin payments: gateway filter', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/payments?gateway=stripe', token);
  assert.equal(res.status, 200);
  assert.ok(res.body.data.total >= 17);
  assert.ok(res.body.data.payments.every((p: any) => p.gateway === 'stripe'));
});

test('admin payments: invalid gateway returns 400', async () => {
  const token = await signIn(adminEmail);
  const res = await httpGet('/api/admin/payments?gateway=paypal', token);
  assert.equal(res.status, 400);
});

test('admin payments: pagination', async () => {
  const token = await signIn(adminEmail);
  const page1 = await httpGet('/api/admin/payments?page=1&limit=9', token);
  assert.equal(page1.status, 200);
  assert.equal(page1.body.data.payments.length, 9);
  assert.equal(page1.body.data.page, 1);
  assert.ok(page1.body.data.totalPages >= 2);

  const page2 = await httpGet('/api/admin/payments?page=2&limit=9', token);
  assert.equal(page2.status, 200);
  assert.equal(page2.body.data.payments.length, 8);
  assert.equal(page2.body.data.page, 2);
});

test('admin payments: invalid pagination returns 400', async () => {
  const token = await signIn(adminEmail);
  assert.equal((await httpGet('/api/admin/payments?page=0', token)).status, 400);
  assert.equal((await httpGet('/api/admin/payments?limit=51', token)).status, 400);
});

test('admin payments: empty result handling', async () => {
  const token = await signIn(adminEmail);
  const empty = await httpGet('/api/admin/payments?status=CANCELLED&limit=1', token);
  assert.equal(empty.status, 200);
  assert.equal(empty.body.data.total, 1);
  assert.equal(empty.body.data.payments.length, 1);
});
