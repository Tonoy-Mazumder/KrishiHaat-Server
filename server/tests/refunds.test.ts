import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Stripe from 'stripe';

/**
 * Step 12.7 — Admin Stripe refund API and refund webhook integration tests.
 *
 * Isolated test database (`krishihat_step127_test`) on the project MongoDB
 * deployment. Cleanup uses targeted `deleteMany` only (never `dropDatabase`);
 * production data is never read or modified. All Stripe Refunds API calls are
 * mocked through the `createStripeRefund` app seam — no real Stripe API call
 * is made. Webhook payloads are signed locally with the official Stripe SDK
 * using a dummy test signing secret.
 */

const TEST_DB_NAME = 'krishihat_step127_test';
const WEBHOOK_SECRET = 'whsec_test_signing_secret_for_refund_tests';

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
process.env['PAYMENT_GATEWAY'] = 'stripe';
process.env['PAYMENT_STRIPE_ENABLED'] = 'true';
process.env['PAYMENT_STRIPE_TEST_MODE'] = 'true';
process.env['STRIPE_SECRET_KEY'] = 'sk_test_mocked_key_for_refund_tests';
process.env['STRIPE_WEBHOOK_SECRET'] = WEBHOOK_SECRET;
process.env['FRONTEND_URL'] = 'http://localhost:3000';
process.env['PAYMENT_REFUND_RATE_LIMIT_MAX'] = '100';

const { connectDatabase, disconnectDatabase } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { createApp } = await import('../src/app.js');
const { createAuth } = await import('../src/config/auth.js');
const { signAppJwt } = await import('../src/utils/jwt.js');
const { UserModel } = await import('../src/modules/user/user.model.js');
const { BatchModel } = await import('../src/modules/batch/batch.model.js');
const { OrderModel } = await import('../src/modules/order/order.model.js');
const { PaymentModel } = await import('../src/modules/payment/payment.model.js');
type IRefundEntry = import('../src/modules/payment/payment.model.js').IRefundEntry;
type CreateStripeRefund = import('../src/modules/payment/payment.service.js').CreateStripeRefund;

let server: import('node:http').Server;
let baseUrl: string;
let batchId: mongoose.Types.ObjectId;

const adminEmail = 'refund.admin@example.com';
const buyerEmail = 'refund.buyer@example.com';
const operatorEmail = 'refund.operator@example.com';

type RefundHandler = CreateStripeRefund;
let stripeRefundHandler: RefundHandler = async () => {
  throw new Error('No Stripe refund mock configured for this test.');
};
let stripeRetrieveHandler: (refundId: string) => Promise<any> = async () => {
  throw new Error('No Stripe retrieve mock configured for this test.');
};
const gatewayCalls: Array<{
  params: Parameters<CreateStripeRefund>[0];
  options: Parameters<CreateStripeRefund>[1];
}> = [];

let eventSequence = 0;
function nextEventId(): string {
  eventSequence += 1;
  return `evt_test_refund_${randomUUID().replace(/-/g, '').slice(0, 16)}_${eventSequence}`;
}

function signedEvent(
  type: string,
  object: Record<string, unknown>,
  id = nextEventId()
): { payload: string; signature: string; id: string } {
  const payload = JSON.stringify({
    id,
    object: 'event',
    type,
    data: { object },
  });
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: WEBHOOK_SECRET,
  });
  return { payload, signature, id };
}

async function httpJson(
  method: 'GET' | 'POST',
  path: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

async function httpWebhook(
  event: { payload: string; signature: string },
  overrideSignature?: string
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}/api/payments/webhooks/stripe`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'stripe-signature': overrideSignature ?? event.signature,
    },
    body: event.payload,
  });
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
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});
  await UserModel.deleteMany({});
}

function uid(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

interface SeedValidPaymentOptions {
  amount: number;
  gateway?: 'stripe' | 'sslcommerz';
  paymentStatus?: 'VALID' | 'FAILED' | 'CANCELLED';
  orderStatus?: 'cancelled' | 'confirmed' | 'pending' | 'dispatched' | 'delivered' | 'failed';
  orderPaymentStatus?: 'paid' | 'refund_pending' | 'unpaid' | 'refunded';
  refunds?: IRefundEntry[];
  includeStripeIds?: boolean;
}

async function seedValidPayment(
  opts: SeedValidPaymentOptions
): Promise<{
  paymentId: string;
  orderId: string;
  orderStatus: string;
  orderPaymentStatus: string;
  amount: number;
  tranId: string;
  paymentIntentId: string;
  chargeId: string;
}> {
  const tranId = uid('KH-TEST');
  const paymentIntentId = uid('pi_test');
  const chargeId = uid('ch_test');
  const includeStripeIds = opts.includeStripeIds ?? true;

  const order = await OrderModel.create({
    batchId,
    batchTitle: 'Test Mango Batch',
    cropName: 'Himsagar Mango',
    image: 'https://example.com/mango.jpg',
    harvestDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    operatorEmail,
    farmName: 'Test Farm',
    buyerName: 'Buyer',
    buyerEmail,
    buyerPhone: '+8801310000001',
    deliveryAddress: 'Test address',
    deliveryDistrict: 'Rajshahi',
    quantityKg: 10,
    pricePerKg: 120,
    deliveryCharge: 50,
    totalAmount: opts.amount,
    status: opts.orderStatus ?? 'cancelled',
    paymentStatus: opts.orderPaymentStatus ?? 'refund_pending',
    tranId,
    review: null,
    createdAt: new Date(),
  });

  const payment = await PaymentModel.create({
    gateway: opts.gateway ?? 'stripe',
    orderId: order._id,
    batchId,
    tranId,
    amount: opts.amount,
    currency: 'BDT',
    status: opts.paymentStatus ?? 'VALID',
    buyerEmail,
    operatorEmail,
    cropName: 'Himsagar Mango',
    refunds: opts.refunds ?? [],
    createdAt: new Date(),
    ...(includeStripeIds ? { stripePaymentIntentId: paymentIntentId, stripeChargeId: chargeId } : {}),
  });

  return {
    paymentId: String(payment._id),
    orderId: String(order._id),
    orderStatus: order.status,
    orderPaymentStatus: order.paymentStatus,
    amount: opts.amount,
    tranId,
    paymentIntentId,
    chargeId,
  };
}

before(async () => {
  await connectDatabase(process.env['MONGODB_URI']!);
  await clearTestCollections();

  await UserModel.create({ name: 'Refund Admin', email: adminEmail, role: 'admin', isVerified: true });
  await UserModel.create({ name: 'Refund Buyer', email: buyerEmail, role: 'user', isVerified: true });
  await UserModel.create({ name: 'Refund Operator', email: operatorEmail, role: 'operator', isVerified: true });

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
  batchId = batch._id as mongoose.Types.ObjectId;

  const auth = createAuth();
  const app = createApp(auth);
  app.set('createStripeRefund', (params: Parameters<CreateStripeRefund>[0], options: Parameters<CreateStripeRefund>[1]) => {
    gatewayCalls.push({ params, options });
    return stripeRefundHandler(params, options);
  });
  app.set('retrieveStripeRefund', (refundId: string) => stripeRetrieveHandler(refundId));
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

function resetGateway(): void {
  gatewayCalls.length = 0;
  stripeRefundHandler = async () => {
    throw new Error('No Stripe refund mock configured for this test.');
  };
  stripeRetrieveHandler = async () => {
    throw new Error('No Stripe retrieve mock configured for this test.');
  };
}

function makeRefundEntry(
  overrides: Partial<IRefundEntry> & {
    refundAttemptId: string;
    amount: number;
    status: IRefundEntry['status'];
  }
): IRefundEntry {
  return {
    createdAt: new Date(),
    stripeEventIds: [],
    ...overrides,
  };
}

function stripeRefundObject(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: uid('re_test'),
    object: 'refund',
    status: 'succeeded',
    amount: 1000,
    currency: 'bdt',
    metadata: {},
    ...overrides,
  };
}

/* ------------------------------------------------------------------------- */
/* Admin refund API — authorization and validation                            */
/* ------------------------------------------------------------------------- */

test('admin refund: missing token returns 401 and buyer/operator return 403', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const path = `/api/admin/payments/${seeded.paymentId}/refunds`;

  const missing = await httpJson('POST', path, undefined, { amount: 10 });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.success, false);

  const buyer = await httpJson('POST', path, await signAppJwt(buyerEmail), { amount: 10 });
  assert.equal(buyer.status, 403);

  const operator = await httpJson('POST', path, await signAppJwt(operatorEmail), { amount: 10 });
  assert.equal(operator.status, 403);

  assert.equal(gatewayCalls.length, 0);
});

test('admin refund: invalid payment id and invalid amounts return 400 without gateway call', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);

  const invalidId = await httpJson('POST', '/api/admin/payments/not-an-object-id/refunds', token, { amount: 10 });
  assert.equal(invalidId.status, 400);

  const validPath = `/api/admin/payments/${seeded.paymentId}/refunds`;
  for (const body of [
    {},
    { amount: 0 },
    { amount: -5 },
    { amount: '10' },
    { amount: null },
    { amount: 12.345 },
    { amount: Number.NaN },
    'not-an-object',
  ]) {
    const res = await httpJson('POST', validPath, token, body);
    assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(body)}`);
  }

  assert.equal(gatewayCalls.length, 0);
  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 0);
});

