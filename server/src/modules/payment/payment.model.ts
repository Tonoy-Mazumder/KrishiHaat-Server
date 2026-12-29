import mongoose, { Schema, type Model } from 'mongoose';

/**
 * Gateway discriminator (D2 — confirmed canonical payment schema).
 * Stripe is the only active gateway in the current implementation scope;
 * `sslcommerz` is retained as the requirements-specified discriminator value
 * but is outside the current Stripe-only scope.
 */
export type PaymentGateway = 'sslcommerz' | 'stripe';

export const PAYMENT_GATEWAYS: PaymentGateway[] = ['sslcommerz', 'stripe'];

/**
 * Canonical payment status enum (Req, unchanged by D2/D4/D23).
 * Raw gateway statuses live in `gatewayStatus` for audit only.
 */
export type PaymentStatus = 'VALID' | 'FAILED' | 'CANCELLED';

export const PAYMENT_STATUSES: PaymentStatus[] = ['VALID', 'FAILED', 'CANCELLED'];

/**
 * Per-attempt refund entry status (D4 refined — own state machine).
 */
export type RefundStatus = 'pending' | 'processing' | 'succeeded' | 'failed';

export const REFUND_STATUSES: RefundStatus[] = [
  'pending',
  'processing',
  'succeeded',
  'failed',
];

/**
 * Payment-level derived refund summary (D4 refined — recomputed from
 * `refunds[]`, never hand-written; absent means no refund entries).
 */
export type PaymentRefundStatus = 'processing' | 'failed' | 'succeeded';

export const PAYMENT_REFUND_STATUSES: PaymentRefundStatus[] = [
  'processing',
  'failed',
  'succeeded',
];

/**
 * Resume progress for one Stripe refund absence-search run, persisted on the
 * refund entry itself (D2 §10.3, §10.7 item 7 — no new collection).
 */
export interface IRefundAbsenceSearch {
  scope: string;
  lowerBound: Date;
  searchUpperBound: Date;
  startedAt: Date;
  cursor?: string;
  lastPageAt?: Date;
}

/**
 * Append-only refund attempt entry embedded in `payments.refunds[]`
 * (D2 §10.3, §10.7). Entries are never overwritten or removed by a later
 * initiation; only the targeted entry's own fields transition.
 */
export interface IRefundEntry {
  refundAttemptId: string;
  gatewayRefundId?: string;
  amount: number;
  status: RefundStatus;
  createdAt: Date;
  verifiedAt?: Date;
  gatewayIdempotencyKey?: string;
  stripeEventIds: string[];
  gatewayResponse?: Record<string, unknown>;
  initiatedBy?: mongoose.Types.ObjectId | string;
  absenceSearch?: IRefundAbsenceSearch;
}

/**
 * TypeScript representation of a payment document
 * (D2 §3.5 canonical core + §10.3 extension fields).
 */
export interface IPayment {
  _id: mongoose.Types.ObjectId | string;
  gateway: PaymentGateway;
  orderId: mongoose.Types.ObjectId;
  batchId: mongoose.Types.ObjectId;
  tranId: string;
  valId?: string;
  amount: number;
  currency: 'BDT';
  status: PaymentStatus;
  gatewayStatus?: string;
  paymentMethod?: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  refunds: IRefundEntry[];
  createdAt: Date;
  stripePaymentIntentId?: string;
  stripeSessionId?: string;
  stripeChargeId?: string;
  stripeEventId?: string;
  refundStatus?: PaymentRefundStatus;
  refundAmount?: number;
  rawGatewayResponse?: Record<string, unknown>;
}

const refundAbsenceSearchSchema = new Schema<IRefundAbsenceSearch>(
  {
    scope: {
      type: String,
      required: true,
    },
    lowerBound: {
      type: Date,
      required: true,
    },
    // Immutable for the lifetime of the run: a resumed run never uses an
    // expanded upper bound (D2 §10.7 item 7).
    searchUpperBound: {
      type: Date,
      required: true,
      immutable: true,
    },
    startedAt: {
      type: Date,
      required: true,
    },
    cursor: {
      type: String,
    },
    lastPageAt: {
      type: Date,
    },
  },
  { _id: false, strict: true }
);

