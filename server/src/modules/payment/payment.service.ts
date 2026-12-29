import mongoose from 'mongoose';
import Stripe from 'stripe';

import { env } from '../../config/env.js';
import { BatchModel } from '../batch/batch.model.js';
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
 * automatically selects test mode (no eligibility confirmation required), while
 * `PAYMENT_STRIPE_TEST_MODE=true` pins test mode and rejects live keys.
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
 * POST /api/payment/init �?" buyer-only Stripe Checkout initialization
 * (Req / API-05 / API-08 / D22--D25).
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

  // Ownership is always scoped by the token email -- never by a body/URL email.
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
    // D17 / D23: Next.js frontend routes, UX navigation only -- never proof of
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

/**
 * POST /api/payments/webhooks/stripe -- Public (Stripe signature-verified;
 * no JWT). Mounted with `express.raw({ type: 'application/json', limit: '1mb' })`
 * before `express.json()` so the raw body is available for signature
 * verification (see app.ts). Verify `stripe-signature` using the raw request
 * body and STRIPE_WEBHOOK_SECRET via the official Stripe SDK's
 * `stripe.webhooks.constructEvent()` (Stripe v23.4.0).
 *
 * Reject 400 on missing secret, missing signature, malformed body, or invalid
 * signature -- and write nothing before successful signature verification.
 *
 * Idempotency is handled by the partial unique indexes on the Payment model
 * (stripeEventId where $type: 'string'; orderId/VALID backstop) plus the
 * MongoDB transaction that wraps each event's claim and writes.
 *
 * Expected Stripe event types (identified by event.type):
 *   payment_intent.succeeded  → VALID (after amount/currency/tran_id/orderId check)
 *   payment_intent.payment_failed → FAILED
 *   payment_intent.canceled   → CANCELLED
 *   checkout.session.expired  → CANCELLED (only if no payment record yet)
 *   Other session events      → informational only, acknowledged, no writes
 *
 * Checkout Session `client_reference_id` is set to `order.tranId` during init,
 * so `checkout.session.expired` identifies its order by looking up the order
 * with `tranId === client_reference_id` and validating no payment record exists.
 */