test('admin refund: unknown payment returns 404', async () => {
  resetGateway();
  const token = await signAppJwt(adminEmail);
  const res = await httpJson(
    'POST',
    `/api/admin/payments/${new mongoose.Types.ObjectId().toString()}/refunds`,
    token,
    { amount: 10 }
  );
  assert.equal(res.status, 404);
  assert.equal(gatewayCalls.length, 0);
});

test('admin refund: ineligible payments return 400 and never call Stripe', async () => {
  resetGateway();
  const token = await signAppJwt(adminEmail);

  const failed = await seedValidPayment({ amount: 100, paymentStatus: 'FAILED' });
  const cancelled = await seedValidPayment({ amount: 100, paymentStatus: 'CANCELLED' });
  const ssl = await seedValidPayment({ amount: 100, gateway: 'sslcommerz' });
  const noStripeIds = await seedValidPayment({ amount: 100, includeStripeIds: false });

  for (const seeded of [failed, cancelled, ssl, noStripeIds]) {
    const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 10 });
    assert.equal(res.status, 400);
  }
  assert.equal(gatewayCalls.length, 0);
});

test('admin refund: disabled Stripe config returns 503 without secrets or gateway call', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const previous = env.paymentStripeEnabled;
  env.paymentStripeEnabled = false;
  try {
    const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 10 });
    assert.equal(res.status, 503);
    assert.equal(res.body.success, false);
    assert.doesNotMatch(JSON.stringify(res.body), /sk_test_|whsec_/);
    assert.equal(gatewayCalls.length, 0);
  } finally {
    env.paymentStripeEnabled = previous;
  }
});

/* ------------------------------------------------------------------------- */
/* Admin refund API — initiation, partial/full, accounting, concurrency       */
/* ------------------------------------------------------------------------- */

test('admin refund: partial succeeded refund uses poisha, persists append-only entry and reduces revenue once', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 1000 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({
    id: refundId,
    status: 'succeeded',
    amount: 25050,
    currency: 'bdt',
  });

  const before = await httpJson('GET', '/api/admin/payments?limit=50', token);
  const revenueBefore = before.body.data.totalValidRevenue as number;

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 250.5 });
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(typeof res.body.data.refundAttemptId, 'string');
  assert.equal(res.body.data.amount, 250.5);
  assert.equal(res.body.data.currency, 'BDT');
  assert.equal(res.body.data.status, 'succeeded');
  assert.equal(res.body.data.refundStatus, 'succeeded');
  assert.equal(res.body.data.refundAmount, 250.5);
  assert.equal(res.body.data.refundableAmount, 749.5);

  assert.equal(gatewayCalls.length, 1);
  const call = gatewayCalls[0]!;
  assert.equal(call.params.payment_intent, seeded.paymentIntentId);
  assert.equal(call.params.amount, 25050);
  assert.equal(call.params.currency, 'BDT');
  assert.deepEqual(call.params.metadata, {
    refundAttemptId: res.body.data.refundAttemptId,
    tranId: seeded.tranId,
  });
  assert.equal(call.options.idempotencyKey, `refund_${res.body.data.refundAttemptId}`);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.status, 'VALID');
  assert.equal(payment?.refunds.length, 1);
  const entry = payment?.refunds[0];
  assert.equal(entry?.status, 'succeeded');
  assert.equal(entry?.amount, 250.5);
  assert.equal(entry?.gatewayRefundId, refundId);
  assert.equal(entry?.gatewayIdempotencyKey, call.options.idempotencyKey);
  assert.equal(entry?.initiatedBy, adminEmail);
  assert.ok(entry?.verifiedAt instanceof Date);
  assert.deepEqual(entry?.stripeEventIds, []);
  assert.equal(payment?.refundStatus, 'succeeded');
  assert.equal(payment?.refundAmount, 250.5);

  const order = await OrderModel.findById(seeded.orderId).lean();
  assert.equal(order?.status, 'cancelled');
  assert.equal(order?.paymentStatus, 'refund_pending');

  const afterRes = await httpJson('GET', '/api/admin/payments?limit=50', token);
  assert.equal(Math.round((revenueBefore - afterRes.body.data.totalValidRevenue) * 100), 25050);

  const buyerRes = await httpJson('GET', '/api/payments/my', await signAppJwt(buyerEmail));
  const buyerEntry = buyerRes.body.data.payments.find((p: any) => p.id === seeded.paymentId);
  assert.equal(buyerEntry.refundStatus, 'succeeded');
  assert.equal(buyerEntry.refundAmount, 250.5);
  assert.equal(buyerEntry.refunds.length, 1);
  assert.deepEqual(Object.keys(buyerEntry.refunds[0]).sort(), [
    'amount',
    'createdAt',
    'refundAttemptId',
    'status',
  ]);
});

