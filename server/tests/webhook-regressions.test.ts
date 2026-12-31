import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Stripe from 'stripe';

/**
 * Stripe webhook regression tests (test-only).
 *
 * Focus: duplicate same-event delivery, malformed metadata on failed/canceled
 * events, expired-session handling, and inventory safety on duplicate success.
 *
 * Isolated DB: krishihat_webhook_regression_test
 * No real Stripe calls. Webhook signatures are generated locally with Stripe SDK.
 */

const TEST_DB_NAME = 'krishihat_webhook_regression_test';
const WEBHOOK_SECRET = 'whsec_test_signing_secret_for_webhook_regressions';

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

process.env['PORT'] = '4021';
process.env['MONGODB_URI'] = withTestDb(fileEnv['MONGODB_URI']!, TEST_DB_NAME);
process.env['CORS_ALLOWED_ORIGINS'] = 'http://localhost:3000';
process.env['BETTER_AUTH_SECRET'] = 'test-better-auth-secret-0123456789';
process.env['BETTER_AUTH_URL'] = 'http://localhost:4021';
process.env['TRUSTED_ORIGINS'] = 'http://localhost:3000';
process.env['GOOGLE_CLIENT_ID'] = 'test-client-id';
process.env['GOOGLE_CLIENT_SECRET'] = 'test-client-secret';
process.env['JWT_SECRET'] = 'test-jwt-secret-0123456789abcdef';
process.env['GEMINI_API_KEY'] = 'test-gemini-key';
process.env['PAYMENT_GATEWAY'] = 'stripe';
process.env['PAYMENT_STRIPE_ENABLED'] = 'true';
process.env['PAYMENT_STRIPE_TEST_MODE'] = 'true';
process.env['STRIPE_SECRET_KEY'] = 'sk_test_mocked_key_for_webhook_regressions';
process.env['STRIPE_WEBHOOK_SECRET'] = WEBHOOK_SECRET;
process.env['FRONTEND_URL'] = 'http://localhost:3000';

const { connectDatabase, disconnectDatabase } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { createAuth } = await import('../src/config/auth.js');
const { UserModel } = await import('../src/modules/user/user.model.js');
const { BatchModel } = await import('../src/modules/batch/batch.model.js');
const { OrderModel } = await import('../src/modules/order/order.model.js');
const { PaymentModel, ensurePaymentIndexes } = await import('../src/modules/payment/payment.model.js');

let server: import('node:http').Server;
let baseUrl: string;

const buyerEmail = 'webhook.regression.buyer@example.com';
const operatorEmail = 'webhook.regression.operator@example.com';

let eventSequence = 0;
function nextEventId(): string {
  eventSequence += 1;
  return `evt_reg_${randomUUID().replace(/-/g, '').slice(0, 16)}_${eventSequence}`;
}

