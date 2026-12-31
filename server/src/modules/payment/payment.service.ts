import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Stripe from 'stripe';

import { env } from '../../config/env.js';
import { BatchModel } from '../batch/batch.model.js';
import { OrderModel } from '../order/order.model.js';
import { AppHttpError } from '../user/user.service.js';
import {
  PAYMENT_GATEWAYS,
  PAYMENT_STATUSES,
  PaymentModel,
  type IPayment,
  type IRefundEntry,
  type PaymentRefundStatus,
  type RefundStatus,
} from './payment.model.js';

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
const refundRateWindows = new Map<string, { start: number; count: number }>();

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

/** Minimal sanitised shape of a Stripe Refund object used by this service. */
export interface StripeRefundResponse {
  id: string;
  status: string | null;
  amount: number;
  currency?: string | undefined;
  failure_reason?: string | null | undefined;
  payment_intent?: string | { id?: string } | null | undefined;
  charge?: string | { id?: string } | null | undefined;
  metadata?: Record<string, string> | null | undefined;
}

/**
 * Minimal seam over the official Stripe Refunds API. Production uses the
 * default implementation backed by `new Stripe(secretKey)`; focused tests
 * inject a safe mock so no real Stripe API call is made.
 */
export type CreateStripeRefund = (
  params: Stripe.RefundCreateParams,
  options: { idempotencyKey: string }
) => Promise<StripeRefundResponse>;

export type RetrieveStripeRefund = (
  refundId: string,
  options?: { idempotencyKey?: string }
) => Promise<StripeRefundResponse>;

export interface RefundPaymentOptions {
  createStripeRefund?: CreateStripeRefund;
}

export interface ReconcilePaymentRefundOptions {
  retrieveStripeRefund?: RetrieveStripeRefund;
}

export interface ReconcilePaymentRefundResult {
  refundAttemptId: string;
  outcome: 'settled' | 'unchanged' | 'inconclusive';
  reason:
    | 'settled'
    | 'not_found_locally'
    | 'no_gateway_refund_id'
    | 'ownership_mismatch'
    | 'amount_mismatch'
    | 'currency_mismatch'
    | 'metadata_mismatch'
    | 'retrieval_failed'
    | 'no_change'
    | 'already_settled';
  status: RefundStatus;
  refundStatus: PaymentRefundStatus;
  refundAmount: number;
  refundableAmount: number;
  gatewayRefundId?: string;
  retrievedStatus?: string | undefined;
}

export interface AdminRefundResult {
  refundAttemptId: string;
  amount: number;
  currency: 'BDT';
  status: RefundStatus;
  refundStatus: PaymentRefundStatus;
  refundAmount: number;
  refundableAmount: number;
}

/** Exact major-unit BDT (2 dp) → integer poisha conversion (D5). */
function toPoisha(amountMajor: number): number {
  return Math.round(amountMajor * 100);
}

/** Exact integer poisha → major-unit BDT (2 dp) presentation (D5). */
function toMajorBdt(amountPoisha: number): number {
  return amountPoisha / 100;
}

/**
 * Sum of a refund-status subset converted to integer poisha once (D5).
 * Used in atomic `$expr` filters so floating-point error cannot break the
 * cap, the remainder, or full-refund equality.
 */
