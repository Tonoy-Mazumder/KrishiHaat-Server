import mongoose from 'mongoose';
import Stripe from 'stripe';

import { env } from '../../config/env.js';
import { OrderModel } from '../order/order.model.js';
import { AppHttpError } from '../user/user.service.js';
import { PaymentModel } from './payment.model.js';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const PAYMENT_CURRENCY = 'BDT';
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

/**
 * Simple in-memory fixed window per API-03 (default 10 requests / 15 minutes
 * per authenticated buyer email; no IP fallback). Instance-local only: counters
 * reset on restart/cold start and are not shared across multiple serverless or
 * horizontally scaled instances, so this is not a reliable distributed
 * production limiter there; a shared store would be required for those
 * deployments. No sixth collection is introduced.
 */
const initRateWindows = new Map<string, { start: number; count: number }>();

export interface PaymentInitResult {
  gateway: 'stripe';
  checkoutUrl: string;
}

/**
 * Minimal seam over the official Stripe SDK used to create Checkout Sessions.
 * Production uses the default implementation backed by `new Stripe(secretKey)`;
 * focused tests inject a safe mock so no real Stripe API call is made.
 */
export type CreateCheckoutSession = (
  params: Stripe.Checkout.SessionCreateParams
) => Promise<{ url: string | null }>;

export interface InitPaymentOptions {
  createCheckoutSession?: CreateCheckoutSession;
}