test('admin refund: excess amount returns 400 and does not push an entry', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100.01 });
  assert.equal(res.status, 400);
  assert.equal(gatewayCalls.length, 0);
  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 0);
});

test('admin refund: multiple partials on poisha reach exact full refund and set order refunded', async () => {
  resetGateway();
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});

  const seeded = await seedValidPayment({ amount: 100.07 });
  const token = await signAppJwt(adminEmail);
  const succeededIds = [uid('re_test'), uid('re_test'), uid('re_test')];
  let index = 0;
  stripeRefundHandler = async (params) => ({
    id: succeededIds[index++]!,
    status: 'succeeded',
    amount: params.amount as number,
    currency: 'bdt',
  });

  // 10007 poisha = 3333 + 3333 + 3341 (exact sum, no float drift).
  const amounts = [33.33, 33.33, 33.41];
  let lastBody: any = null;
  for (const amount of amounts) {
    const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount });
    assert.equal(res.status, 201);
    lastBody = res.body.data;
  }

  assert.equal(lastBody.refundStatus, 'succeeded');
  assert.equal(lastBody.refundAmount, 100.07);
  assert.equal(lastBody.refundableAmount, 0);
  assert.equal(gatewayCalls.length, 3);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 3);
  assert.ok(payment?.refunds.every((entry) => entry.status === 'succeeded'));
  assert.equal(payment?.refundStatus, 'succeeded');
  assert.equal(payment?.refundAmount, 100.07);

  const order = await OrderModel.findById(seeded.orderId).lean();
  assert.equal(order?.paymentStatus, 'refunded');

  // Additional refund beyond full amount is rejected.
  const excess = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 0.01 });
  assert.equal(excess.status, 400);
  assert.equal(gatewayCalls.length, 3);

  // Fully refunded VALID payment no longer contributes to net valid revenue.
  const adminList = await httpJson('GET', '/api/admin/payments?limit=50', token);
  assert.equal(adminList.body.data.totalValidRevenue, 0);
});

test('admin refund: failed gateway result releases reservation, does not reduce revenue, and can be retried', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 500 });
  const token = await signAppJwt(adminEmail);
  const failedRefundId = uid('re_test');
  const succeededRefundId = uid('re_test');

  let callCount = 0;
  stripeRefundHandler = async (params) => {
    callCount += 1;
    return callCount === 1
      ? { id: failedRefundId, status: 'failed', amount: params.amount as number, failure_reason: 'insufficient_funds' }
      : { id: succeededRefundId, status: 'succeeded', amount: params.amount as number };
  };

  const before = await httpJson('GET', '/api/admin/payments?limit=50', token);
  const revenueBefore = before.body.data.totalValidRevenue as number;

  const failed = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 500 });
  assert.equal(failed.status, 201);
  assert.equal(failed.body.data.status, 'failed');
  assert.equal(failed.body.data.refundStatus, 'failed');
  assert.equal(failed.body.data.refundAmount, 0);
  assert.equal(failed.body.data.refundableAmount, 500);

  const afterFailed = await httpJson('GET', '/api/admin/payments?limit=50', token);
  assert.equal(afterFailed.body.data.totalValidRevenue, revenueBefore);

  const retry = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 500 });
  assert.equal(retry.status, 201);
  assert.equal(retry.body.data.status, 'succeeded');
  assert.equal(retry.body.data.refundAmount, 500);
  assert.equal(retry.body.data.refundableAmount, 0);
  assert.notEqual(retry.body.data.refundAttemptId, failed.body.data.refundAttemptId);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 2);
  assert.equal(payment?.refunds[0]?.status, 'failed');
  assert.equal(payment?.refunds[0]?.gatewayRefundId, failedRefundId);
  assert.equal(payment?.refunds[1]?.status, 'succeeded');
  assert.equal(payment?.refunds[1]?.gatewayRefundId, succeededRefundId);
  assert.equal(payment?.refundStatus, 'succeeded');
  assert.equal(payment?.refundAmount, 500);

  const order = await OrderModel.findById(seeded.orderId).lean();
  assert.equal(order?.paymentStatus, 'refunded');
});