const refundEntrySchema = new Schema<IRefundEntry>(
  {
    refundAttemptId: {
      type: String,
      required: true,
    },
    gatewayRefundId: {
      type: String,
    },
    // Major-unit BDT, 2 dp (D5); exact cap/remainder checks run on integer
    // poisha in the atomic reservation service, not in the schema.
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      required: true,
      enum: REFUND_STATUSES,
    },
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    // Required by the documented application rule when status = 'succeeded'
    // (verified gateway result only, never from a client redirect).
    verifiedAt: {
      type: Date,
    },
    // Required by the documented application rule for Stripe refund attempts;
    // generated once at reservation and reused with identical parameters.
    gatewayIdempotencyKey: {
      type: String,
    },
    // Append-only event-id claim; never cleared or replaced (D4/D10.9).
    stripeEventIds: {
      type: [String],
      default: [],
    },
    // Sanitised per-attempt gateway response/error — must contain no secrets.
    gatewayResponse: {
      type: Schema.Types.Mixed,
    },
    // Acting admin (Proposed audit note); documented as ObjectId/Email.
    initiatedBy: {
      type: Schema.Types.Mixed,
    },
    absenceSearch: {
      type: refundAbsenceSearchSchema,
    },
  },
  { _id: false, strict: true }
);

const paymentSchema = new Schema<IPayment>(
  {
    gateway: {
      type: String,
      required: true,
      enum: PAYMENT_GATEWAYS,
    },
    orderId: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'Order',
    },
    batchId: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'Batch',
    },
    // Copied from the order's immutable tranId; explicitly NOT unique
    // (multiple payment attempts per order are legal — Req/D6).
    tranId: {
      type: String,
      required: true,
      immutable: true,
    },
    valId: {
      type: String,
    },
    // Major-unit BDT, 2 dp (D5); amount equality is checked on integer poisha
    // against order.totalAmount in the service layer.
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      required: true,
      enum: ['BDT'],
      default: 'BDT',
    },
    status: {
      type: String,
      required: true,
      enum: PAYMENT_STATUSES,
    },
    gatewayStatus: {
      type: String,
    },
    paymentMethod: {
      type: String,
    },
    buyerEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      immutable: true,
    },
    operatorEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      immutable: true,
    },
    cropName: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    refunds: {
      type: [refundEntrySchema],
      default: [],
    },
    // Payment-outcome event id, required by the application on the record
    // created by each webhook-processed payment-outcome event (D3/D10.3).
    // Optional at schema level because records without it are legal (partial
    // unique index) and refund events write only to refunds[].stripeEventIds.
    // Immutable so a second event id cannot clobber the claim.
    stripeEventId: {
      type: String,
      immutable: true,
    },
    stripePaymentIntentId: {
      type: String,
    },
    stripeSessionId: {
      type: String,
    },
    stripeChargeId: {
      type: String,
    },
    // Derived summary (D4 refined): recomputed from refunds[], never
    // hand-written. Absent = no refund entries.
    refundStatus: {
      type: String,
      enum: PAYMENT_REFUND_STATUSES,
    },
    refundAmount: {
      type: Number,
      min: 0,
      default: 0,
    },
    // Sanitised payment-level gateway payload — must contain no secrets.
    rawGatewayResponse: {
      type: Schema.Types.Mixed,
    },
    // Manual createdAt (D8A): no `timestamps: true`, no `updatedAt`.
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
  },
  {
    collection: 'payments',
    strict: true,
    // `ensurePaymentIndexes()` in server.ts is the single source of truth for
    // payment indexes, including the two partial unique indexes that share a
    // key pattern with another index. Disable Mongoose autoIndex to avoid
    // competing index builds at startup.
    autoIndex: false,
  }
);