function isValidHttpUrl(value: string | undefined): value is string {
  if (!value) {
    return false;
  }

  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseOrderId(rawBody: unknown): mongoose.Types.ObjectId {
  if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const orderId = (rawBody as Record<string, unknown>)['orderId'];
  if (typeof orderId !== 'string' || !OBJECT_ID_PATTERN.test(orderId)) {
    throw new AppHttpError(400, 'Invalid order ID.');
  }

  return new mongoose.Types.ObjectId(orderId);
}

function enforceInitRateLimit(rateLimitKey: string): void {
  const now = Date.now();

  for (const [key, entry] of initRateWindows) {
    if (now - entry.start >= RATE_LIMIT_WINDOW_MS) {
      initRateWindows.delete(key);
    }
  }

  const current = initRateWindows.get(rateLimitKey);
  if (!current || now - current.start >= RATE_LIMIT_WINDOW_MS) {
    initRateWindows.set(rateLimitKey, { start: now, count: 1 });
    return;
  }

  if (current.count >= env.paymentInitRateLimitMax) {
    throw new AppHttpError(
      429,
      'Too many payment initialization requests. Please try again later.'
    );
  }

  current.count += 1;
}

/**
 * D25 / API-05 / §8.5 gate: Stripe is the only active gateway and is disabled
 * by default. With `PAYMENT_STRIPE_ENABLED=true`, a valid `sk_test_` key
 * automatically selects test mode (no eligibility confirmation required),
 * while `PAYMENT_STRIPE_TEST_MODE=true` pins test mode and rejects live keys.
 * Live mode requires `PAYMENT_STRIPE_ELIGIBILITY_CONFIRMED=true` and a valid
 * `sk_live_` key. Only config needed to create a Checkout Session is checked
 * here; `STRIPE_WEBHOOK_SECRET` and `SERVER_PUBLIC_URL` are required by the
 * future webhook/deployment, not by init.
 * Returns `null` when the gate fails so callers emit one generic 503 message
 * with no configuration or secret details.
 */
function resolveStripeConfig(): { secretKey: string; frontendUrl: string } | null {
  if (env.paymentGateway !== 'stripe' || !env.paymentStripeEnabled) {
    return null;
  }

  const secretKey = env.stripeSecretKey;
  if (!secretKey) {
    return null;
  }

  const isTestKey = secretKey.startsWith('sk_test_');
  const isLiveKey = secretKey.startsWith('sk_live_');

  if (env.paymentStripeTestMode) {
    if (!isTestKey) {
      return null;
    }
  } else if (!isTestKey) {
    // Fail-closed: a live key never activates without explicit eligibility
    // confirmation, and unrecognized key formats are rejected.
    if (!env.paymentStripeEligibilityConfirmed || !isLiveKey) {
      return null;
    }
  }

  if (!isValidHttpUrl(env.frontendUrl)) {
    return null;
  }

  return { secretKey, frontendUrl: env.frontendUrl };
}

function createDefaultCheckoutSession(
  secretKey: string
): CreateCheckoutSession {
  const stripe = new Stripe(secretKey);

  return (params) => stripe.checkout.sessions.create(params);
}

function buildReturnUrl(frontendUrl: string, path: string, sessionIdPlaceholder = false): string {
  const base = frontendUrl.replace(/\/+$/, '');
  return sessionIdPlaceholder
    ? `${base}${path}?session_id={CHECKOUT_SESSION_ID}`
    : `${base}${path}`;
}

/**
 * POST /api/payment/init — buyer-only Stripe Checkout initialization
 * (Req / API-05 / API-08 / D22–D25).
 *
 * Uses the server-computed `order.totalAmount` and immutable `order.tranId`.
 * Never accepts a client amount, currency, gateway choice, or return URL.
 * Creates a new Checkout Session on each retry of the same eligible order,
 * reusing the order's `tranId`. No `payments` record, order mutation, or
 * inventory deduction occurs here: authoritative confirmation belongs to the
 * future Stripe webhook (D25 / §8.3 / §9.1).
 */
export async function initPayment(
  rawBody: unknown,
  buyerEmail: string,
  options: InitPaymentOptions = {}
): Promise<PaymentInitResult> {
  const orderId = parseOrderId(rawBody);
  const normalizedEmail = buyerEmail.trim().toLowerCase();

  if (normalizedEmail === '') {
    throw new AppHttpError(401, 'Unauthorized: authentication required.');
  }

  // API-03: per authenticated buyer email.
  enforceInitRateLimit(normalizedEmail);

  // Ownership is always scoped by the token email — never by a body/URL email.
  const order = await OrderModel.findOne({
    _id: orderId,
    buyerEmail: normalizedEmail,
  }).lean();

  if (!order) {
    throw new AppHttpError(404, 'Order not found.');
  }

  // D22 / §7.2: a failed/cancelled attempt (order `failed`, `unpaid`) can retry
  // within the init window with a fresh Checkout Session and the same tranId.
  const canRetryAfterFailure = order.status === 'failed' && order.paymentStatus === 'unpaid';
  if (
    !((order.status === 'pending' && order.paymentStatus === 'unpaid') || canRetryAfterFailure)
  ) {
    throw new AppHttpError(
      400,
      'Order is not eligible for payment initialization.'
    );
  }

  // D24: 30-minute init window from orders.createdAt, evaluated at init only.
  const ageMs = Date.now() - new Date(order.createdAt).getTime();
  if (ageMs > env.paymentPendingTtlMinutes * 60 * 1000) {
    throw new AppHttpError(
      400,
      'Payment window expired; please create a new order.'
    );
  }

  // D16 backstop: never initialize a new attempt if a VALID payment already exists.
  const existingValidPayment = await PaymentModel.exists({
    orderId: order._id,
    status: 'VALID',
  });
  if (existingValidPayment) {
    throw new AppHttpError(400, 'A valid payment already exists for this order.');
  }

  // D5: server-side amount and currency only; minor-unit conversion in the
  // Stripe adapter (integer poisha), half-up rounding.
  const amountPoisha = Math.round(order.totalAmount * 100);
  if (!Number.isFinite(amountPoisha) || !Number.isInteger(amountPoisha) || amountPoisha <= 0) {
    throw new AppHttpError(400, 'Order amount is invalid for payment.');
  }

  const stripeConfig = resolveStripeConfig();
  if (!stripeConfig) {
    throw new AppHttpError(503, 'Payment service is currently unavailable.');
  }

  const orderIdString = String(order._id);
  const batchIdString = String(order.batchId);
  const sessionParams: Stripe.Checkout.SessionCreateParams = {
    mode: 'payment',
    currency: PAYMENT_CURRENCY,
    line_items: [
      {
        price_data: {
          currency: PAYMENT_CURRENCY,
          unit_amount: amountPoisha,
          product_data: { name: order.batchTitle },
        },
        quantity: 1,
      },
    ],
    client_reference_id: order.tranId,
    payment_intent_data: {
      metadata: {
        orderId: orderIdString,
        tran_id: order.tranId,
        buyerEmail: order.buyerEmail,
        batchId: batchIdString,
      },
    },
    // D17 / D23: Next.js frontend routes, UX navigation only — never proof of
    // payment or a confirmation trigger.
    success_url: buildReturnUrl(stripeConfig.frontendUrl, '/payment/success', true),
    cancel_url: buildReturnUrl(stripeConfig.frontendUrl, '/payment/cancel'),
  };

  let session: { url: string | null };
  try {
    const createCheckoutSession =
      options.createCheckoutSession ??
      createDefaultCheckoutSession(stripeConfig.secretKey);
    session = await createCheckoutSession(sessionParams);
  } catch (error) {
    // Never log the API key or raw gateway payload (§10.1).
    console.error(
      'Stripe Checkout session creation failed:',
      error instanceof Error ? error.name : 'Unknown error'
    );
    throw new AppHttpError(503, 'Payment service is currently unavailable.');
  }

  if (!session.url) {
    throw new AppHttpError(503, 'Payment service is currently unavailable.');
  }

  return {
    gateway: 'stripe',
    checkoutUrl: session.url,
  };
}