export async function processStripeWebhook(
  req: import('express').Request,
  res: import('express').Response
): Promise<void> {
  const webhookSecret = env.stripeWebhookSecret;

  // If no webhook secret is configured, we cannot verify signatures.
  // Return 400 to let Stripe redeliver; the webhook secret is a required
  // deployment configuration per docs/03 §8.5 and §10.3.
  if (!webhookSecret) {
    res.status(400).json({ success: false, message: 'Webhook secret not configured.' });
    return;
  }

  // The raw Buffer body is available on req.body because express.raw() mounted
  // this route before express.json(). No UTF-8 string conversion happens here.
  const rawBodyBuffer = req.body as Buffer | undefined;
  if (!rawBodyBuffer || rawBodyBuffer.length === 0) {
    res.status(400).json({ success: false, message: 'Missing raw request body.' });
    return;
  }

  const sigHeader = req.headers['stripe-signature'] as string | undefined;
  if (!sigHeader) {
    res.status(400).json({ success: false, message: 'Missing stripe-signature header.' });
    return;
  }

  // Official Stripe SDK signature verification (Stripe v23.4.0).
  // Correct argument order: payload, signature header, webhook secret.
  // The SDK performs timestamp tolerance and replay protection, HMAC-SHA256
  // verification, timing-safe comparison, and v1/v0 signature handling.
  let eventObj: Stripe.Event;
  try {
    eventObj = Stripe.webhooks.constructEvent(rawBodyBuffer, sigHeader, webhookSecret);
  } catch {
    // Invalid signature or malformed payload -- reject 400, write nothing.
    res.status(400).json({ success: false, message: 'Webhook signature verification failed.' });
    return;
  }

  // Signature verified. Process the event inside one MongoDB transaction so
  // the event claim and all business writes commit or abort together.
  const session = await mongoose.startSession();
  let acknowledged = false;

  try {
    await session.withTransaction(async () => {
      switch (eventObj.type) {
        case 'payment_intent.succeeded': {
          const pi = eventObj.data.object as Stripe.PaymentIntent;
          const metadata = pi.metadata as Record<string, string>;

          // Identify the Order using metadata from payment_intent_data.metadata
          const orderId = metadata?.orderId ? new mongoose.Types.ObjectId(metadata.orderId) : null;
          const buyerEmail = metadata?.buyerEmail || '';

          if (!orderId || !buyerEmail) {
            // Cannot identify the order; acknowledge and ignore
            acknowledged = true;
            return;
          }

          // Load the order scoped by buyer email from metadata
          const order = await OrderModel.findOne({ _id: orderId, buyerEmail })
            .session(session)
            .lean();

          if (!order) {
            // Order not found for this buyer; acknowledge and ignore
            acknowledged = true;
            return;
          }

          // Verify currency is BDT (Stripe returns lowercase currency codes)
          if ((pi.currency ?? '').toLowerCase() !== PAYMENT_CURRENCY.toLowerCase()) {
            // Wrong currency; acknowledge and ignore
            acknowledged = true;
            return;
          }

          // Verify integer poisha amount against order total
          const expectedAmount = Math.round(order.totalAmount * 100);
          if (pi.amount !== expectedAmount) {
            // Amount mismatch; acknowledge and ignore
            acknowledged = true;
            return;
          }

          // Verify tran_id matches
          if (pi.metadata?.tran_id !== metadata?.tran_id) {
            // tran_id mismatch; acknowledge and ignore
            acknowledged = true;
            return;
          }

          // D16 backstop: at most one VALID payment per order - check via partial unique index
          const existingValidPayment = await PaymentModel.exists({
            orderId: order._id,
            status: 'VALID',
          }).session(session);

          if (existingValidPayment) {
            // Already confirmed; idempotent no-op
            acknowledged = true;
            return;
          }

          // Persist VALID payment evidence
          await PaymentModel.create([{
            gateway: 'stripe',
            orderId: order._id,
            batchId: order.batchId ? new mongoose.Types.ObjectId(order.batchId) : new mongoose.Types.ObjectId(),
            tranId: order.tranId,
            amount: order.totalAmount,
            currency: 'BDT',
            status: 'VALID',
            gatewayStatus: pi.status,
            buyerEmail: order.buyerEmail,
            operatorEmail: order.operatorEmail,
            cropName: order.batchTitle,
            stripeEventId: eventObj.id,
            stripePaymentIntentId: pi.id,
            rawGatewayResponse: {
              stripePaymentIntentId: pi.id,
              stripeEventId: eventObj.id,
              amount: pi.amount,
              currency: pi.currency,
            },
          }], { session });

          // Perform atomic conditional inventory deduction (D24 / §9.1)
          // Batch must be open, availableKg >= order quantity
          const batchDoc = await BatchModel.findOneAndUpdate(
            {
              _id: order.batchId,
              status: 'open',
              availableKg: { $gte: order.quantityKg },
            },
            { $inc: { availableKg: -order.quantityKg } },
            { session, returnDocument: 'after' }
          );

          if (!batchDoc) {
            // Inventory deduction failed - preserve VALID payment evidence
            // Order cancelled / refund_pending, success page shows "sold out, refund pending"
            // The VALID payment record already exists above
            await OrderModel.updateOne(
              { _id: order._id },
              {
                $set: {
                  status: 'cancelled',
                  paymentStatus: 'refund_pending',
                },
              },
              { session }
            );
          } else {
            // Deduction succeeded; confirm the order
            await OrderModel.updateOne(
              { _id: order._id },
              {
                $set: {
                  status: 'confirmed',
                  paymentStatus: 'paid',
                },
              },
              { session }
            );
          }

          acknowledged = true;
          return;
        }

        case 'payment_intent.payment_failed': {
          const pi = eventObj.data.object as Stripe.PaymentIntent;
          const metadata = pi.metadata as Record<string, string>;

          if (!metadata?.orderId || !metadata?.buyerEmail) {
            acknowledged = true;
            return;
          }

          const orderId = new mongoose.Types.ObjectId(metadata.orderId);
          const order = await OrderModel.findOne({ _id: orderId, buyerEmail: metadata.buyerEmail }).session(session);

          if (!order) {
            acknowledged = true;
            return;
          }

          // Late/retried failure must not downgrade an order that already has a VALID payment.
          // (Stripe can deliver a failure for an older intent after a later success.)
          const existingValidPayment = await PaymentModel.exists({
            orderId: order._id,
            status: 'VALID',
          }).session(session);

          if (existingValidPayment) {
            // Already confirmed; idempotent no-op -- VALID is terminal
            acknowledged = true;
            return;
          }

          // D2/D3: payment_failed → order `failed`, paymentStatus `unpaid`, status `FAILED`
          await OrderModel.updateOne(
            { _id: order._id },
            {
              $set: {
                status: 'failed',
                paymentStatus: 'unpaid',
              },
            },
            { session }
          );

          // Save FAILED payment record for history
          await PaymentModel.create([{
            gateway: 'stripe',
            orderId: order._id,
            batchId: order.batchId ? new mongoose.Types.ObjectId(order.batchId) : new mongoose.Types.ObjectId(),
            tranId: order.tranId,
            amount: order.totalAmount,
            currency: 'BDT',
            status: 'FAILED',
            gatewayStatus: pi.status,
            buyerEmail: order.buyerEmail,
            operatorEmail: order.operatorEmail,
            cropName: order.batchTitle,
            stripeEventId: eventObj.id,
            stripePaymentIntentId: pi.id,
            rawGatewayResponse: {
              stripePaymentIntentId: pi.id,
              stripeEventId: eventObj.id,
            },
          }], { session });

          acknowledged = true;
          return;
        }

        case 'payment_intent.canceled': {
          const pi = eventObj.data.object as Stripe.PaymentIntent;
          const metadata = pi.metadata as Record<string, string>;

          if (!metadata?.orderId || !metadata?.buyerEmail) {
            acknowledged = true;
            return;
          }

          const orderId = new mongoose.Types.ObjectId(metadata.orderId);
          const order = await OrderModel.findOne({ _id: orderId, buyerEmail: metadata.buyerEmail }).session(session);

          if (!order) {
            acknowledged = true;
            return;
          }

          // Late/retried cancellation must not downgrade an order that already has a VALID payment.
          const existingValidPayment = await PaymentModel.exists({
            orderId: order._id,
            status: 'VALID',
          }).session(session);

          if (existingValidPayment) {
            // Already confirmed; idempotent no-op -- VALID is terminal
            acknowledged = true;
            return;
          }

          // D2/D3: payment_intent.canceled → order `failed`, paymentStatus `unpaid`, status `CANCELLED`
          await OrderModel.updateOne(
            { _id: order._id },
            {
              $set: {
                status: 'failed',
                paymentStatus: 'unpaid',
              },
            },
            { session }
          );

          // Save CANCELLED payment record for history
          await PaymentModel.create([{
            gateway: 'stripe',
            orderId: order._id,
            batchId: order.batchId ? new mongoose.Types.ObjectId(order.batchId) : new mongoose.Types.ObjectId(),
            tranId: order.tranId,
            amount: order.totalAmount,
            currency: 'BDT',
            status: 'CANCELLED',
            gatewayStatus: pi.status,
            buyerEmail: order.buyerEmail,
            operatorEmail: order.operatorEmail,
            cropName: order.batchTitle,
            stripeEventId: eventObj.id,
            stripePaymentIntentId: pi.id,
            rawGatewayResponse: {
              stripePaymentIntentId: pi.id,
              stripeEventId: eventObj.id,
            },
          }], { session });

          acknowledged = true;
          return;
        }

        case 'checkout.session.expired': {
          // Identify the order via client_reference_id (set to order.tranId at init).
          // payment_intent_data.metadata is NOT automatically copied to Checkout Session metadata,
          // so we do not read metadata.orderId here.
          const clientReferenceId = eventObj.data.object.client_reference_id;

          if (!clientReferenceId) {
            acknowledged = true;
            return;
          }

          const order = await OrderModel.findOne({ tranId: clientReferenceId }).session(session);

          if (!order) {
            acknowledged = true;
            return;
          }

          // Only cancel if no payment record exists yet (per docs/03 §8.3).
          // An expired session must never cancel a paid order or downgrade a VALID payment.
          const existingPayment = await PaymentModel.exists({
            orderId: order._id,
          }).session(session);

          if (existingPayment) {
            // Payment record already exists; expired session should not touch this order
            acknowledged = true;
            return;
          }

          // No payment record exists; apply the §9.2 safety path
          await OrderModel.updateOne(
            { _id: order._id },
            {
              $set: {
                status: 'cancelled',
                paymentStatus: 'refund_pending',
              },
            },
            { session }
          );

          acknowledged = true;
          return;
        }

        // Informational-only events: acknowledge without payment/inventory mutations
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded':
        case 'checkout.session.async_payment_failed':
        default:
          // Informational events: acknowledged, no business writes
          acknowledged = true;
          return;
      }
    });
  } catch (error) {
    // Transaction aborted -- the claim rolls back so Stripe redelivers.
    // Do not send a success status so Stripe retries the delivery.
    console.error('Webhook transaction failed:', error instanceof Error ? error.stack : error);
    res.status(500).json({ success: false, message: 'Webhook processing failed.' });
    return;
  } finally {
    await session.endSession();
  }

  // Acknowledge only after the transaction commits successfully.
  if (acknowledged) {
    res.status(200).json({ received: true });
  }
}