function signedEvent(type: string, object: Record<string, unknown>, id = nextEventId()): { payload: string; signature: string; id: string } {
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

async function httpWebhook(event: { payload: string; signature: string }): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}/api/payments/webhooks/stripe`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'stripe-signature': event.signature,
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

async function seedBuyerAndOperator(): Promise<void> {
  await UserModel.create({ name: 'Buyer', email: buyerEmail, role: 'user', isVerified: true });
  await UserModel.create({ name: 'Operator', email: operatorEmail, role: 'operator', isVerified: true });
}

async function seedBatch(availableKg = 100): Promise<mongoose.Types.ObjectId> {
  const batch = await BatchModel.create({
    cropId: new mongoose.Types.ObjectId(),
    cropName: 'Mango',
    category: 'Fruit',
    title: 'Regression Mango Batch',
    description: 'batch description',
    image: 'https://example.com/mango.jpg',
    district: 'Rajshahi',
    harvestDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    totalKg: availableKg,
    availableKg,
    pricePerKg: 120,
    minOrderKg: 10,
    deliveryCharge: 50,
    status: 'open',
    operatorName: 'Operator',
    operatorEmail,
    farmName: 'Farm',
    createdAt: new Date(),
  });
  return batch._id;
}

async function seedPendingOrder(opts: {
  batchId: mongoose.Types.ObjectId;
  quantityKg?: number;
  totalAmount?: number;
  tranId?: string;
  status?: 'pending' | 'confirmed' | 'failed' | 'cancelled';
  paymentStatus?: 'unpaid' | 'paid' | 'refund_pending' | 'refunded';
}): Promise<any> {
  const quantityKg = opts.quantityKg ?? 10;
  const totalAmount = opts.totalAmount ?? 1250;
  return OrderModel.create({
    batchId: opts.batchId,
    batchTitle: 'Regression Mango Batch',
    cropName: 'Mango',
    image: 'https://example.com/mango.jpg',
    harvestDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    operatorEmail,
    farmName: 'Farm',
    buyerName: 'Buyer',
    buyerEmail,
    buyerPhone: '+8801310000001',
    deliveryAddress: 'Test address',
    deliveryDistrict: 'Rajshahi',
    quantityKg,
    pricePerKg: 120,
    deliveryCharge: 50,
    totalAmount,
    status: opts.status ?? 'pending',
    paymentStatus: opts.paymentStatus ?? 'unpaid',
    tranId: opts.tranId ?? uid('KH-REG'),
    review: null,
    createdAt: new Date(),
  });
}

function paymentIntentObject(order: any, status: 'succeeded' | 'requires_payment_method' | 'canceled'): Record<string, unknown> {
  return {
    id: uid('pi_reg'),
    object: 'payment_intent',
    status,
    currency: 'bdt',
    amount: Math.round(order.totalAmount * 100),
    latest_charge: uid('ch_reg'),
    metadata: {
      orderId: String(order._id),
      tran_id: order.tranId,
      buyerEmail: order.buyerEmail,
      batchId: String(order.batchId),
    },
  };
}

before(async () => {
  await connectDatabase(process.env['MONGODB_URI']!);
  await ensurePaymentIndexes();
  await clearTestCollections();
  await seedBuyerAndOperator();

  const auth = createAuth();
  const app = createApp(auth);
  await new Promise<void>((resolveListen) => {
    server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (typeof address === 'object' && address !== null) {
        baseUrl = `http://127.0.0.1:${address.port}`;
      }
      resolveListen();
    });
  });
});

after(async () => {
  await clearTestCollections();
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  await disconnectDatabase();
});

test('duplicate same payment_intent.succeeded event is acknowledged and does not double-apply', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250 });

  const event = signedEvent('payment_intent.succeeded', paymentIntentObject(order, 'succeeded'), 'evt_same_succeeded_1');

  const first = await httpWebhook(event);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { received: true });

  const second = await httpWebhook(event);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { received: true });

  const payments = await PaymentModel.find({ orderId: order._id }).lean();
  const validPayments = payments.filter((p) => p.status === 'VALID');
  assert.equal(validPayments.length, 1);
  assert.equal(validPayments[0]?.stripeEventId, 'evt_same_succeeded_1');

  const updatedOrder = await OrderModel.findById(order._id).lean();
  assert.equal(updatedOrder?.status, 'confirmed');
  assert.equal(updatedOrder?.paymentStatus, 'paid');

  const updatedBatch = await BatchModel.findById(batchId).lean();
  assert.equal(updatedBatch?.availableKg, 90);
});

test('duplicate same payment_intent.payment_failed event is acknowledged and does not create duplicate records', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250 });

  const event = signedEvent('payment_intent.payment_failed', paymentIntentObject(order, 'requires_payment_method'), 'evt_same_failed_1');

  const first = await httpWebhook(event);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { received: true });

  const second = await httpWebhook(event);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { received: true });

  const payments = await PaymentModel.find({ orderId: order._id }).lean();
  assert.equal(payments.length, 1);
  assert.equal(payments[0]?.status, 'FAILED');
  assert.equal(payments[0]?.stripeEventId, 'evt_same_failed_1');

  const updatedOrder = await OrderModel.findById(order._id).lean();
  assert.equal(updatedOrder?.status, 'failed');
  assert.equal(updatedOrder?.paymentStatus, 'unpaid');
});