test('admin refund: pending and ambiguous gateway outcomes hold the reservation without reducing revenue', async () => {
  resetGateway();
  const pendingSeed = await seedValidPayment({ amount: 200 });
  const throwSeed = await seedValidPayment({ amount: 300 });
  const token = await signAppJwt(adminEmail);

  const pendingRefundId = uid('re_test');
  stripeRefundHandler = async (params) => ({
    id: pendingRefundId,
    status: 'pending',
    amount: params.amount as number,
    currency: 'bdt',
  });

  const pending = await httpJson('POST', `/api/admin/payments/${pendingSeed.paymentId}/refunds`, token, { amount: 200 });
  assert.equal(pending.status, 201);
  assert.equal(pending.body.data.status, 'processing');
  assert.equal(pending.body.data.refundStatus, 'processing');
  assert.equal(pending.body.data.refundAmount, 0);
  // §10.6: refundableAmount = amount − Σ succeeded (in-flight still reserves it).
  assert.equal(pending.body.data.refundableAmount, 200);

  const pendingExcess = await httpJson('POST', `/api/admin/payments/${pendingSeed.paymentId}/refunds`, token, { amount: 0.01 });
  assert.equal(pendingExcess.status, 400);

  stripeRefundHandler = async () => {
    throw new Error('Simulated network timeout; no secret details.');
  };
  const ambiguous = await httpJson('POST', `/api/admin/payments/${throwSeed.paymentId}/refunds`, token, { amount: 300 });
  assert.equal(ambiguous.status, 201);
  assert.equal(ambiguous.body.data.status, 'processing');
  assert.equal(ambiguous.body.data.refundStatus, 'processing');

  const before = await httpJson('GET', '/api/admin/payments?limit=50', token);
  const revenueBefore = before.body.data.totalValidRevenue as number;
  const pendingPayment = await PaymentModel.findById(pendingSeed.paymentId).lean();
  const throwPayment = await PaymentModel.findById(throwSeed.paymentId).lean();
  assert.equal(pendingPayment?.refunds[0]?.gatewayRefundId, pendingRefundId);
  assert.equal(pendingPayment?.refundAmount, 0);
  assert.equal(throwPayment?.refunds[0]?.gatewayResponse?.['errorType'], 'Error');
  assert.equal(throwPayment?.refundAmount, 0);
  assert.equal((await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue, revenueBefore);

  // Authoritative webhook later settles the pending attempt once.
  const settlement = signedEvent('refund.updated', {
    ...stripeRefundObject({
      id: pendingRefundId,
      amount: 20000,
      payment_intent: pendingSeed.paymentIntentId,
      charge: pendingSeed.chargeId,
      metadata: { refundAttemptId: pending.body.data.refundAttemptId, tranId: pendingSeed.tranId },
    }),
  });
  const webhook = await httpWebhook(settlement);
  assert.equal(webhook.status, 200);
  assert.deepEqual(webhook.body, { received: true });

  const settled = await PaymentModel.findById(pendingSeed.paymentId).lean();
  assert.equal(settled?.refunds.length, 1);
  assert.equal(settled?.refunds[0]?.status, 'succeeded');
  assert.ok(settled?.refunds[0]?.verifiedAt instanceof Date);
  assert.deepEqual(settled?.refunds[0]?.stripeEventIds, [settlement.id]);
  assert.equal(settled?.refundAmount, 200);
  assert.equal((await OrderModel.findById(pendingSeed.orderId).lean())?.paymentStatus, 'refunded');

  const after = await httpJson('GET', '/api/admin/payments?limit=50', token);
  assert.equal(Math.round((revenueBefore - after.body.data.totalValidRevenue) * 100), 20000);
});

test('admin refund: concurrent requests cannot over-refund (atomic reservation)', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);

  stripeRefundHandler = async (params) => {
    // Overlap both requests to exercise the atomic remainder re-check.
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 120));
    return {
      id: uid('re_test'),
      status: 'succeeded',
      amount: params.amount as number,
    };
  };

  const results = await Promise.all([
    httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 60 }),
    httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 60 }),
  ]);

  assert.deepEqual(results.map((r) => r.status).sort(), [201, 400]);
  assert.equal(gatewayCalls.length, 1);
  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.amount, 60);
  assert.equal(payment?.refundAmount, 60);
});

/* ------------------------------------------------------------------------- */
/* Refund webhooks — signature, idempotency, ordering, ownership              */
/* ------------------------------------------------------------------------- */

