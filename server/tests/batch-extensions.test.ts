import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';

/**
 * Step 13.x — Batch extensions regression tests:
 *   - GET /api/batches/:id/orders (operator orders)
 *   - DELETE /api/batches/:id (batch deletion)
 *   - PATCH /api/batches/:id/status (status transitions)
 *   - GET /api/operator/stats (operator statistics)
 *
 * Isolated test database (`krishihat_step13x_test`) on the project MongoDB
 * deployment. All seeded documents are dropped in `after()`; production data
 * is never read or modified.
 */

const TEST_DB_NAME = 'krishihat_step13x_test';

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

process.env['PORT'] = '4018';
process.env['MONGODB_URI'] = withTestDb(fileEnv['MONGODB_URI']!, TEST_DB_NAME);
process.env['CORS_ALLOWED_ORIGINS'] = 'http://localhost:3000';
process.env['BETTER_AUTH_SECRET'] = 'test-better-auth-secret-0123456789';
process.env['BETTER_AUTH_URL'] = 'http://localhost:4018';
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

const opEmailA = 'op.a@example.com';
const opEmailB = 'op.b@example.com';
const buyerEmail = 'buyer@example.com';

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
  totalAmount: number = 1200,
  quantityKg: number = 10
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
    quantityKg,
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

async function httpDelete(path: string, token?: string): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { method: 'DELETE', headers });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function httpPatch(path: string, body: unknown, token?: string): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { method: 'PATCH', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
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

  await seedUser(opEmailA, 'operator', 'Operator A');
  await seedUser(opEmailB, 'operator', 'Operator B');
  await seedUser(buyerEmail, 'user', 'Buyer');

  const batchIdA = await seedBatch(opEmailA, 'open');
  const batchIdB = await seedBatch(opEmailB, 'open');

  // Operator A has 2 confirmed orders on batch A
  await seedOrder(buyerEmail, batchIdA, 'confirmed', 'paid', 1200, 10);
  await seedOrder(buyerEmail, batchIdA, 'confirmed', 'paid', 2400, 20);
  // Operator A has 1 pending order on batch A
  await seedOrder(buyerEmail, batchIdA, 'pending', 'unpaid', 1200, 10);

  const paymentIdA1 = await PaymentModel.create({
    gateway: 'stripe',
    orderId: await OrderModel.findOne({ batchId: batchIdA, status: 'confirmed' }).then((o) => o!._id),
    batchId: batchIdA,
    tranId: `KH-PAY-${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    amount: 1200,
    currency: 'BDT',
    status: 'VALID',
    buyerEmail,
    operatorEmail: opEmailA,
    cropName: 'Himsagar Mango',
    refunds: [],
    createdAt: new Date(),
  });

  const paymentIdA2 = await PaymentModel.create({
    gateway: 'stripe',
    orderId: await OrderModel.findOne({ batchId: batchIdA, status: 'confirmed', tranId: { $ne: undefined } }).then((o) => o!._id),
    batchId: batchIdA,
    tranId: `KH-PAY-${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    amount: 2400,
    currency: 'BDT',
    status: 'VALID',
    buyerEmail,
    operatorEmail: opEmailA,
    cropName: 'Himsagar Mango',
    refunds: [],
    createdAt: new Date(),
  });

  // Operator B has its own batch and order (isolation check)
  await seedOrder(buyerEmail, batchIdB, 'confirmed', 'paid', 500, 5);
  await PaymentModel.create({
    gateway: 'stripe',
    orderId: await OrderModel.findOne({ batchId: batchIdB, status: 'confirmed' }).then((o) => o!._id),
    batchId: batchIdB,
    tranId: `KH-PAY-${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    amount: 500,
    currency: 'BDT',
    status: 'VALID',
    buyerEmail,
    operatorEmail: opEmailB,
    cropName: 'Himsagar Mango',
    refunds: [],
    createdAt: new Date(),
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
/* Operator Batch Orders                                                     */
/* ------------------------------------------------------------------------- */

test('operator orders: missing token returns 401', async () => {
  const res = await httpGet('/api/batches/somebatchid/orders');
  assert.equal(res.status, 401);
});

test('operator orders: non-operator returns 403', async () => {
  const buyerToken = await signIn(buyerEmail);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpGet(`/api/batches/${batchA!._id}/orders`, buyerToken);
  assert.equal(res.status, 403);
});

test('operator orders: another operator returns 403', async () => {
  const tokenB = await signIn(opEmailB);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpGet(`/api/batches/${batchA!._id}/orders`, tokenB);
  assert.equal(res.status, 403);
});

test('operator orders: invalid batch id returns 400', async () => {
  const tokenA = await signIn(opEmailA);
  const res = await httpGet('/api/batches/not-an-object-id/orders', tokenA);
  assert.equal(res.status, 400);
});

test('operator orders: nonexistent batch returns 404', async () => {
  const tokenA = await signIn(opEmailA);
  const fakeId = new mongoose.Types.ObjectId();
  const res = await httpGet(`/api/batches/${fakeId}/orders`, tokenA);
  assert.equal(res.status, 404);
});

test('operator orders: authorized operator retrieves own batch orders', async () => {
  const tokenA = await signIn(opEmailA);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpGet(`/api/batches/${batchA!._id}/orders`, tokenA);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.ok(Array.isArray(res.body.data.orders));
  assert.equal(res.body.data.orders.length, 3);
  for (const order of res.body.data.orders) {
    assert.equal(order.operatorEmail, opEmailA);
  }
});

/* ------------------------------------------------------------------------- */
/* Operator Statistics                                                       */
/* ------------------------------------------------------------------------- */

test('operator stats: missing token returns 401', async () => {
  const res = await httpGet('/api/operator/stats');
  assert.equal(res.status, 401);
});

test('operator stats: non-operator returns 403', async () => {
  const buyerToken = await signIn(buyerEmail);
  const res = await httpGet('/api/operator/stats', buyerToken);
  assert.equal(res.status, 403);
});

test('operator stats: returns operator-scoped stats', async () => {
  const tokenA = await signIn(opEmailA);
  const res = await httpGet('/api/operator/stats', tokenA);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.totalBatches, 1);
  assert.equal(res.body.data.openBatches, 1);
  assert.equal(res.body.data.totalKg, 1000);
  assert.equal(res.body.data.soldKg, 0);
  assert.equal(res.body.data.availableKg, 1000);
  // Valid payment revenue: 1200 + 2400 = 3600 (pending order has no VALID payment)
  assert.equal(res.body.data.totalRevenue, 3600);
});

test('operator stats: excludes another operator data', async () => {
  const tokenA = await signIn(opEmailA);
  const res = await httpGet('/api/operator/stats', tokenA);
  assert.equal(res.status, 200);
  // Operator A has only batch A (1 batch), not batch B
  assert.equal(res.body.data.totalBatches, 1);
  assert.equal(res.body.data.totalRevenue, 3600);

  const tokenB = await signIn(opEmailB);
  const resB = await httpGet('/api/operator/stats', tokenB);
  assert.equal(resB.status, 200);
  assert.equal(resB.body.data.totalBatches, 1);
  assert.equal(resB.body.data.totalRevenue, 500);
  assert.equal(resB.body.data.soldKg, 0);
});

/* ------------------------------------------------------------------------- */
/* Batch Deletion                                                            */
/* ------------------------------------------------------------------------- */

test('batch deletion: missing token returns 401', async () => {
  const res = await httpDelete('/api/batches/somebatchid');
  assert.equal(res.status, 401);
});

test('batch deletion: another operator returns 403', async () => {
  const tokenB = await signIn(opEmailB);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpDelete(`/api/batches/${batchA!._id}`, tokenB);
  assert.equal(res.status, 403);
});

test('batch deletion: batch with confirmed orders returns 409', async () => {
  const tokenA = await signIn(opEmailA);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpDelete(`/api/batches/${batchA!._id}`, tokenA);
  assert.equal(res.status, 409);
  assert.equal(res.body.success, false);
});

test('batch deletion: invalid id returns 400', async () => {
  const tokenA = await signIn(opEmailA);
  const res = await httpDelete('/api/batches/not-an-object-id', tokenA);
  assert.equal(res.status, 400);
});

test('batch deletion: nonexistent id returns 404', async () => {
  const tokenA = await signIn(opEmailA);
  const fakeId = new mongoose.Types.ObjectId();
  const res = await httpDelete(`/api/batches/${fakeId}`, tokenA);
  assert.equal(res.status, 404);
});

test('batch deletion: owner can delete batch without confirmed orders', async () => {
  // Create a fresh batch with only pending orders (deletable)
  const batchId = await seedBatch(opEmailA, 'open');
  await seedOrder(buyerEmail, batchId, 'pending', 'unpaid', 1200, 10);

  const tokenA = await signIn(opEmailA);
  const res = await httpDelete(`/api/batches/${batchId}`, tokenA);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);

  // Verify batch is gone
  const getRes = await httpGet(`/api/batches/${batchId}`);
  assert.equal(getRes.status, 404);
});

/* ------------------------------------------------------------------------- */
/* Batch Status Transitions                                                  */
/* ------------------------------------------------------------------------- */

test('status transition: missing token returns 401', async () => {
  const res = await httpPatch('/api/batches/somebatchid/status', { status: 'dispatched' });
  assert.equal(res.status, 401);
});

test('status transition: another operator returns 403', async () => {
  const tokenB = await signIn(opEmailB);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpPatch(
    `/api/batches/${batchA!._id}/status`,
    { status: 'dispatched' },
    tokenB
  );
  assert.equal(res.status, 403);
});

test('status transition: invalid status returns 400', async () => {
  const tokenA = await signIn(opEmailA);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpPatch(
    `/api/batches/${batchA!._id}/status`,
    { status: 'archived' },
    tokenA
  );
  assert.equal(res.status, 400);
});

test('status transition: invalid transition (open -> delivered) returns 400', async () => {
  const tokenA = await signIn(opEmailA);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpPatch(
    `/api/batches/${batchA!._id}/status`,
    { status: 'delivered' },
    tokenA
  );
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
});

test('status transition: open -> dispatched updates confirmed orders', async () => {
  const tokenA = await signIn(opEmailA);
  const batchA = await BatchModel.findOne({ operatorEmail: opEmailA }).lean();
  const res = await httpPatch(
    `/api/batches/${batchA!._id}/status`,
    { status: 'dispatched' },
    tokenA
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.batch.status, 'dispatched');

  // Confirmed orders should now be dispatched
  const confirmedOrders = await OrderModel.find({
    batchId: batchA._id,
    status: 'confirmed',
  }).lean();
  assert.equal(confirmedOrders.length, 0);

  const dispatchedOrders = await OrderModel.find({
    batchId: batchA._id,
    status: 'dispatched',
  }).lean();
  assert.equal(dispatchedOrders.length, 2);

  // Pending order should be unchanged
  const pendingOrders = await OrderModel.find({
    batchId: batchA._id,
    status: 'pending',
  }).lean();
  assert.equal(pendingOrders.length, 1);
});

test('status transition: open -> cancelled sets refund_pending on confirmed orders', async () => {
  // Create a fresh batch with a confirmed order
  const batchId = await seedBatch(opEmailA, 'open');
  await seedOrder(buyerEmail, batchId, 'confirmed', 'paid', 1200, 10);

  const tokenA = await signIn(opEmailA);
  const res = await httpPatch(
    `/api/batches/${batchId}/status`,
    { status: 'cancelled' },
    tokenA
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.batch.status, 'cancelled');

  const cancelledOrders = await OrderModel.find({
    batchId,
    status: 'cancelled',
    paymentStatus: 'refund_pending',
  }).lean();
  assert.equal(cancelledOrders.length, 1);
});

test('status transition: dispatched -> delivered updates dispatched orders', async () => {
  const batchId = await seedBatch(opEmailA, 'open');
  await seedOrder(buyerEmail, batchId, 'confirmed', 'paid', 1200, 10);

  const tokenA = await signIn(opEmailA);

  // open -> dispatched
  let res = await httpPatch(`/api/batches/${batchId}/status`, { status: 'dispatched' }, tokenA);
  assert.equal(res.status, 200);

  // dispatched -> delivered
  res = await httpPatch(`/api/batches/${batchId}/status`, { status: 'delivered' }, tokenA);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.batch.status, 'delivered');

  const deliveredOrders = await OrderModel.find({
    batchId,
    status: 'delivered',
  }).lean();
  assert.equal(deliveredOrders.length, 1);
});

test('status transition: delivered is terminal (cannot go back)', async () => {
  const batchId = await seedBatch(opEmailA, 'open');
  await seedOrder(buyerEmail, batchId, 'confirmed', 'paid', 1200, 10);

  const tokenA = await signIn(opEmailA);
  await httpPatch(`/api/batches/${batchId}/status`, { status: 'dispatched' }, tokenA);
  await httpPatch(`/api/batches/${batchId}/status`, { status: 'delivered' }, tokenA);

  const res = await httpPatch(
    `/api/batches/${batchId}/status`,
    { status: 'open' },
    tokenA
  );
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
});