test('duplicate same payment_intent.canceled event is acknowledged and does not create duplicate records', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250 });

  const event = signedEvent('payment_intent.canceled', paymentIntentObject(order, 'canceled'), 'evt_same_canceled_1');

  const first = await httpWebhook(event);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { received: true });

  const second = await httpWebhook(event);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { received: true });

  const payments = await PaymentModel.find({ orderId: order._id }).lean();
  assert.equal(payments.length, 1);
  assert.equal(payments[0]?.status, 'CANCELLED');
  assert.equal(payments[0]?.stripeEventId, 'evt_same_canceled_1');

  const updatedOrder = await OrderModel.findById(order._id).lean();
  assert.equal(updatedOrder?.status, 'failed');
  assert.equal(updatedOrder?.paymentStatus, 'unpaid');
});

test('payment_intent.payment_failed with malformed orderId is acknowledged safely (no mutation)', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250 });

  const event = signedEvent('payment_intent.payment_failed', {
    id: uid('pi_reg'),
    object: 'payment_intent',
    status: 'requires_payment_method',
    currency: 'bdt',
    amount: Math.round(order.totalAmount * 100),
    latest_charge: uid('ch_reg'),
    metadata: {
      orderId: 'not-a-valid-object-id',
      tran_id: order.tranId,
      buyerEmail: order.buyerEmail,
    },
  });

  const res = await httpWebhook(event);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { received: true });

  const payments = await PaymentModel.find({}).lean();
  assert.equal(payments.length, 0);

  const unchangedOrder = await OrderModel.findById(order._id).lean();
  assert.equal(unchangedOrder?.status, 'pending');
  assert.equal(unchangedOrder?.paymentStatus, 'unpaid');
});

test('payment_intent.canceled with malformed orderId is acknowledged safely (no mutation)', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250 });

  const event = signedEvent('payment_intent.canceled', {
    id: uid('pi_reg'),
    object: 'payment_intent',
    status: 'canceled',
    currency: 'bdt',
    amount: Math.round(order.totalAmount * 100),
    latest_charge: uid('ch_reg'),
    metadata: {
      orderId: 'bad-id',
      tran_id: order.tranId,
      buyerEmail: order.buyerEmail,
    },
  });

  const res = await httpWebhook(event);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { received: true });

  const payments = await PaymentModel.find({}).lean();
  assert.equal(payments.length, 0);

  const unchangedOrder = await OrderModel.findById(order._id).lean();
  assert.equal(unchangedOrder?.status, 'pending');
  assert.equal(unchangedOrder?.paymentStatus, 'unpaid');
});

test('payment_intent.payment_failed after VALID payment exists does not downgrade order/payment', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250 });

  // First: a real succeeded event to create VALID payment and confirm order.
  const success = signedEvent('payment_intent.succeeded', paymentIntentObject(order, 'succeeded'));
  const successRes = await httpWebhook(success);
  assert.equal(successRes.status, 200);

  // Then: a late/duplicate failed event for same order.
  const failed = signedEvent('payment_intent.payment_failed', paymentIntentObject(order, 'requires_payment_method'));
  const failedRes = await httpWebhook(failed);
  assert.equal(failedRes.status, 200);
  assert.deepEqual(failedRes.body, { received: true });

  const validPayments = await PaymentModel.find({ orderId: order._id, status: 'VALID' }).lean();
  const failedPayments = await PaymentModel.find({ orderId: order._id, status: 'FAILED' }).lean();
  assert.equal(validPayments.length, 1);
  assert.equal(failedPayments.length, 0);

  const updatedOrder = await OrderModel.findById(order._id).lean();
  assert.equal(updatedOrder?.status, 'confirmed');
  assert.equal(updatedOrder?.paymentStatus, 'paid');

  const updatedBatch = await BatchModel.findById(batchId).lean();
  assert.equal(updatedBatch?.availableKg, 90);
});