function sumRefundStatusPoisha(statuses: readonly RefundStatus[]): Record<string, unknown> {
  return {
    $sum: {
      $map: {
        input: {
          $filter: {
            input: '$refunds',
            as: 'refund',
            cond: { $in: ['$$refund.status', statuses] },
          },
        },
        as: 'refund',
        in: { $toInt: { $round: { $multiply: ['$$refund.amount', 100] } } },
      },
    },
  };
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
function resolveStripeSecretKey(): string | null {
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

  return secretKey;
}

function resolveStripeConfig(): { secretKey: string; frontendUrl: string } | null {
  const secretKey = resolveStripeSecretKey();
  if (!secretKey || !isValidHttpUrl(env.frontendUrl)) {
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

function createDefaultStripeRefund(
  secretKey: string
): CreateStripeRefund {
  const stripe = new Stripe(secretKey);

  return (params, options) => stripe.refunds.create(params, options);
}

function createDefaultStripeRefundRetrieval(
  secretKey: string
): RetrieveStripeRefund {
  const stripe = new Stripe(secretKey);
  return (refundId) => stripe.refunds.retrieve(refundId);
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

/** Extracts a reliably formatted Stripe identifier from a string or embedded object. */
function extractStripeId(
  value: string | { id?: string } | null | undefined,
  prefix: 'pi_' | 'ch_' | 're_' | 'cs_'
): string | undefined {
  const raw = typeof value === 'string' ? value : value?.id;
  return typeof raw === 'string' && raw.startsWith(prefix) ? raw : undefined;
}

function extractChargeIdFromPaymentIntent(pi: Stripe.PaymentIntent): string | undefined {
  return extractStripeId(pi.latest_charge, 'ch_');
}

/**
 * Official Stripe SDK error classes for definitive API rejections: the request
 * reached Stripe and was rejected, so no refund was created for this attempt.
 * `StripeRateLimitError`, `StripeIdempotencyError` and HTTP 409/429 remain
 * ambiguous because the outcome may still be unknown (another request may be
 * executing, or Stripe may have created the refund before returning the error).
 * `StripeAPIError` (5xx), `StripeConnectionError`, network/timeout failures and
 * plain errors are ambiguous and keep the attempt `processing`.
 */
const DEFINITIVE_STRIPE_ERROR_TYPES = [
  Stripe.errors.StripeInvalidRequestError,
  Stripe.errors.StripeAuthenticationError,
  Stripe.errors.StripePermissionError,
  Stripe.errors.StripeCardError,
] as const;

/** HTTP statuses that are ambiguous regardless of the error class or `code`. */
const AMBIGUOUS_STRIPE_STATUS_CODES = new Set([409, 429]);

function isDefinitiveStripeRejection(error: unknown): boolean {
  // 409 Conflict (another request with the same idempotency key is still
  // executing) and 429 Too Many Requests are always ambiguous, even when they
  // carry a 4xx `statusCode` or an SDK class that would otherwise be treated as
  // definitive.
  if (
    error instanceof Stripe.errors.StripeError &&
    typeof error.statusCode === 'number' &&
    AMBIGUOUS_STRIPE_STATUS_CODES.has(error.statusCode)
  ) {
    return false;
  }

  // `StripeIdempotencyError` is always ambiguous: it can mean the key is
  // currently in use by another executing request, or that the same key was
  // reused with different parameters. In either case the original outcome may
  // still be unknown, so the reservation must stay held.
  if (error instanceof Stripe.errors.StripeIdempotencyError) {
    return false;
  }

  if (
    DEFINITIVE_STRIPE_ERROR_TYPES.some(
      (ErrorType) => error instanceof ErrorType
    )
  ) {
    // `StripeInvalidRequestError` can carry a 409/429 response as well; those
    // statuses are already excluded above, so the remaining invalid-request
    // errors are genuine rejections.
    return true;
  }

  // Response-level backstop: a Stripe API error with a 4xx status code from
  // Stripe is a definitive rejection; 5xx or missing status is ambiguous.
  if (error instanceof Stripe.errors.StripeError) {
    return (
      typeof error.statusCode === 'number' &&
      error.statusCode >= 400 &&
      error.statusCode < 500 &&
      !AMBIGUOUS_STRIPE_STATUS_CODES.has(error.statusCode)
    );
  }
  return false;
}

/** Stripe publishes no `refund.succeeded`; outcome always comes from Refund.status. */
function mapStripeRefundStatus(status: string | null | undefined): RefundStatus | null {
  switch (status) {
    case 'succeeded':
      return 'succeeded';
    case 'failed':
    case 'canceled':
      return 'failed';
    case 'pending':
    case 'requires_action':
      return 'processing';
    default:
      return null;
  }
}

/** Keeps only non-sensitive gateway fields on the per-attempt audit payload. */
function sanitizeRefundGatewayResponse(refund: StripeRefundResponse): Record<string, unknown> {
  return {
    id: refund.id,
    status: refund.status ?? null,
    amount: refund.amount,
    ...(refund.currency ? { currency: refund.currency } : {}),
    ...(refund.failure_reason ? { failureReason: refund.failure_reason } : {}),
  };
}

interface ApplyRefundOutcomeParams {
  paymentId: mongoose.Types.ObjectId | string;
  refundAttemptId: string;
  /** Webhook-only atomic per-entry event claim (append-only stripeEventIds). */
  eventId?: string | undefined;
  /** Verified target status; applied promote-only (terminal entries never change). */
  status?: RefundStatus | undefined;
  gatewayRefundId?: string | undefined;
  verifiedAt?: Date | undefined;
  gatewayResponse?: Record<string, unknown> | undefined;
}

interface RefundOutcomeResult {
  applied: boolean;
  entryStatus?: RefundStatus | undefined;
  summary?:
    | {
        refundStatus: PaymentRefundStatus;
        refundAmount: number;
        refundableAmount: number;
      }
    | undefined;
}

/**
 * Applies one verified refund outcome to an existing entry, atomically claiming
 * its webhook event id (when present) and recomputing the derived
 * `refundStatus`/`refundAmount` summary plus full-refund order `paymentStatus`
 * inside the same MongoDB transaction. Never `$push`es an entry and never
 * downgrades a terminal (`succeeded`/`failed`) entry.
 *
 * When no `session` is supplied, owns a short transaction; when called from
 * `processStripeWebhook`, uses the webhook's existing transaction session.
 */
async function applyRefundOutcome(
  params: ApplyRefundOutcomeParams,
  externalSession?: mongoose.ClientSession
): Promise<RefundOutcomeResult> {
  const run = async (session: mongoose.ClientSession): Promise<RefundOutcomeResult> => {
    const before = await PaymentModel.findById(params.paymentId)
      .session(session)
      .lean();
    if (!before) {
      return { applied: false };
    }

    const currentEntry = (Array.isArray(before.refunds) ? before.refunds : []).find(
      (refund) => refund.refundAttemptId === params.refundAttemptId
    );
    const isTerminal =
      currentEntry?.status === 'succeeded' || currentEntry?.status === 'failed';

    const elementFilter: Record<string, unknown> = {
      refundAttemptId: params.refundAttemptId,
    };
    if (params.eventId) {
      elementFilter['stripeEventIds'] = { $ne: params.eventId };
    }

    // Terminal entries are immutable in status and gateway response; a stale
    // out-of-order event only claims its own event id for delivery idempotency.
    if (isTerminal) {
      if (!params.eventId) {
        return { applied: false };
      }
      const claim = await PaymentModel.updateOne(
        {
          _id: params.paymentId,
          gateway: 'stripe',
          status: 'VALID',
          refunds: { $elemMatch: elementFilter },
        },
        { $addToSet: { 'refunds.$[entry].stripeEventIds': params.eventId } },
        {
          session,
          arrayFilters: [{ 'entry.refundAttemptId': params.refundAttemptId }],
        }
      );
      if (claim.matchedCount === 0) {
        return { applied: false };
      }
    } else {
      // Promote-only: terminal attempts can never revert to processing.
      elementFilter['status'] = { $nin: ['succeeded', 'failed'] };

      const target = params.status;
      const set: Record<string, unknown> = {};
      if (target === 'succeeded' || target === 'failed') {
        set['refunds.$[entry].status'] = target;
        if (target === 'succeeded') {
          set['refunds.$[entry].verifiedAt'] = params.verifiedAt ?? new Date();
        }
      } else if (target === 'processing') {
        set['refunds.$[entry].status'] = 'processing';
      }

      if (params.gatewayRefundId) {
        set['refunds.$[entry].gatewayRefundId'] = params.gatewayRefundId;
      }
      if (params.gatewayResponse) {
        set['refunds.$[entry].gatewayResponse'] = params.gatewayResponse;
      }

      const update: Record<string, unknown> = {};
      if (Object.keys(set).length > 0) {
        update['$set'] = set;
      }
      if (params.eventId) {
        update['$addToSet'] = { 'refunds.$[entry].stripeEventIds': params.eventId };
      }
      if (Object.keys(update).length === 0) {
        return { applied: false };
      }

      const result = await PaymentModel.updateOne(
        {
          _id: params.paymentId,
          gateway: 'stripe',
          status: 'VALID',
          refunds: { $elemMatch: elementFilter },
        },
        update,
        {
          session,
          arrayFilters: [{ 'entry.refundAttemptId': params.refundAttemptId }],
        }
      );
      if (result.matchedCount === 0) {
        return { applied: false };
      }
    }

    const payment = await PaymentModel.findById(params.paymentId)
      .session(session)
      .lean();
    if (!payment) {
      throw new Error('Payment not found during refund settlement.');
    }

    const refunds = Array.isArray(payment.refunds) ? payment.refunds : [];
    const summary = deriveRefundSummary(refunds);
    const summarySet: Record<string, unknown> = {
      refundAmount: summary.refundAmount,
    };
    if (summary.refundStatus !== null) {
      summarySet['refundStatus'] = summary.refundStatus;
    }
    await PaymentModel.updateOne(
      { _id: payment._id },
      { $set: summarySet },
      { session }
    );

    const amountPoisha = toPoisha(payment.amount);
    const succeededPoisha = sumPoisha(refunds, ['succeeded']);

    // D4 / API-06: exact equality on integer poisha; partial refunds leave
    // order paymentStatus unchanged (refund_pending until fully refunded).
    if (amountPoisha > 0 && succeededPoisha === amountPoisha) {
      await OrderModel.updateOne(
        { _id: payment.orderId, status: 'cancelled', paymentStatus: { $ne: 'refunded' } },
        { $set: { paymentStatus: 'refunded' } },
        { session }
      );
    }

    const entry = refunds.find(
      (refund) => refund.refundAttemptId === params.refundAttemptId
    );

    return {
      applied: true,
      entryStatus: entry?.status,
      summary: {
        refundStatus: summary.refundStatus ?? 'processing',
        refundAmount: summary.refundAmount,
        refundableAmount: toMajorBdt(Math.max(0, amountPoisha - succeededPoisha)),
      },
    };
  };

  if (externalSession) {
    return run(externalSession);
  }

  const session = await mongoose.startSession();
  try {
    let outcome: RefundOutcomeResult = { applied: false };
    await session.withTransaction(async () => {
      outcome = await run(session);
    });
    return outcome;
  } finally {
    await session.endSession();
  }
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
 *   Other session events      → informational only, acknowledged, no canonical writes
 *   refund.created / .updated / .failed → promote-only existing refunds[] entry
 *   charge.refunded           → informational only (no separate refund amount)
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
  // Relevant refund event whose payment is ours but whose refund entry cannot
  // yet be located → retryable 500 so Stripe redelivers (D2 §10.9).
  let relevantButUnmatched = false;

  try {
    await session.withTransaction(async () => {
      switch (eventObj.type) {
        case 'payment_intent.succeeded': {
          const pi = eventObj.data.object as Stripe.PaymentIntent;
          const chargeId = extractChargeIdFromPaymentIntent(pi);
          const metadata = pi.metadata as Record<string, string>;

          // Identify the Order using metadata from payment_intent_data.metadata
          const metadataBuyerEmail = metadata?.buyerEmail || '';
          const orderIdValue = metadata.orderId;
          const orderIdPattern = /^[0-9a-fA-F]{24}$/;
          if (!orderIdValue || !orderIdPattern.test(orderIdValue)) {
            // Invalid order ID format; acknowledge and ignore
            acknowledged = true;
            return;
          }
          const orderId = new mongoose.Types.ObjectId(orderIdValue);

          if (!metadataBuyerEmail) {
            // Cannot identify the order; acknowledge and ignore
            acknowledged = true;
            return;
          }

          // Load the order scoped by buyer email from metadata
          const order = await OrderModel.findOne({ _id: orderId, buyerEmail: metadataBuyerEmail })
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

          // Verify tran_id matches the order's immutable tranId
          if (pi.metadata?.tran_id !== order.tranId) {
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
            ...(chargeId ? { stripeChargeId: chargeId } : {}),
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
          const chargeId = extractChargeIdFromPaymentIntent(pi);
          const metadata = pi.metadata as Record<string, string>;

          const orderIdValue = metadata?.orderId;
          const buyerEmailValue = metadata?.buyerEmail;
          const orderIdPattern = /^[0-9a-fA-F]{24}$/;
          if (typeof orderIdValue !== 'string' || !orderIdPattern.test(orderIdValue) || typeof buyerEmailValue !== 'string' || !buyerEmailValue) {
            acknowledged = true;
            return;
          }

          const orderId = new mongoose.Types.ObjectId(orderIdValue);
          const order = await OrderModel.findOne({ _id: orderId, buyerEmail: buyerEmailValue }).session(session);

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
            ...(chargeId ? { stripeChargeId: chargeId } : {}),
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
          const chargeId = extractChargeIdFromPaymentIntent(pi);
          const metadata = pi.metadata as Record<string, string>;

          const orderIdValue = metadata?.orderId;
          const buyerEmailValue = metadata?.buyerEmail;
          const orderIdPattern = /^[0-9a-fA-F]{24}$/;
          if (typeof orderIdValue !== 'string' || !orderIdPattern.test(orderIdValue) || typeof buyerEmailValue !== 'string' || !buyerEmailValue) {
            acknowledged = true;
            return;
          }

          const orderId = new mongoose.Types.ObjectId(orderIdValue);
          const order = await OrderModel.findOne({ _id: orderId, buyerEmail: buyerEmailValue }).session(session);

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
            ...(chargeId ? { stripeChargeId: chargeId } : {}),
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

          // No payment record exists; expired session is an unpaid cancellation.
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

          const sessionObject = eventObj.data.object as Stripe.Checkout.Session;
          await PaymentModel.create([{
            gateway: 'stripe',
            orderId: order._id,
            batchId: order.batchId,
            tranId: order.tranId,
            amount: order.totalAmount,
            currency: 'BDT',
            status: 'CANCELLED',
            gatewayStatus: sessionObject.status ?? 'expired',
            buyerEmail: order.buyerEmail,
            operatorEmail: order.operatorEmail,
            cropName: order.batchTitle,
            stripeEventId: eventObj.id,
            stripeSessionId: sessionObject.id,
            rawGatewayResponse: {
              stripeSessionId: sessionObject.id,
              stripeEventId: eventObj.id,
            },
          }], { session });

          acknowledged = true;
          return;
        }

        // Informational only (D23 / docs/02 §10.9): acknowledged without any
        // mutation to canonical status, stripeSessionId, refund entries, or
        // inventory.
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded':
        case 'checkout.session.async_payment_failed': {
          acknowledged = true;
          return;
        }

        /**
         * D4 / §10.7 item 7 / §10.9: authoritative per-attempt refund events.
         * Outcome comes from Refund.status (never the event name). Strict
         * ownership gate: signature verified (account context) + Refund's
         * PaymentIntent/charge resolves to a payment we hold. Only an existing
         * entry may be advanced; relevant-but-unmatched returns 500 for retry.
         */
        case 'refund.created':
        case 'refund.updated':
        case 'refund.failed': {
          const refund = eventObj.data.object as Stripe.Refund;
          const refundId = extractStripeId(refund?.id, 're_');
          const paymentIntentId = extractStripeId(refund?.payment_intent, 'pi_');
          const chargeId = extractStripeId(refund?.charge, 'ch_');

          if (!refundId || (!paymentIntentId && !chargeId)) {
            console.warn('Ignoring Stripe refund event with no usable identifiers:', eventObj.type, eventObj.id);
            acknowledged = true;
            return;
          }

          const payment =
            (paymentIntentId
              ? await PaymentModel.findOne({
                  gateway: 'stripe',
                  status: 'VALID',
                  stripePaymentIntentId: paymentIntentId,
                })
                  .session(session)
                  .lean()
              : null) ??
            (chargeId
              ? await PaymentModel.findOne({
                  gateway: 'stripe',
                  status: 'VALID',
                  stripeChargeId: chargeId,
                })
                  .session(session)
                  .lean()
              : null);

          if (!payment) {
            // Payment belongs to another account / is not held here: ack & ignore.
            console.warn('Ignoring Stripe refund event for unheld payment:', eventObj.type, eventObj.id);
            acknowledged = true;
            return;
          }

          const refundMetadata = (refund.metadata ?? {}) as Record<
            string,
            string | undefined
          >;
          if (refundMetadata['tranId'] && refundMetadata['tranId'] !== payment.tranId) {
            console.warn('Ignoring Stripe refund event with mismatched tranId:', eventObj.type, eventObj.id);
            acknowledged = true;
            return;
          }

          // Strict matching order: gatewayRefundId first, then metadata
          // refundAttemptId only when no gateway id is stored on the entry yet.
          const existing = Array.isArray(payment.refunds) ? payment.refunds : [];
          const entry =
            existing.find((candidate) => candidate.gatewayRefundId === refundId) ??
            existing.find(
              (candidate) =>
                !candidate.gatewayRefundId &&
                refundMetadata['refundAttemptId'] !== undefined &&
                candidate.refundAttemptId === refundMetadata['refundAttemptId']
            );

          if (
            !entry ||
            typeof eventObj.id !== 'string' ||
            !eventObj.id.startsWith('evt_')
          ) {
            // Relevant but unmatched: retryable failure so Stripe redelivers.
            console.warn('Unmatched Stripe refund event:', eventObj.type, eventObj.id);
            relevantButUnmatched = true;
            acknowledged = true;
            return;
          }

          const targetStatus = mapStripeRefundStatus(refund.status);
          await applyRefundOutcome(
            {
              paymentId: payment._id,
              refundAttemptId: entry.refundAttemptId,
              eventId: eventObj.id,
              status: targetStatus ?? undefined,
              gatewayRefundId: refundId,
              gatewayResponse: sanitizeRefundGatewayResponse({
                id: refundId,
                status: refund.status ?? null,
                amount: typeof refund.amount === 'number' ? refund.amount : 0,
                currency: refund.currency ?? undefined,
                failure_reason: refund.failure_reason ?? undefined,
              }),
            },
            session
          );

          acknowledged = true;
          return;
        }

        // Informational only: cumulative charge.refunded is never a separate
        // attempt, never written to any refund amount, and never double-counts.
        case 'charge.refunded':
        default:
          acknowledged = true;
          return;
      }
    });
  } catch (error) {
    const err = error as { code?: unknown; keyPattern?: Record<string, unknown>; keyValue?: Record<string, unknown> } | null;
    const isStripeEventDuplicate =
      err !== null &&
      typeof err === 'object' &&
      err.code === 11000 &&
      !!err.keyPattern &&
      Object.prototype.hasOwnProperty.call(err.keyPattern, 'stripeEventId') &&
      !!err.keyValue &&
      Object.prototype.hasOwnProperty.call(err.keyValue, 'stripeEventId') &&
      err.keyValue['stripeEventId'] === eventObj.id;

    if (isStripeEventDuplicate) {
      acknowledged = true;
    } else {
      // Transaction aborted -- the claim rolls back so Stripe redelivers.
      // Do not send a success status so Stripe retries the delivery.
      console.error('Webhook transaction failed:', error instanceof Error ? error.stack : error);
      res.status(500).json({ success: false, message: 'Webhook processing failed.' });
      return;
    }
  } finally {
    await session.endSession();
  }

  // Relevant-but-unmatched refund events are deliberately not acknowledged so
  // Stripe retries delivery (D2 §10.9).
  if (relevantButUnmatched) {
    res.status(500).json({ success: false, message: 'Webhook processing failed.' });
    return;
  }

  // Acknowledge only after the transaction commits successfully.
  if (acknowledged) {
    res.status(200).json({ received: true });
  }
}

/* ------------------------------------------------------------------------- */
/* Step 12.6 — Buyer payment history & admin payment listing                 */
/* ------------------------------------------------------------------------- */

export const PAYMENT_PAGE_SIZE = 9;
export const PAYMENT_MAX_PAGE_SIZE = 50;

export interface ListPaymentsFilters {
  status?: unknown;
  gateway?: unknown;
  page?: unknown;
  limit?: unknown;
}

export interface PaginatedPaymentsResult {
  payments: Record<string, unknown>[];
  total: number;
  page: number;
  totalPages: number;
}

const PAYMENT_LIST_SAFE_PROJECTION = {
  _id: 1,
  orderId: 1,
  tranId: 1,
  gateway: 1,
  amount: 1,
  currency: 1,
  status: 1,
  gatewayStatus: 1,
  paymentMethod: 1,
  refunds: 1,
  cropName: 1,
  createdAt: 1,
} as const;

interface PublicRefundEntry {
  refundAttemptId: string;
  amount: number;
  status: RefundStatus;
  createdAt: Date;
}

/**
 * Derives the payment-level refund summary from the append-only `refunds[]`
 * entries (docs/02 §10.3): absent → no entries; in-flight dominates;
 * all-failed → `failed`; any succeeded and no in-flight → `succeeded`.
 * `refundAmount` is Σ `succeeded` amounts on integer poisha, rounded to 2 dp
 * (D5). Always recomputed from `refunds[]` rather than trusting a stored value.
 */
function deriveRefundSummary(refunds: readonly IRefundEntry[]): {
  refundStatus: PaymentRefundStatus | null;
  refundAmount: number;
} {
  const succeeded = refunds.filter(
    (refund) => refund.status === 'succeeded'
  );
  const inFlight = refunds.some(
    (refund) => refund.status === 'pending' || refund.status === 'processing'
  );

  let succeededPoisha = 0;
  for (const refund of succeeded) {
    succeededPoisha += Math.round(refund.amount * 100);
  }

  const refundAmount = succeededPoisha / 100;

  if (inFlight) {
    return { refundStatus: 'processing', refundAmount };
  }

  if (succeeded.length > 0) {
    return { refundStatus: 'succeeded', refundAmount };
  }

  if (refunds.length > 0) {
    return { refundStatus: 'failed', refundAmount: 0 };
  }

  return { refundStatus: null, refundAmount: 0 };
}

/**
 * Maps a raw payment document to the documented public shape (doc §8.7).
 * Omits `valId`, `operatorEmail`, Stripe IDs, `rawGatewayResponse`, and any
 * other internal/sensitive field. `batchTitle` is not stored on the payment
 * document, so it is resolved from the referenced order. Refund entries are
 * reduced to public fields; per-attempt gateway payloads never leave the
 * server.
 */
function toPaymentListItem(
  payment: Record<string, unknown>
): Record<string, unknown> {
  const typed = payment as unknown as IPayment;
  const refunds: IRefundEntry[] = Array.isArray(typed.refunds)
    ? (typed.refunds as IRefundEntry[])
    : [];
  const refundSummary = deriveRefundSummary(refunds);

  return {
    id: String(typed._id),
    orderId: String(typed.orderId),
    tranId: typed.tranId,
    gateway: typed.gateway,
    amount: typed.amount,
    currency: typed.currency,
    status: typed.status,
    gatewayStatus: typed.gatewayStatus ?? null,
    paymentMethod: typed.paymentMethod ?? null,
    refundStatus: refundSummary.refundStatus,
    refundAmount: refundSummary.refundAmount,
    refunds: refunds.map(
      (refund): PublicRefundEntry => ({
        refundAttemptId: refund.refundAttemptId,
        amount: refund.amount,
        status: refund.status,
        createdAt: refund.createdAt,
      })
    ),
    batchTitle: (payment['batchTitle'] as string | null | undefined) ?? null,
    cropName: typed.cropName,
    createdAt: typed.createdAt,
  };
}

async function attachBatchTitles(
  payments: Record<string, unknown>[]
): Promise<void> {
  if (payments.length === 0) {
    return;
  }

  const orderIds = new Set(
    payments
      .map((payment) => payment['orderId'])
      .filter(
        (orderId): orderId is string | mongoose.Types.ObjectId =>
          orderId instanceof mongoose.Types.ObjectId || typeof orderId === 'string'
      )
      .map((orderId) => String(orderId))
  );

  if (orderIds.size === 0) {
    return;
  }

  const orders = await OrderModel.find({ _id: { $in: [...orderIds] } })
    .select('_id batchTitle')
    .lean();

  const titleByOrderId = new Map<string, string>();
  for (const order of orders) {
    titleByOrderId.set(String(order._id), order.batchTitle);
  }

  for (const payment of payments) {
    const orderId = payment['orderId'];
    payment['batchTitle'] =
      typeof orderId === 'string' ||
      orderId instanceof mongoose.Types.ObjectId
        ? (titleByOrderId.get(String(orderId)) ?? null)
        : null;
  }
}

export async function listMyPayments(
  buyerEmail: string,
  filters: ListPaymentsFilters
): Promise<PaginatedPaymentsResult> {
  const normalizedEmail = buyerEmail.trim().toLowerCase();
  if (normalizedEmail === '') {
    throw new AppHttpError(401, 'Unauthorized: authentication required.');
  }

  const page = parsePositiveInteger(filters['page'], 1, 'page');
  const limit = parseBoundedInteger(
    filters['limit'],
    PAYMENT_PAGE_SIZE,
    PAYMENT_MAX_PAGE_SIZE,
    'limit'
  );

  const query: Record<string, unknown> = { buyerEmail: normalizedEmail };

  if (filters['status'] !== undefined && filters['status'] !== null && filters['status'] !== '') {
    if (typeof filters['status'] !== 'string') {
      throw new AppHttpError(400, 'Status filter must be a string.');
    }
    const status = filters['status'].trim();
    if (!PAYMENT_STATUSES.includes(status as (typeof PAYMENT_STATUSES)[number])) {
      throw new AppHttpError(
        400,
        `Invalid status filter. Allowed values: ${PAYMENT_STATUSES.join(', ')}.`
      );
    }
    query['status'] = status;
  }

  const skip = (page - 1) * limit;

  const [payments, total] = await Promise.all([
    PaymentModel.find(query)
      .select(PAYMENT_LIST_SAFE_PROJECTION)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    PaymentModel.countDocuments(query),
  ]);

  const items = payments as unknown as Record<string, unknown>[];
  await attachBatchTitles(items);

  return {
    payments: items.map((payment) => toPaymentListItem(payment)),
    total,
    page,
    totalPages: Math.ceil(total / limit),
  };
}

export async function listAdminPayments(
  filters: ListPaymentsFilters
): Promise<PaginatedPaymentsResult & { totalValidRevenue: number }> {
  const page = parsePositiveInteger(filters['page'], 1, 'page');
  const limit = parseBoundedInteger(
    filters['limit'],
    PAYMENT_PAGE_SIZE,
    PAYMENT_MAX_PAGE_SIZE,
    'limit'
  );

  const query: Record<string, unknown> = {};

  if (filters['status'] !== undefined && filters['status'] !== null && filters['status'] !== '') {
    if (typeof filters['status'] !== 'string') {
      throw new AppHttpError(400, 'Status filter must be a string.');
    }
    const status = filters['status'].trim();
    if (!PAYMENT_STATUSES.includes(status as (typeof PAYMENT_STATUSES)[number])) {
      throw new AppHttpError(
        400,
        `Invalid status filter. Allowed values: ${PAYMENT_STATUSES.join(', ')}.`
      );
    }
    query['status'] = status;
  }

  if (filters['gateway'] !== undefined && filters['gateway'] !== null && filters['gateway'] !== '') {
    if (typeof filters['gateway'] !== 'string') {
      throw new AppHttpError(400, 'Gateway filter must be a string.');
    }
    const gateway = filters['gateway'].trim();
    if (!PAYMENT_GATEWAYS.includes(gateway as (typeof PAYMENT_GATEWAYS)[number])) {
      throw new AppHttpError(
        400,
        `Invalid gateway filter. Allowed values: ${PAYMENT_GATEWAYS.join(', ')}.`
      );
    }
    query['gateway'] = gateway;
  }

  const skip = (page - 1) * limit;

  const [payments, total, totalValidRevenuePoisha] = await Promise.all([
    PaymentModel.find(query)
      .select(PAYMENT_LIST_SAFE_PROJECTION)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    PaymentModel.countDocuments(query),
    PaymentModel.aggregate<{ totalValidRevenuePoisha: number }>([
      { $match: { status: 'VALID' } },
      {
        $project: {
          amountPoisha: {
            $toInt: {
              $round: { $multiply: ['$amount', 100] },
            },
          },
          succeededRefundPoisha: {
            $sum: {
              $map: {
                input: {
                  $filter: {
                    input: '$refunds',
                    as: 'refund',
                    cond: { $eq: ['$$refund.status', 'succeeded'] },
                  },
                },
                as: 'refund',
                in: {
                  $toInt: {
                    $round: { $multiply: ['$$refund.amount', 100] },
                  },
                },
              },
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          totalValidRevenuePoisha: {
            $sum: { $subtract: ['$amountPoisha', '$succeededRefundPoisha'] },
          },
        },
      },
    ]),
  ]);

  const revenueResult = totalValidRevenuePoisha[0];
  const totalValidRevenuePoishaValue =
    revenueResult !== undefined && revenueResult !== null
      ? revenueResult.totalValidRevenuePoisha
      : 0;

  const totalValidRevenue = totalValidRevenuePoishaValue / 100;

  const items = payments as unknown as Record<string, unknown>[];
  await attachBatchTitles(items);

  return {
    payments: items.map((payment) => toPaymentListItem(payment)),
    total,
    page,
    totalPages: Math.ceil(total / limit),
    totalValidRevenue,
  };
}

function parsePositiveInteger(
  raw: unknown,
  defaultValue: number,
  fieldName: string
): number {
  if (raw === undefined || raw === null) {
    return defaultValue;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppHttpError(400, `${fieldName} must be an integer ≥ 1.`);
  }

  return parsed;
}

function parseBoundedInteger(
  raw: unknown,
  defaultValue: number,
  maxValue: number,
  fieldName: string
): number {
  if (raw === undefined || raw === null) {
    return defaultValue;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppHttpError(400, `${fieldName} must be an integer ≥ 1.`);
  }
  if (parsed > maxValue) {
    throw new AppHttpError(
      400,
      `${fieldName} cannot exceed ${maxValue}.`
    );
  }

  return parsed;
}

/* ------------------------------------------------------------------------- */
/* Step 12.7 — Admin Stripe refund initiation                                 */
/* ------------------------------------------------------------------------- */

/** Instance-local fixed window per admin email + payment id (docs/03 §10.4). */
function enforceRefundRateLimit(rateLimitKey: string): void {
  const now = Date.now();

  for (const [key, entry] of refundRateWindows) {
    if (now - entry.start >= RATE_LIMIT_WINDOW_MS) {
      refundRateWindows.delete(key);
    }
  }

  const current = refundRateWindows.get(rateLimitKey);
  if (!current || now - current.start >= RATE_LIMIT_WINDOW_MS) {
    refundRateWindows.set(rateLimitKey, { start: now, count: 1 });
    return;
  }

  if (current.count >= env.paymentRefundRateLimitMax) {
    throw new AppHttpError(
      429,
      'Too many refund requests. Please try again later.'
    );
  }

  current.count += 1;
}

/**
 * Only `{ amount }` is read from the request body. Client-supplied buyer email,
 * order id, gateway, currency, or status are never used as authoritative data.
 * Persisted amounts are major-unit BDT with exactly 2 dp (D5).
 */
function parseRefundRequestAmount(rawBody: unknown): number {
  if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const amount = (rawBody as Record<string, unknown>)['amount'];
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new AppHttpError(400, 'Refund amount must be a positive number in BDT.');
  }

  const exactPoisha = amount * 100;
  const roundedPoisha = Math.round(exactPoisha);
  if (
    Math.abs(exactPoisha - roundedPoisha) > 1e-6 ||
    !Number.isSafeInteger(roundedPoisha)
  ) {
    throw new AppHttpError(400, 'Refund amount must have at most 2 decimal places.');
  }

  return roundedPoisha / 100;
}

function sumPoisha(
  refunds: readonly IRefundEntry[],
  statuses: readonly RefundStatus[]
): number {
  return refunds
    .filter((refund) => statuses.includes(refund.status))
    .reduce((total, refund) => total + toPoisha(refund.amount), 0);
}

/**
 * POST /api/admin/payments/:paymentId/refunds — Admin-only Stripe refund
 * initiation (D4 / API-06 / docs/02 §10.7 / docs/03 §8.4).
 *
 * Safe sequence:
 * 1. Reserve: one atomic conditional `$push` re-checks
 *    `amount − (Σ succeeded + Σ pending/processing) ≥ requested` on integer
 *    poisha and creates an append-only `pending` entry with a persisted
 *    `gatewayIdempotencyKey`, committed before any gateway call.
 * 2. Dispatch: commit `pending` → `processing` before starting the HTTP call.
 * 3. Execute: Stripe Refunds API outside any MongoDB transaction with the
 *    same persisted idempotency key and identical request parameters.
 * 4. Persist: promote-only outcome on that entry, derived summary recompute,
 *    and order `paymentStatus` → `refunded` only on exact full refund.
 *
 * A definitive Stripe 4xx rejection settles the entry `failed` and releases
 * its reservation; an ambiguous exception leaves it `processing` with its
 * reservation held; webhooks and reconciliation settle it later.
 */
export async function initiatePaymentRefund(
  rawPaymentId: unknown,
  rawBody: unknown,
  adminEmail: string | undefined,
  options: RefundPaymentOptions = {}
): Promise<AdminRefundResult> {
  const normalizedAdminEmail = (adminEmail ?? '').trim().toLowerCase();
  if (normalizedAdminEmail === '') {
    throw new AppHttpError(401, 'Unauthorized: authentication required.');
  }

  if (typeof rawPaymentId !== 'string' || !OBJECT_ID_PATTERN.test(rawPaymentId)) {
    throw new AppHttpError(400, 'Invalid payment ID.');
  }

  const requestedAmount = parseRefundRequestAmount(rawBody);
  const requestedPoisha = toPoisha(requestedAmount);

  enforceRefundRateLimit(`${normalizedAdminEmail}:${rawPaymentId}`);

  // Refunds need the mode-valid Stripe key, not FRONTEND_URL (Checkout only).
  const secretKey = resolveStripeSecretKey();
  if (!secretKey) {
    throw new AppHttpError(503, 'Payment service is currently unavailable.');
  }

  const paymentId = new mongoose.Types.ObjectId(rawPaymentId);
  const payment = await PaymentModel.findById(paymentId).lean();
  if (!payment) {
    throw new AppHttpError(404, 'Payment not found.');
  }

  const paymentIntentId = extractStripeId(payment.stripePaymentIntentId, 'pi_');
  const chargeId = extractStripeId(payment.stripeChargeId, 'ch_');
  const gatewayReference = paymentIntentId
    ? { payment_intent: paymentIntentId }
    : chargeId
      ? { charge: chargeId }
      : null;

  if (
    payment.gateway !== 'stripe' ||
    payment.status !== 'VALID' ||
    payment.currency !== 'BDT' ||
    !gatewayReference
  ) {
    throw new AppHttpError(400, 'Payment is not eligible for a Stripe refund.');
  }

  // D4 / docs/02 §10.7 item 6 / docs/03 §5.3: refunds are permitted only for
  // cancelled orders in `refund_pending`. Never refund a confirmed/paid order
  // into an undocumented confirmed/refunded state.
  const order = await OrderModel.findById(payment.orderId).lean();
  if (
    !order ||
    order.status !== 'cancelled' ||
    order.paymentStatus !== 'refund_pending'
  ) {
    throw new AppHttpError(400, 'Order is not eligible for a refund.');
  }

  const existingRefunds = Array.isArray(payment.refunds) ? payment.refunds : [];
  const amountPoisha = toPoisha(payment.amount);
  const succeededPoisha = sumPoisha(existingRefunds, ['succeeded']);
  const inFlightPoisha = sumPoisha(existingRefunds, ['pending', 'processing']);
  if (amountPoisha - (succeededPoisha + inFlightPoisha) < requestedPoisha) {
    throw new AppHttpError(400, 'Refund amount exceeds the remaining refundable amount.');
  }

  const refundAttemptId = randomUUID();
  const gatewayIdempotencyKey = `refund_${refundAttemptId}`;
  const reservationEntry: IRefundEntry = {
    refundAttemptId,
    amount: requestedAmount,
    status: 'pending',
    createdAt: new Date(),
    gatewayIdempotencyKey,
    stripeEventIds: [],
    initiatedBy: normalizedAdminEmail,
  };

  // Step 1 — Reserve (transaction; filter re-checks the live document at update
  // time so concurrent initiations cannot jointly over-refund). The derived
  // summary is recomputed from the live `refunds[]` inside this transaction so
  // a settlement committed after the pre-read can never be overwritten.
  const reservationSession = await mongoose.startSession();
  let reserved = false;
  try {
    await reservationSession.withTransaction(async () => {
      const liveOrder = await OrderModel.findOne({
        _id: payment.orderId,
        status: 'cancelled',
        paymentStatus: 'refund_pending',
      })
        .session(reservationSession)
        .lean();
      if (!liveOrder) {
        throw new AppHttpError(400, 'Order is not eligible for a refund.');
      }

      const reservation = await PaymentModel.updateOne(
        {
          _id: paymentId,
          gateway: 'stripe',
          status: 'VALID',
          currency: 'BDT',
          $expr: {
            $gte: [
              {
                $subtract: [
                  { $toInt: { $round: { $multiply: ['$amount', 100] } } },
                  {
                    $add: [
                      sumRefundStatusPoisha(['succeeded']),
                      sumRefundStatusPoisha(['pending', 'processing']),
                    ],
                  },
                ],
              },
              requestedPoisha,
            ],
          },
        },
        { $push: { refunds: reservationEntry } },
        { session: reservationSession }
      );
      if (reservation.matchedCount !== 1) {
        reserved = false;
        return;
      }
      reserved = true;

      const livePayment = await PaymentModel.findById(paymentId)
        .session(reservationSession)
        .lean();
      if (!livePayment) {
        throw new Error('Payment not found during refund reservation.');
      }
      const liveSummary = deriveRefundSummary(
        Array.isArray(livePayment.refunds) ? livePayment.refunds : []
      );
      const summarySet: Record<string, unknown> = {
        refundAmount: liveSummary.refundAmount,
      };
      if (liveSummary.refundStatus !== null) {
        summarySet['refundStatus'] = liveSummary.refundStatus;
      }
      await PaymentModel.updateOne(
        { _id: paymentId },
        { $set: summarySet },
        { session: reservationSession }
      );
    });
  } finally {
    await reservationSession.endSession();
  }

  if (!reserved) {
    throw new AppHttpError(400, 'Refund amount exceeds the remaining refundable amount.');
  }

  // Step 2 — Commit the dispatch marker BEFORE any external gateway call.
  const dispatch = await PaymentModel.updateOne(
    {
      _id: paymentId,
      refunds: { $elemMatch: { refundAttemptId, status: 'pending' } },
    },
    { $set: { 'refunds.$[entry].status': 'processing' } },
    { arrayFilters: [{ 'entry.refundAttemptId': refundAttemptId }] }
  );
  if (dispatch.matchedCount !== 1) {
    // Invariant violation: never send a gateway call without a committed marker.
    throw new AppHttpError(503, 'Payment service is currently unavailable.');
  }

  // Step 3 — Execute outside any MongoDB transaction, reusing the persisted
  // idempotency key with identical request parameters.
  const stripeParams: Stripe.RefundCreateParams = {
    ...gatewayReference,
    amount: requestedPoisha,
    currency: PAYMENT_CURRENCY,
    metadata: {
      refundAttemptId,
      tranId: payment.tranId,
    },
  };

  let stripeRefund: StripeRefundResponse | null = null;
  let gatewayErrorName: string | null = null;
  let definitiveRejection = false;
  try {
    const createStripeRefund =
      options.createStripeRefund ?? createDefaultStripeRefund(secretKey);
    stripeRefund = await createStripeRefund(stripeParams, {
      idempotencyKey: gatewayIdempotencyKey,
    });
  } catch (error) {
    // SDK error `type` is a safe class label (no message, raw body, or secrets).
    gatewayErrorName =
      error instanceof Stripe.errors.StripeError
        ? error.type
        : error instanceof Error
          ? error.name
          : 'UnknownError';
    definitiveRejection = isDefinitiveStripeRejection(error);
    console.error(
      'Stripe refund request failed:',
      gatewayErrorName,
      definitiveRejection ? '(definitive rejection)' : '(ambiguous outcome)'
    );
  }

  // Step 4 — Persist the verified result (short transaction) when available.
  // A definitive Stripe 4xx rejection settles the attempt `failed` through the
  // promote-only path, releasing the reservation; ambiguous errors leave it
  // `processing` with the reservation held and never re-dispatch (D2).
  const targetStatus = stripeRefund
    ? mapStripeRefundStatus(stripeRefund.status)
    : definitiveRejection
      ? 'failed'
      : undefined;
  try {
    await applyRefundOutcome({
      paymentId,
      refundAttemptId,
      status: targetStatus ?? undefined,
      gatewayRefundId: stripeRefund?.id,
      verifiedAt: targetStatus === 'succeeded' ? new Date() : undefined,
      gatewayResponse: stripeRefund
        ? sanitizeRefundGatewayResponse(stripeRefund)
        : gatewayErrorName
          ? { errorType: gatewayErrorName }
          : undefined,
    });
  } catch (error) {
    console.error(
      'Refund settlement failed:',
      error instanceof Error ? error.name : 'UnknownError'
    );
    throw new AppHttpError(503, 'Payment service is currently unavailable.');
  }

  const finalPayment = await PaymentModel.findById(paymentId).lean();
  if (!finalPayment) {
    throw new AppHttpError(503, 'Payment service is currently unavailable.');
  }

  const finalRefunds = Array.isArray(finalPayment.refunds) ? finalPayment.refunds : [];
  const finalEntry = finalRefunds.find(
    (refund) => refund.refundAttemptId === refundAttemptId
  );
  const finalSummary = deriveRefundSummary(finalRefunds);
  const finalSucceededPoisha = sumPoisha(finalRefunds, ['succeeded']);

  return {
    refundAttemptId,
    amount: requestedAmount,
    currency: 'BDT',
    status: finalEntry?.status ?? 'processing',
    refundStatus: finalSummary.refundStatus ?? 'processing',
    refundAmount: finalSummary.refundAmount,
    // §10.6/§10.7: refundableAmount = amount − Σ succeeded; in-flight entries
    // additionally reserve the allocatable remainder in the atomic filter.
    refundableAmount: toMajorBdt(
      Math.max(0, toPoisha(finalPayment.amount) - finalSucceededPoisha)
    ),
  };
}

/**
 * Direct-retrieval reconciliation (Step 12.8.2 / Phase 1).
 *
 * Retrieves an existing Stripe refund by its persisted `gatewayRefundId` and, when
 * the evidence is sufficient and matches the local attempt, settles it through
 * the existing promote-only `applyRefundOutcome()` path. Never dispatches a new
 * refund and never regenerates or alters the original idempotency key.
 *
 * If retrieval fails, ownership/amount/currency/metadata mismatches, or the
 * attempt has no `gatewayRefundId`, the attempt stays `processing` with its
 * reservation held and the result is `inconclusive`.
 */
export async function reconcilePaymentRefund(
  rawPaymentId: unknown,
  rawRefundAttemptId: unknown,
  adminEmail: string | undefined,
  options: ReconcilePaymentRefundOptions = {}
): Promise<ReconcilePaymentRefundResult> {
  const normalizedAdminEmail = (adminEmail ?? '').trim().toLowerCase();
  if (normalizedAdminEmail === '') {
    throw new AppHttpError(401, 'Unauthorized: authentication required.');
  }

  if (typeof rawPaymentId !== 'string' || !OBJECT_ID_PATTERN.test(rawPaymentId)) {
    throw new AppHttpError(400, 'Invalid payment ID.');
  }
  if (typeof rawRefundAttemptId !== 'string' || rawRefundAttemptId === '') {
    throw new AppHttpError(400, 'Invalid refund attempt ID.');
  }

  const secretKey = resolveStripeSecretKey();
  if (!secretKey) {
    throw new AppHttpError(503, 'Payment service is currently unavailable.');
  }

  const paymentId = new mongoose.Types.ObjectId(rawPaymentId);
  const payment = await PaymentModel.findById(paymentId).lean();
  if (!payment) {
    throw new AppHttpError(404, 'Payment not found.');
  }

  const entry = Array.isArray(payment.refunds)
    ? payment.refunds.find((refund) => refund.refundAttemptId === rawRefundAttemptId)
    : undefined;
  if (!entry) {
    throw new AppHttpError(404, 'Refund attempt not found.');
  }

  const computeSummary = () => {
    const refunds = Array.isArray(payment.refunds) ? payment.refunds : [];
    const summary = deriveRefundSummary(refunds);
    const succeededPoisha = sumPoisha(refunds, ['succeeded']);
    return {
      status: entry.status,
      refundStatus: summary.refundStatus ?? 'processing',
      refundAmount: summary.refundAmount,
      refundableAmount: toMajorBdt(
        Math.max(0, toPoisha(payment.amount) - succeededPoisha)
      ),
    };
  };

  // No gateway refund id → cannot retrieve; stay processing.
  if (!entry.gatewayRefundId) {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'no_gateway_refund_id',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
    };
  }

  const retrieve =
    options.retrieveStripeRefund ?? createDefaultStripeRefundRetrieval(secretKey);

  let retrieved: StripeRefundResponse;
  try {
    retrieved = await retrieve(entry.gatewayRefundId);
  } catch {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'retrieval_failed',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
    };
  }

  // Ownership check (only when both sides have an id).
  const paymentIntentId = extractStripeId(payment.stripePaymentIntentId, 'pi_');
  const chargeId = extractStripeId(payment.stripeChargeId, 'ch_');
  const retrievedPi = extractStripeId(retrieved.payment_intent, 'pi_');
  const retrievedCharge = extractStripeId(retrieved.charge, 'ch_');

  if (paymentIntentId && retrievedPi && retrievedPi !== paymentIntentId) {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'ownership_mismatch',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
      retrievedStatus: retrieved.status ?? undefined,
    };
  }
  if (chargeId && retrievedCharge && retrievedCharge !== chargeId) {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'ownership_mismatch',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
      retrievedStatus: retrieved.status ?? undefined,
    };
  }

  // Amount check (poisha).
  if (toPoisha(retrieved.amount / 100) !== toPoisha(entry.amount)) {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'amount_mismatch',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
      retrievedStatus: retrieved.status ?? undefined,
    };
  }

  // Currency check.
  if (retrieved.currency && retrieved.currency.toLowerCase() !== payment.currency.toLowerCase()) {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'currency_mismatch',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
      retrievedStatus: retrieved.status ?? undefined,
    };
  }

  // Metadata check.
  const retrievedMetadata = (retrieved.metadata ?? {}) as Record<string, string | undefined>;
  if (
    retrievedMetadata['refundAttemptId'] !== undefined &&
    retrievedMetadata['refundAttemptId'] !== entry.refundAttemptId
  ) {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'metadata_mismatch',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
      retrievedStatus: retrieved.status ?? undefined,
    };
  }

  // Map Stripe status.
  const targetStatus = mapStripeRefundStatus(retrieved.status);
  if (targetStatus === null) {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'retrieval_failed',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
      retrievedStatus: retrieved.status ?? undefined,
    };
  }

  // Already terminal → no change.
  if (entry.status === 'succeeded' || entry.status === 'failed') {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'unchanged',
      reason: 'already_settled',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
      retrievedStatus: retrieved.status ?? undefined,
    };
  }

  // Settle through existing promote-only path.
  try {
    await applyRefundOutcome({
      paymentId,
      refundAttemptId: entry.refundAttemptId,
      status: targetStatus,
      gatewayRefundId: retrieved.id,
      verifiedAt: targetStatus === 'succeeded' ? new Date() : undefined,
      gatewayResponse: sanitizeRefundGatewayResponse(retrieved),
    });
  } catch {
    const s = computeSummary();
    return {
      refundAttemptId: entry.refundAttemptId,
      outcome: 'inconclusive',
      reason: 'retrieval_failed',
      status: s.status,
      refundStatus: s.refundStatus,
      refundAmount: s.refundAmount,
      refundableAmount: s.refundableAmount,
      gatewayRefundId: entry.gatewayRefundId,
      retrievedStatus: retrieved.status ?? undefined,
    };
  }

  // Re-read final state.
  const finalPayment = await PaymentModel.findById(paymentId).lean();
  const finalRefunds = Array.isArray(finalPayment?.refunds) ? finalPayment.refunds : [];
  const finalEntry = finalRefunds.find(
    (refund) => refund.refundAttemptId === entry.refundAttemptId
  );
  const finalSummaryObj = deriveRefundSummary(finalRefunds);
  const finalSucceededPoisha = sumPoisha(finalRefunds, ['succeeded']);

  return {
    refundAttemptId: entry.refundAttemptId,
    outcome: 'settled',
    reason: 'settled',
    status: finalEntry?.status ?? targetStatus,
    refundStatus: finalSummaryObj.refundStatus ?? 'processing',
    refundAmount: finalSummaryObj.refundAmount,
    refundableAmount: toMajorBdt(
      Math.max(0, toPoisha(payment.amount) - finalSucceededPoisha)
    ),
    gatewayRefundId: retrieved.id,
    retrievedStatus: retrieved.status ?? undefined,
  };
}