test('webhook: invalid or missing signature returns 400 and writes nothing', async () => {
  resetGateway();
  const seeded = await seedValidPayment({
    amount: 100,
    refunds: [
      makeRefundEntry({ refundAttemptId: 'attempt_sig', amount: 100, status: 'processing' }),
    ],
  });
  const event = signedEvent('refund.updated', stripeRefundObject({
    amount: 10000,
    payment_intent: seeded.paymentIntentId,
    metadata: { refundAttemptId: 'attempt_sig' },
  }));

  const badSig = await httpWebhook(event, 't=123,v1=deadbeef');
  assert.equal(badSig.status, 400);
  const noSig = await fetch(`${baseUrl}/api/payments/webhooks/stripe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: event.payload,
  });
  assert.equal(noSig.status, 400);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds[0]?.status, 'processing');
  assert.equal(payment?.refunds[0]?.gatewayRefundId, undefined);
  assert.deepEqual(payment?.refunds[0]?.stripeEventIds, []);
});

test('webhook: refund.created matched by metadata promotes and duplicate event is a no-op', async () => {
  resetGateway();
  const seeded = await seedValidPayment({
    amount: 120.55,
    refunds: [
      makeRefundEntry({
        refundAttemptId: 'attempt_meta',
        amount: 120.55,
        status: 'processing',
        gatewayIdempotencyKey: 'refund_attempt_meta',
      }),
    ],
  });
  const refundId = uid('re_test');
  const created = signedEvent('refund.created', stripeRefundObject({
    id: refundId,
    amount: 12055,
    status: 'pending',
    payment_intent: seeded.paymentIntentId,
    metadata: { refundAttemptId: 'attempt_meta', tranId: seeded.tranId },
  }));

  const first = await httpWebhook(created);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { received: true });

  const duplicate = await httpWebhook(created);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(duplicate.body, { received: true });

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.gatewayRefundId, refundId);
  assert.equal(payment?.refunds[0]?.status, 'processing');
  assert.deepEqual(payment?.refunds[0]?.stripeEventIds, [created.id]);
  assert.equal(payment?.refundStatus, 'processing');
  assert.equal(payment?.refundAmount, 0);
});

test('webhook: cross-event, out-of-order, and charge.refunded never double-count or downgrade success', async () => {
  resetGateway();
  const seeded = await seedValidPayment({
    amount: 120.55,
    refunds: [
      makeRefundEntry({
        refundAttemptId: 'attempt_order',
        amount: 120.55,
        status: 'processing',
      }),
    ],
  });
  const refundId = uid('re_test');
  const shared = {
    id: refundId,
    amount: 12055,
    payment_intent: seeded.paymentIntentId,
    charge: seeded.chargeId,
    metadata: { refundAttemptId: 'attempt_order', tranId: seeded.tranId },
  };

  const token = await signAppJwt(adminEmail);
  const revenueBefore = (await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue as number;

  const updated = signedEvent('refund.updated', stripeRefundObject({ ...shared, status: 'succeeded' }));
  const failed = signedEvent('refund.failed', stripeRefundObject({ ...shared, status: 'failed' }));
  const chargeRefunded = signedEvent('charge.refunded', {
    id: uid('ch_test'),
    object: 'charge',
    payment_intent: seeded.paymentIntentId,
    amount: 12055,
    amount_refunded: 12055,
    refunded: true,
  });

  assert.equal((await httpWebhook(updated)).status, 200);
  assert.equal((await httpWebhook(failed)).status, 200);
  assert.equal((await httpWebhook(chargeRefunded)).status, 200);
  assert.equal((await httpWebhook(updated)).status, 200);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'succeeded');
  assert.ok(payment?.refunds[0]?.verifiedAt instanceof Date);
  assert.equal(payment?.refundStatus, 'succeeded');
  assert.equal(payment?.refundAmount, 120.55);
  assert.deepEqual(payment?.refunds[0]?.stripeEventIds, [updated.id, failed.id]);
  assert.equal((await OrderModel.findById(seeded.orderId).lean())?.paymentStatus, 'refunded');

  const revenueAfter = (await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue as number;
  assert.equal(Math.round((revenueBefore - revenueAfter) * 100), 12055);
});

test('webhook: unknown/unheld payments are ignored, unmatched relevant refund returns 500', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });

  const unknown = signedEvent('refund.updated', stripeRefundObject({
    amount: 10000,
    payment_intent: uid('pi_other'),
    charge: uid('ch_other'),
    metadata: { refundAttemptId: 'nope' },
  }));
  assert.equal((await httpWebhook(unknown)).status, 200);

  const tranMismatch = signedEvent('refund.updated', stripeRefundObject({
    amount: 10000,
    payment_intent: seeded.paymentIntentId,
    metadata: { refundAttemptId: 'nope', tranId: 'KH-OTHER' },
  }));
  assert.equal((await httpWebhook(tranMismatch)).status, 200);

  const unmatched = signedEvent('refund.updated', stripeRefundObject({
    amount: 10000,
    payment_intent: seeded.paymentIntentId,
    metadata: { refundAttemptId: 'attempt_missing' },
  }));
  assert.equal((await httpWebhook(unmatched)).status, 500);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 0);
  assert.equal(payment?.refundAmount, 0);
});

test('webhook: informational checkout session events acknowledge without any mutation; payment_intent behavior unchanged', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 250 });

  for (const type of [
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
    'checkout.session.async_payment_failed',
  ]) {
    const session = signedEvent(type, {
      id: uid('cs_test'),
      object: 'checkout.session',
      payment_intent: seeded.paymentIntentId,
    });
    assert.equal((await httpWebhook(session)).status, 200);
  }

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.stripeSessionId, undefined);
  assert.equal(payment?.status, 'VALID');
  assert.equal(payment?.refunds.length, 0);

  // Existing payment_intent.succeeded behavior: existing VALID payment is a
  // no-op (no downgrade, no order change).
  const piEvent = signedEvent('payment_intent.succeeded', {
    id: uid('pi_test'),
    object: 'payment_intent',
    status: 'succeeded',
    currency: 'bdt',
    amount: 25000,
    latest_charge: seeded.chargeId,
    metadata: {
      orderId: seeded.orderId,
      tran_id: seeded.tranId,
      buyerEmail,
    },
  });
  assert.equal((await httpWebhook(piEvent)).status, 200);
  assert.equal((await PaymentModel.findById(seeded.paymentId).lean())?.stripeChargeId, seeded.chargeId);
  const order = await OrderModel.findById(seeded.orderId).lean();
  assert.equal(order?.status, 'cancelled');
  assert.equal(order?.paymentStatus, 'refund_pending');
});

/* ------------------------------------------------------------------------- */
/* Step 12.7.2 — Corrections D1–D4                                            */
/* ------------------------------------------------------------------------- */

test('D4: only cancelled/refund_pending orders are eligible; confirmed/paid is rejected', async () => {
  resetGateway();
  const token = await signAppJwt(adminEmail);
  const eligible = await seedValidPayment({ amount: 100 });
  const ineligible = [
    await seedValidPayment({ amount: 100, orderStatus: 'confirmed', orderPaymentStatus: 'paid' }),
    await seedValidPayment({ amount: 100, orderStatus: 'pending', orderPaymentStatus: 'unpaid' }),
    await seedValidPayment({ amount: 100, orderStatus: 'cancelled', orderPaymentStatus: 'paid' }),
    await seedValidPayment({ amount: 100, orderStatus: 'cancelled', orderPaymentStatus: 'refunded' }),
  ];

  for (const seeded of ineligible) {
    const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 10 });
    assert.equal(res.status, 400);
    const payment = await PaymentModel.findById(seeded.paymentId).lean();
    assert.equal(payment?.refunds.length, 0);
    assert.equal(payment?.refundAmount, 0);
    assert.equal(payment?.refundStatus, undefined);
    const order = await OrderModel.findById(seeded.orderId).lean();
    assert.equal(order?.status, seeded.orderStatus);
    assert.equal(order?.paymentStatus, seeded.orderPaymentStatus);
  }
  assert.equal(gatewayCalls.length, 0);

  stripeRefundHandler = async (params) => ({
    id: uid('re_test'),
    status: 'succeeded',
    amount: params.amount as number,
  });
  const ok = await httpJson('POST', `/api/admin/payments/${eligible.paymentId}/refunds`, token, { amount: 10 });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.status, 'succeeded');
  assert.equal((await OrderModel.findById(eligible.orderId).lean())?.paymentStatus, 'refund_pending');
});

test('D1: derived summary recomputed inside reservation transaction survives a concurrent settlement', async () => {
  resetGateway();
  const seeded = await seedValidPayment({
    amount: 100,
    refunds: [
      makeRefundEntry({
        refundAttemptId: 'attempt_competing',
        amount: 40,
        status: 'processing',
      }),
    ],
  });
  await PaymentModel.updateOne(
    { _id: seeded.paymentId },
    { $set: { refundStatus: 'processing', refundAmount: 0 } }
  );
  const token = await signAppJwt(adminEmail);
  stripeRefundHandler = async (params) => ({
    id: uid('re_test'),
    status: 'pending',
    amount: params.amount as number,
  });

  const mongooseOverride = mongoose as unknown as {
    startSession: (...args: any[]) => Promise<mongoose.ClientSession>;
  };
  const paymentOverride = PaymentModel as unknown as {
    updateOne: (...args: any[]) => any;
  };
  const originalStartSession = mongooseOverride.startSession;
  const originalUpdateOne = paymentOverride.updateOne;
  let settlementInjected = false;
  let snapshotAfterReservation: any = null;

  mongooseOverride.startSession = async () => {
    if (!settlementInjected) {
      settlementInjected = true;
      // A competing verified settlement commits after initiatePaymentRefund's
      // pre-read but before its reservation transaction begins.
      await originalUpdateOne.call(
        PaymentModel,
        { _id: seeded.paymentId, 'refunds.refundAttemptId': 'attempt_competing' },
        {
          $set: {
            'refunds.$[entry].status': 'succeeded',
            'refunds.$[entry].verifiedAt': new Date(),
            refundStatus: 'succeeded',
            refundAmount: 40,
          },
        },
        { arrayFilters: [{ 'entry.refundAttemptId': 'attempt_competing' }] }
      );
    }
    return originalStartSession.call(mongoose);
  };
  paymentOverride.updateOne = async (...args: any[]) => {
    const update = args[1] as Record<string, unknown> | undefined;
    if (
      (update?.$set as Record<string, unknown> | undefined)?.[
        'refunds.$[entry].status'
      ] === 'processing'
    ) {
      // Step 2 dispatch update: snapshot the stored summary right after the
      // reservation transaction committed, before Step 4 can recompute it.
      snapshotAfterReservation = await PaymentModel.findById(seeded.paymentId).lean();
    }
    return originalUpdateOne.apply(PaymentModel, args);
  };

  try {
    const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 20 });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, 'processing');
    assert.equal(res.body.data.refundAmount, 40);
    assert.equal(res.body.data.refundStatus, 'processing');
  } finally {
    mongooseOverride.startSession = originalStartSession;
    paymentOverride.updateOne = originalUpdateOne;
  }

  assert.ok(settlementInjected);
  assert.ok(snapshotAfterReservation);
  assert.equal(snapshotAfterReservation.refundAmount, 40);
  assert.equal(snapshotAfterReservation.refundStatus, 'processing');
  assert.equal(snapshotAfterReservation.refunds.length, 2);
  const snapshotStatuses = snapshotAfterReservation.refunds
    .map((entry: any) => entry.status)
    .sort();
  assert.ok(
    (snapshotStatuses[0] === 'pending' || snapshotStatuses[0] === 'processing') &&
      snapshotStatuses[1] === 'succeeded',
    `Unexpected reservation snapshot statuses: ${snapshotStatuses.join(',')}`
  );
  const finalPayment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.deepEqual(
    finalPayment?.refunds.map((entry) => entry.status).sort(),
    ['processing', 'succeeded']
  );

  // Atomic reservation still excludes both succeeded and in-flight amounts.
  const excess = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 45 });
  assert.equal(excess.status, 400);
  assert.equal(gatewayCalls.length, 1);
});

test('D2: definitive Stripe rejection settles failed, releases reservation and allows retry', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const before = (await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue as number;

  stripeRefundHandler = async () => {
    throw new Stripe.errors.StripeInvalidRequestError({
      message: 'sk_test_secret_detail_must_not_leak',
      statusCode: 400,
      type: 'invalid_request_error',
      code: 'resource_missing',
    });
  };
  const rejected = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  assert.equal(rejected.status, 201);
  assert.equal(rejected.body.data.status, 'failed');
  assert.equal(rejected.body.data.refundStatus, 'failed');
  assert.equal(rejected.body.data.refundAmount, 0);
  assert.equal(rejected.body.data.refundableAmount, 100);
  assert.doesNotMatch(JSON.stringify(rejected.body), /sk_test_|resource_missing/);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'failed');
  assert.equal(payment?.refunds[0]?.gatewayResponse?.['errorType'], 'StripeInvalidRequestError');
  assert.equal(payment?.refundStatus, 'failed');
  assert.equal(payment?.refundAmount, 0);
  assert.equal((await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue, before);

  stripeRefundHandler = async (params) => ({
    id: uid('re_test'),
    status: 'succeeded',
    amount: params.amount as number,
  });
  const retry = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  assert.equal(retry.status, 201);
  assert.equal(retry.body.data.status, 'succeeded');
  assert.notEqual(retry.body.data.refundAttemptId, rejected.body.data.refundAttemptId);
  const settled = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(settled?.refunds.length, 2);
  assert.equal(settled?.refunds[0]?.status, 'failed');
  assert.equal(settled?.refunds[1]?.status, 'succeeded');
  assert.equal(settled?.refundAmount, 100);
});

test('D2: 5xx, connection errors and network failures stay processing and hold reservation', async () => {
  resetGateway();
  const token = await signAppJwt(adminEmail);
  const seeds = [
    await seedValidPayment({ amount: 100 }),
    await seedValidPayment({ amount: 200 }),
    await seedValidPayment({ amount: 300 }),
  ];
  const errors = [
    new Stripe.errors.StripeAPIError({ message: 'Stripe 5xx', statusCode: 500 }),
    new Stripe.errors.StripeConnectionError({ message: 'Connection reset' }),
    new TypeError('fetch failed'),
  ];

  for (let i = 0; i < errors.length; i += 1) {
    const seed = seeds[i]!;
    const error = errors[i]!;
    stripeRefundHandler = async () => {
      throw error;
    };
    const res = await httpJson('POST', `/api/admin/payments/${seed.paymentId}/refunds`, token, { amount: 10 });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, 'processing');
    assert.equal(res.body.data.refundStatus, 'processing');
    const payment = await PaymentModel.findById(seed.paymentId).lean();
    assert.equal(payment?.refunds[0]?.status, 'processing');
    assert.equal(payment?.refundAmount, 0);

    // The 10 BDT reservation remains held.
    const excess = await httpJson('POST', `/api/admin/payments/${seed.paymentId}/refunds`, token, {
      amount: seed.amount - 5,
    });
    assert.equal(excess.status, 400);
    assert.equal((await PaymentModel.findById(seed.paymentId).lean())?.refunds.length, 1);
  }
  assert.equal(gatewayCalls.length, 3);
});

test('D2: later webhook settles an ambiguous attempt without re-dispatch', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 150 });
  const token = await signAppJwt(adminEmail);
  const before = (await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue as number;

  stripeRefundHandler = async () => {
    throw new Stripe.errors.StripeConnectionError({ message: 'Connection reset before response' });
  };
  const initial = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 150 });
  assert.equal(initial.status, 201);
  assert.equal(initial.body.data.status, 'processing');
  const attemptId = initial.body.data.refundAttemptId;
  assert.equal(gatewayCalls.length, 1);

  const refundId = uid('re_test');
  const settlement = signedEvent('refund.updated', stripeRefundObject({
    id: refundId,
    amount: 15000,
    status: 'succeeded',
    payment_intent: seeded.paymentIntentId,
    charge: seeded.chargeId,
    metadata: { refundAttemptId: attemptId, tranId: seeded.tranId },
  }));
  assert.equal((await httpWebhook(settlement)).status, 200);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'succeeded');
  assert.equal(payment?.refunds[0]?.gatewayRefundId, refundId);
  assert.equal(payment?.refunds[0]?.gatewayIdempotencyKey, `refund_${attemptId}`);
  assert.deepEqual(payment?.refunds[0]?.stripeEventIds, [settlement.id]);
  assert.equal(payment?.refundAmount, 150);
  assert.equal(payment?.refundStatus, 'succeeded');
  assert.equal((await OrderModel.findById(seeded.orderId).lean())?.paymentStatus, 'refunded');
  const after = (await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue as number;
  assert.equal(Math.round((before - after) * 100), 15000);
  assert.equal(gatewayCalls.length, 1);
});

test('D2: stale failed event cannot downgrade a successful refund', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 80 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');
  stripeRefundHandler = async () => ({ id: refundId, status: 'succeeded', amount: 8000 });

  const ok = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 80 });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.status, 'succeeded');
  const attemptId = ok.body.data.refundAttemptId;

  const staleFailed = signedEvent('refund.failed', stripeRefundObject({
    id: refundId,
    amount: 8000,
    status: 'failed',
    payment_intent: seeded.paymentIntentId,
    metadata: { refundAttemptId: attemptId, tranId: seeded.tranId },
  }));
  assert.equal((await httpWebhook(staleFailed)).status, 200);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds[0]?.status, 'succeeded');
  assert.equal(payment?.refundStatus, 'succeeded');
  assert.equal(payment?.refundAmount, 80);
  assert.deepEqual(payment?.refunds[0]?.stripeEventIds, [staleFailed.id]);
  assert.equal((await OrderModel.findById(seeded.orderId).lean())?.paymentStatus, 'refunded');
});

/* ------------------------------------------------------------------------- */
/* Step 12.7.4 — D2 Stripe error classification corrections                   */
/* ------------------------------------------------------------------------- */

async function assertAmbiguousRetryBlocked(
  seeded: Awaited<ReturnType<typeof seedValidPayment>>,
  token: string,
): Promise<void> {
  const excess = await httpJson(
    'POST',
    `/api/admin/payments/${seeded.paymentId}/refunds`,
    token,
    { amount: seeded.amount - 5 },
  );
  assert.equal(excess.status, 400);
  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
}

test('D2: StripeRateLimitError remains processing and holds the reservation', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);

  stripeRefundHandler = async () => {
    throw new Stripe.errors.StripeRateLimitError({
      message: 'Too many requests',
      statusCode: 429,
      type: 'rate_limit',
      code: 'rate_limit',
    });
  };

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 10 });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, 'processing');
  assert.equal(res.body.data.refundStatus, 'processing');
  assert.equal(res.body.data.refundAmount, 0);
  assert.equal(res.body.data.refundableAmount, seeded.amount);
  assert.doesNotMatch(JSON.stringify(res.body), /rate_limit|retry/);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'processing');
  assert.equal(payment?.refunds[0]?.gatewayResponse?.['errorType'], 'StripeRateLimitError');
  assert.equal(payment?.refundAmount, 0);

  // Reservation held: excess request blocked, no second Stripe call.
  await assertAmbiguousRetryBlocked(seeded, token);
  assert.equal(gatewayCalls.length, 1);
});

test('D2: StripeIdempotencyError remains processing and holds the reservation', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);

  stripeRefundHandler = async () => {
    throw new Stripe.errors.StripeIdempotencyError({
      message: 'Idempotency key in use',
      statusCode: 400,
      type: 'idempotency_error',
      code: 'idempotency_key_in_use',
    });
  };

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 10 });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, 'processing');
  assert.equal(res.body.data.refundStatus, 'processing');
  assert.equal(res.body.data.refundAmount, 0);
  assert.equal(res.body.data.refundableAmount, seeded.amount);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'processing');
  assert.equal(payment?.refunds[0]?.gatewayResponse?.['errorType'], 'StripeIdempotencyError');
  assert.equal(payment?.refundAmount, 0);

  await assertAmbiguousRetryBlocked(seeded, token);
  assert.equal(gatewayCalls.length, 1);
});

test('D2: HTTP 409 Conflict remains processing and holds the reservation', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);

  stripeRefundHandler = async () => {
    throw new Stripe.errors.StripeError({
      message: 'Conflict with another request',
      statusCode: 409,
      type: 'invalid_request_error',
    } as any);
  };

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 10 });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, 'processing');
  assert.equal(res.body.data.refundStatus, 'processing');
  assert.equal(res.body.data.refundAmount, 0);
  assert.equal(res.body.data.refundableAmount, seeded.amount);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'processing');
  assert.equal(payment?.refunds[0]?.gatewayResponse?.['errorType'], 'StripeError');
  assert.equal(payment?.refundAmount, 0);

  await assertAmbiguousRetryBlocked(seeded, token);
  assert.equal(gatewayCalls.length, 1);
});

test('D2: HTTP 429 Too Many Requests remains processing and holds the reservation', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);

  stripeRefundHandler = async () => {
    throw new Stripe.errors.StripeAPIError({
      message: 'Rate limited',
      statusCode: 429,
      type: 'api_error',
    });
  };

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 10 });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, 'processing');
  assert.equal(res.body.data.refundStatus, 'processing');
  assert.equal(res.body.data.refundAmount, 0);
  assert.equal(res.body.data.refundableAmount, seeded.amount);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'processing');
  assert.equal(payment?.refundAmount, 0);

  await assertAmbiguousRetryBlocked(seeded, token);
  assert.equal(gatewayCalls.length, 1);
});

test('D2: definitive rejection still marks failed and permits a safe new attempt', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const before = (await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue as number;

  stripeRefundHandler = async () => {
    throw new Stripe.errors.StripeInvalidRequestError({
      message: 'resource missing',
      statusCode: 400,
      type: 'invalid_request_error',
      code: 'resource_missing',
    });
  };
  const rejected = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  assert.equal(rejected.status, 201);
  assert.equal(rejected.body.data.status, 'failed');
  assert.equal(rejected.body.data.refundStatus, 'failed');
  assert.equal(rejected.body.data.refundAmount, 0);
  assert.equal(rejected.body.data.refundableAmount, 100);
  assert.doesNotMatch(JSON.stringify(rejected.body), /resource_missing/);

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'failed');
  assert.equal(payment?.refundStatus, 'failed');
  assert.equal(payment?.refundAmount, 0);
  assert.equal((await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue, before);

  stripeRefundHandler = async (params) => ({
    id: uid('re_test'),
    status: 'succeeded',
    amount: params.amount as number,
  });
  const retry = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  assert.equal(retry.status, 201);
  assert.equal(retry.body.data.status, 'succeeded');
  assert.notEqual(retry.body.data.refundAttemptId, rejected.body.data.refundAttemptId);
  assert.equal(gatewayCalls.length, 2);

  const settled = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(settled?.refunds.length, 2);
  assert.equal(settled?.refunds[0]?.status, 'failed');
  assert.equal(settled?.refunds[1]?.status, 'succeeded');
  assert.equal(settled?.refundAmount, 100);
});

test('D2: ambiguous webhook settlement still works without redispatch', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 150 });
  const token = await signAppJwt(adminEmail);
  const before = (await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue as number;

  stripeRefundHandler = async () => {
    throw new Stripe.errors.StripeConnectionError({ message: 'Connection reset before response' });
  };
  const initial = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 150 });
  assert.equal(initial.status, 201);
  assert.equal(initial.body.data.status, 'processing');
  const attemptId = initial.body.data.refundAttemptId;
  assert.equal(gatewayCalls.length, 1);
  assert.equal(initial.body.data.refundableAmount, 150);

  const paymentAfterInit = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(paymentAfterInit?.refunds[0]?.status, 'processing');
  assert.equal(paymentAfterInit?.refunds[0]?.gatewayIdempotencyKey, `refund_${attemptId}`);

  const refundId = uid('re_test');
  const settlement = signedEvent('refund.updated', stripeRefundObject({
    id: refundId,
    amount: 15000,
    status: 'succeeded',
    payment_intent: seeded.paymentIntentId,
    charge: seeded.chargeId,
    metadata: { refundAttemptId: attemptId, tranId: seeded.tranId },
  }));
  assert.equal((await httpWebhook(settlement)).status, 200);

  const settled = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(settled?.refunds.length, 1);
  assert.equal(settled?.refunds[0]?.status, 'succeeded');
  assert.equal(settled?.refunds[0]?.gatewayRefundId, refundId);
  assert.equal(settled?.refunds[0]?.gatewayIdempotencyKey, `refund_${attemptId}`);
  assert.deepEqual(settled?.refunds[0]?.stripeEventIds, [settlement.id]);
  assert.equal(settled?.refundAmount, 150);
  assert.equal(settled?.refundStatus, 'succeeded');
  assert.equal((await OrderModel.findById(seeded.orderId).lean())?.paymentStatus, 'refunded');
  const after = (await httpJson('GET', '/api/admin/payments?limit=50', token)).body.data.totalValidRevenue as number;
  assert.equal(Math.round((before - after) * 100), 15000);
  assert.equal(gatewayCalls.length, 1);
});
/* ------------------------------------------------------------------------- */
/* Step 12.8.2 � Direct retrieval reconciliation                             */
/* ------------------------------------------------------------------------- */

test('Reconcile: direct retrieval success settles succeeded', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  assert.equal(initiated.status, 201);
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async (id) => ({
    id,
    status: 'succeeded',
    amount: 10000,
    currency: 'bdt',
    payment_intent: seeded.paymentIntentId,
    charge: seeded.chargeId,
    metadata: { refundAttemptId: attemptId },
  });

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, 'settled');
  assert.equal(res.body.data.status, 'succeeded');

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds[0]?.status, 'succeeded');
  assert.equal(payment?.refundAmount, 100);
  assert.equal((await OrderModel.findById(seeded.orderId).lean())?.paymentStatus, 'refunded');
  assert.equal(gatewayCalls.length, 1);
});

test('Reconcile: direct retrieval failed settles failed', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async (id) => ({ id, status: 'failed', amount: 10000, currency: 'bdt', failure_reason: 'insufficient_funds' });

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, 'settled');
  assert.equal(res.body.data.status, 'failed');

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds[0]?.status, 'failed');
  assert.equal(payment?.refundAmount, 0);
});

test('Reconcile: pending/requires_action stays processing', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  for (const status of ['pending', 'requires_action']) {
    stripeRetrieveHandler = async (id) => ({ id, status, amount: 10000, currency: 'bdt', payment_intent: seeded.paymentIntentId, charge: seeded.chargeId, metadata: { refundAttemptId: attemptId } });
    const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.outcome, 'settled');
    assert.equal(res.body.data.status, 'processing');
    const payment = await PaymentModel.findById(seeded.paymentId).lean();
    assert.equal(payment?.refunds[0]?.status, 'processing');
  }
});

test('Reconcile: ownership mismatch stays inconclusive', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async () => ({ id: refundId, status: 'succeeded', amount: 10000, currency: 'bdt', payment_intent: uid('pi_other'), charge: uid('ch_other'), metadata: { refundAttemptId: attemptId } });
  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, 'inconclusive');
  assert.equal(res.body.data.reason, 'ownership_mismatch');
  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds[0]?.status, 'processing');
});

test('Reconcile: amount mismatch stays inconclusive', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async () => ({ id: refundId, status: 'succeeded', amount: 5000, currency: 'bdt', payment_intent: seeded.paymentIntentId, charge: seeded.chargeId, metadata: { refundAttemptId: attemptId } });
  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, 'inconclusive');
  assert.equal(res.body.data.reason, 'amount_mismatch');
});

test('Reconcile: currency mismatch stays inconclusive', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async () => ({ id: refundId, status: 'succeeded', amount: 10000, currency: 'usd', payment_intent: seeded.paymentIntentId, charge: seeded.chargeId, metadata: { refundAttemptId: attemptId } });
  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, 'inconclusive');
  assert.equal(res.body.data.reason, 'currency_mismatch');
});

test('Reconcile: metadata mismatch stays inconclusive', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async () => ({ id: refundId, status: 'succeeded', amount: 10000, currency: 'bdt', payment_intent: seeded.paymentIntentId, charge: seeded.chargeId, metadata: { refundAttemptId: 'other_attempt' } });
  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, 'inconclusive');
  assert.equal(res.body.data.reason, 'metadata_mismatch');
});

test('Reconcile: missing gatewayRefundId returns inconclusive', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100, refunds: [makeRefundEntry({ refundAttemptId: 'attempt_no_key', amount: 50, status: 'processing' })] });
  const token = await signAppJwt(adminEmail);

  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/attempt_no_key/reconcile`, token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, 'inconclusive');
  assert.equal(res.body.data.reason, 'no_gateway_refund_id');
  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds[0]?.status, 'processing');
});