test('payment_intent.canceled after VALID payment exists does not downgrade order/payment', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250 });

  const success = signedEvent('payment_intent.succeeded', paymentIntentObject(order, 'succeeded'));
  assert.equal((await httpWebhook(success)).status, 200);

  const canceled = signedEvent('payment_intent.canceled', paymentIntentObject(order, 'canceled'));
  const canceledRes = await httpWebhook(canceled);
  assert.equal(canceledRes.status, 200);
  assert.deepEqual(canceledRes.body, { received: true });

  const validPayments = await PaymentModel.find({ orderId: order._id, status: 'VALID' }).lean();
  const cancelledPayments = await PaymentModel.find({ orderId: order._id, status: 'CANCELLED' }).lean();
  assert.equal(validPayments.length, 1);
  assert.equal(cancelledPayments.length, 0);

  const updatedOrder = await OrderModel.findById(order._id).lean();
  assert.equal(updatedOrder?.status, 'confirmed');
  assert.equal(updatedOrder?.paymentStatus, 'paid');
});

test('checkout.session.expired with no payment record fails the order unpaid and saves one CANCELLED payment record', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250, status: 'pending', paymentStatus: 'unpaid' });

  const sessionId = uid('cs_reg');
  const event = signedEvent('checkout.session.expired', {
    id: sessionId,
    object: 'checkout.session',
    status: 'expired',
    client_reference_id: order.tranId,
  });

  const res = await httpWebhook(event);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { received: true });

  const payments = await PaymentModel.find({ orderId: order._id }).lean();
  assert.equal(payments.length, 1);
  const payment = payments[0];
  assert.equal(payment?.gateway, 'stripe');
  assert.equal(String(payment?.orderId), String(order._id));
  assert.equal(String(payment?.batchId), String(order.batchId));
  assert.equal(payment?.tranId, order.tranId);
  assert.equal(payment?.amount, order.totalAmount);
  assert.equal(payment?.currency, 'BDT');
  assert.equal(payment?.status, 'CANCELLED');
  assert.equal(payment?.gatewayStatus, 'expired');
  assert.equal(payment?.buyerEmail, order.buyerEmail);
  assert.equal(payment?.operatorEmail, order.operatorEmail);
  assert.equal(payment?.stripeSessionId, sessionId);
  assert.equal(payment?.stripeEventId, event.id);
  assert.equal(payment?.stripePaymentIntentId, undefined);
  assert.equal(payment?.stripeChargeId, undefined);

  const updatedOrder = await OrderModel.findById(order._id).lean();
  assert.equal(updatedOrder?.status, 'failed');
  assert.equal(updatedOrder?.paymentStatus, 'unpaid');

  const updatedBatch = await BatchModel.findById(batchId).lean();
  assert.equal(updatedBatch?.availableKg, 100);
});

test('checkout.session.expired when a payment record already exists does not mutate the order', async () => {
  await PaymentModel.deleteMany({});
  await OrderModel.deleteMany({});
  await BatchModel.deleteMany({});

  const batchId = await seedBatch(100);
  const order = await seedPendingOrder({ batchId, quantityKg: 10, totalAmount: 1250 });

  // Create a VALID payment via succeeded event first.
  const success = signedEvent('payment_intent.succeeded', paymentIntentObject(order, 'succeeded'));
  assert.equal((await httpWebhook(success)).status, 200);

  const beforeOrder = await OrderModel.findById(order._id).lean();
  const beforePayments = await PaymentModel.find({ orderId: order._id }).lean();

  const expired = signedEvent('checkout.session.expired', {
    id: uid('cs_reg'),
    object: 'checkout.session',
    client_reference_id: order.tranId,
    payment_intent: uid('pi_reg'),
  });

  const res = await httpWebhook(expired);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { received: true });

  const afterOrder = await OrderModel.findById(order._id).lean();
  const afterPayments = await PaymentModel.find({ orderId: order._id }).lean();

  assert.equal(afterOrder?.status, beforeOrder?.status);
  assert.equal(afterOrder?.paymentStatus, beforeOrder?.paymentStatus);
  assert.equal(afterPayments.length, beforePayments.length);

  const updatedBatch = await BatchModel.findById(batchId).lean();
  assert.equal(updatedBatch?.availableKg, 90);
});