/**
 * Indexes (D2 §7.5, §10.6). All are defined here for inspection and created
 * explicitly by `ensurePaymentIndexes()` at server startup.
 *
 * The partial unique indexes carry explicit names: `orderId_1_valid_unique`
 * must coexist with the plain `{ orderId: 1 }` index (same key pattern,
 * different options would otherwise collide on the default `orderId_1` name).
 * `refunds_stripeEventIds_1_unique` keeps its existing name so a previously
 * created unconditional index on this path conflicts loudly at startup rather
 * than silently coexisting with the partial index.
 */
paymentSchema.index({ orderId: 1 });
paymentSchema.index({ status: 1, createdAt: -1 });
paymentSchema.index({ operatorEmail: 1, status: 1 });
paymentSchema.index({ buyerEmail: 1, createdAt: -1 });
paymentSchema.index({ gateway: 1, createdAt: -1 });
paymentSchema.index(
  { orderId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'VALID' },
    name: 'orderId_1_valid_unique',
  }
);
paymentSchema.index(
  { stripeEventId: 1 },
  {
    unique: true,
    partialFilterExpression: { stripeEventId: { $type: 'string' } },
    name: 'stripeEventId_1_string_unique',
  }
);
// Partial unique multikey cross-document backstop only (D4/D10.6/D10.9):
// filter to documents with at least one string event id so empty `refunds` or
// `stripeEventIds` arrays cannot produce conflicting unique-index sentinel
// keys. Same-Payment duplicate claiming must be enforced transactionally by
// future refund webhook/application logic.
paymentSchema.index(
  { 'refunds.stripeEventIds': 1 },
  {
    unique: true,
    partialFilterExpression: { 'refunds.stripeEventIds': { $type: 'string' } },
    name: 'refunds_stripeEventIds_1_unique',
  }
);
paymentSchema.index({ refundStatus: 1 });
paymentSchema.index({ 'refunds.status': 1 });

export const PaymentModel: Model<IPayment> =
  (mongoose.models['Payment'] as Model<IPayment> | undefined) ??
  mongoose.model<IPayment>('Payment', paymentSchema);

/**
 * Ensures the payment indexes exist at startup (D2 §7.5, §10.6), mirroring
 * `ensureOrderIndexes` and `ensureCropIndexes`. `createIndex` is idempotent for
 * an existing index with matching key, name, and options; no existing index is
 * dropped or recreated.
 *
 * The three unique indexes enforce critical integrity invariants (D16 one
 * VALID payment per order, D3 Stripe payment-event idempotency, D4 refund-event
 * cross-document backstop), so a conflict fails startup loudly rather than
 * silently disabling the guard. Secondary indexes are best-effort with a
 * warning, matching `ensureOrderIndexes`.
 */
export async function ensurePaymentIndexes(): Promise<void> {
  await PaymentModel.collection.createIndex(
    { orderId: 1 },
    {
      unique: true,
      partialFilterExpression: { status: 'VALID' },
      name: 'orderId_1_valid_unique',
    }
  );
  await PaymentModel.collection.createIndex(
    { stripeEventId: 1 },
    {
      unique: true,
      partialFilterExpression: { stripeEventId: { $type: 'string' } },
      name: 'stripeEventId_1_string_unique',
    }
  );
  await PaymentModel.collection.createIndex(
    { 'refunds.stripeEventIds': 1 },
    {
      unique: true,
      partialFilterExpression: { 'refunds.stripeEventIds': { $type: 'string' } },
      name: 'refunds_stripeEventIds_1_unique',
    }
  );

  try {
    await PaymentModel.collection.createIndex({ orderId: 1 });
    await PaymentModel.collection.createIndex({ status: 1, createdAt: -1 });
    await PaymentModel.collection.createIndex({ operatorEmail: 1, status: 1 });
    await PaymentModel.collection.createIndex({ buyerEmail: 1, createdAt: -1 });
    await PaymentModel.collection.createIndex({ gateway: 1, createdAt: -1 });
    await PaymentModel.collection.createIndex({ refundStatus: 1 });
    await PaymentModel.collection.createIndex({ 'refunds.status': 1 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Payment secondary index sync warning: ${message}`);
  }

  console.log('Payment indexes synced.');
}