test('Reconcile: Stripe retrieval error stays processing', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async () => { throw new Stripe.errors.StripeConnectionError({ message: 'Connection reset' }); };
  const res = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, 'inconclusive');
  assert.equal(res.body.data.reason, 'retrieval_failed');
  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds[0]?.status, 'processing');
});

test('Reconcile: duplicate reconciliation is idempotent', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async (id) => ({ id, status: 'succeeded', amount: 10000, currency: 'bdt', payment_intent: seeded.paymentIntentId, charge: seeded.chargeId, metadata: { refundAttemptId: attemptId } });

  const first = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(first.status, 200);
  assert.equal(first.body.data.outcome, 'settled');

  const second = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  assert.equal(second.status, 200);
  assert.equal(second.body.data.outcome, 'unchanged');
  assert.equal(second.body.data.reason, 'already_settled');

  const payment = await PaymentModel.findById(seeded.paymentId).lean();
  assert.equal(payment?.refunds.length, 1);
  assert.equal(payment?.refunds[0]?.status, 'succeeded');
});

test('Reconcile: no second refund dispatch', async () => {
  resetGateway();
  const seeded = await seedValidPayment({ amount: 100 });
  const token = await signAppJwt(adminEmail);
  const refundId = uid('re_test');

  stripeRefundHandler = async () => ({ id: refundId, status: 'pending', amount: 10000, currency: 'bdt', metadata: { refundAttemptId: 'attempt_re' } });
  const initiated = await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds`, token, { amount: 100 });
  const attemptId = initiated.body.data.refundAttemptId;

  stripeRetrieveHandler = async (id) => ({ id, status: 'succeeded', amount: 10000, currency: 'bdt', payment_intent: seeded.paymentIntentId, charge: seeded.chargeId, metadata: { refundAttemptId: attemptId } });

  await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);
  await httpJson('POST', `/api/admin/payments/${seeded.paymentId}/refunds/${attemptId}/reconcile`, token);

  assert.equal(gatewayCalls.length, 1);
});
