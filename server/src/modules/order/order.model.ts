import mongoose, { Schema, type Model } from 'mongoose';

/**
 * Allowed order statuses (Req — D2 database design, §3.4).
 */
export type OrderStatus =
  | 'pending'
  | 'confirmed'
  | 'dispatched'
  | 'delivered'
  | 'failed'
  | 'cancelled';

export const ORDER_STATUSES: OrderStatus[] = [
  'pending',
  'confirmed',
  'dispatched',
  'delivered',
  'failed',
  'cancelled',
];

/**
 * Allowed order payment statuses (Req — D2 database design, §3.4).
 * The Proposed fourth value `refunded` is written only after a fully verified
 * gateway refund whose cumulative succeeded amount equals the payment amount
 * on integer poisha (D4 refined / API-06).
 */
export type OrderPaymentStatus = 'unpaid' | 'paid' | 'refund_pending' | 'refunded';

export const ORDER_PAYMENT_STATUSES: OrderPaymentStatus[] = [
  'unpaid',
  'paid',
  'refund_pending',
  'refunded',
];

/**
 * Rating and review embedded in an order (Req confirmed optional feature —
 * D2 §3.6, D14/D18). Exactly one per order, set only after delivery through
 * the atomic `review: null` conditional update, and immutable once set:
 * there is no edit, delete, or moderation path (D18).
 */
export interface IOrderReview {
  rating: number;
  comment: string;
  createdAt: Date;
  reviewerName?: string;
}

/**
 * TypeScript representation of an order document (Req — D2 §3.4).
 */
export interface IOrder {
  _id: mongoose.Types.ObjectId | string;
  batchId: mongoose.Types.ObjectId;
  batchTitle: string;
  cropName: string;
  image: string;
  harvestDate: Date;
  operatorEmail: string;
  farmName: string;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  deliveryAddress: string;
  deliveryDistrict: string;
  quantityKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  tranId: string;
  review: IOrderReview | null;
  createdAt: Date;
}

/**
 * Review sub-schema (D2 §3.6). Stored inline with `_id: false` so an order
 * holds exactly the documented fields.
 *
 * The inner fields are `immutable: true` as defence-in-depth for D18
 * (reviews are immutable once set): Mongoose allows the initial value on a
 * newly cast sub-document, so the documented atomic
 * `findOneAndUpdate({ ..., review: null }, { $set: { review: ... } })` write
 * path still works, while later modification attempts on an existing review
 * are rejected.
 */
const orderReviewSchema = new Schema<IOrderReview>(
  {
    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
      immutable: true,
    },
    comment: {
      type: String,
      required: true,
      trim: true,
      minlength: 3,
      maxlength: 500,
      immutable: true,
    },
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
    reviewerName: {
      type: String,
      trim: true,
      immutable: true,
    },
  },
  { _id: false, strict: true }
);

const orderSchema = new Schema<IOrder>(
  {
    batchId: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'Batch',
      immutable: true,
    },
    // Batch snapshots (D8B confirmed types) — immutable so later batch edits
    // cannot rewrite order history (D2 §3.4, §6 item 6).
    batchTitle: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    cropName: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    image: {
      type: String,
      required: true,
      immutable: true,
    },
    harvestDate: {
      type: Date,
      required: true,
      immutable: true,
    },
    operatorEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      immutable: true,
    },
    farmName: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    // Buyer identity snapshots — from the logged-in user only, immutable.
    buyerName: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    buyerEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      immutable: true,
    },
    // Order-form fields (D7B phone policy, D7A district list).
    buyerPhone: {
      type: String,
      required: true,
      trim: true,
    },
    deliveryAddress: {
      type: String,
      required: true,
      trim: true,
    },
    deliveryDistrict: {
      type: String,
      required: true,
      trim: true,
    },
    quantityKg: {
      type: Number,
      required: true,
      min: 1,
    },
    // Price snapshots copied from the batch at order time — immutable.
    pricePerKg: {
      type: Number,
      required: true,
      min: 0,
      immutable: true,
    },
    deliveryCharge: {
      type: Number,
      required: true,
      min: 0,
      immutable: true,
    },
    // Always calculated on the server (D5 half-up, 2 dp) — immutable.
    totalAmount: {
      type: Number,
      required: true,
      min: 0,
      immutable: true,
    },
    status: {
      type: String,
      required: true,
      enum: ORDER_STATUSES,
      default: 'pending',
    },
    paymentStatus: {
      type: String,
      required: true,
      enum: ORDER_PAYMENT_STATUSES,
      default: 'unpaid',
    },
    // Unique per order (Req); generated server-side in D6 format before
    // payment starts. Immutable once committed.
    tranId: {
      type: String,
      required: true,
      immutable: true,
    },
    // NOTE: `review` is deliberately NOT schema-level `immutable: true`.
    // Mongoose strips immutable paths from update `$set` operations (verified
    // in mongoose 9 `lib/helpers/query/handleImmutable.js`), which would
    // silently break the documented atomic `review: null` write path of
    // D2 §3.6. D18 immutability is enforced by: no edit/delete endpoint
    // existing, the `review: null` atomic filter, and the immutable
    // subdocument fields above.
    review: { type: orderReviewSchema, default: null },
    // Manual createdAt (D8A): no `timestamps: true`, no `updatedAt`.
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
  },
  {
    collection: 'orders',
    strict: true,
  }
);

/**
 * Indexes (D2 §7.4). The unique `tranId` index is Req and is the
 * authoritative duplicate guard behind the bounded E11000 retry in the
 * order service. The remaining indexes are Proposed.
 */
orderSchema.index({ tranId: 1 }, { unique: true });
orderSchema.index({ buyerEmail: 1, createdAt: -1 });
orderSchema.index({ buyerEmail: 1, status: 1 });
orderSchema.index({ batchId: 1 });
orderSchema.index({ operatorEmail: 1, 'review.rating': 1 });

export const OrderModel: Model<IOrder> =
  (mongoose.models['Order'] as Model<IOrder> | undefined) ??
  mongoose.model<IOrder>('Order', orderSchema);

/**
 * Ensures the order indexes exist at startup (D2 §7.4). Called once from
 * server.ts, mirroring `ensureCropIndexes`. The unique `tranId` index is
 * created explicitly (not wrapped) so a duplicate-key failure at startup is
 * loud rather than silent; the Proposed secondary indexes are best-effort.
 */
export async function ensureOrderIndexes(): Promise<void> {
  await OrderModel.collection.createIndex({ tranId: 1 }, { unique: true });

  try {
    await OrderModel.collection.createIndex({ buyerEmail: 1, createdAt: -1 });
    await OrderModel.collection.createIndex({ buyerEmail: 1, status: 1 });
    await OrderModel.collection.createIndex({ batchId: 1 });
    await OrderModel.collection.createIndex({
      operatorEmail: 1,
      'review.rating': 1,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Order secondary index sync warning: ${message}`);
  }

  console.log('Order indexes synced.');
}
