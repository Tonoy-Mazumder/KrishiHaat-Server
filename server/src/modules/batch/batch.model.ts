import mongoose, { Schema, type Model } from 'mongoose';

import { CROP_CATEGORIES, type CropCategory } from '../crop/crop.model.js';

/**
 * Allowed batch statuses (Req — D2 database design, §3.3).
 */
export type BatchStatus = 'open' | 'dispatched' | 'delivered' | 'cancelled';

export const BATCH_STATUSES: BatchStatus[] = [
  'open',
  'dispatched',
  'delivered',
  'cancelled',
];

/**
 * TypeScript representation of a batch document (Req — D2 §3.3).
 */
export interface IBatch {
  _id: mongoose.Types.ObjectId | string;
  cropId: mongoose.Types.ObjectId;
  cropName: string;
  category: CropCategory;
  title: string;
  description: string;
  image: string;
  district: string;
  harvestDate: Date;
  totalKg: number;
  availableKg: number;
  pricePerKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  status: BatchStatus;
  operatorName: string;
  operatorEmail: string;
  farmName: string;
  createdAt: Date;
}

/**
 * Fields that clients are not allowed to change through the general update path.
 * Snapshots (cropName, category, operatorName, operatorEmail, farmName) are immutable
 * after creation. `totalKg` is immutable after creation (approved inventory policy).
 * `status` has its own transition endpoint. `availableKg` changes only through a
 * validated payment's atomic conditional deduction (Order/Payment module), not
 * batch edits. `totalKg` is rejected explicitly by the service; the other fields
 * are ignored on the general update path.
 */
export const IMMUTABLE_BATCH_FIELDS: ReadonlySet<string> = new Set([
  'cropId',
  'cropName',
  'category',
  'operatorName',
  'operatorEmail',
  'farmName',
  'status',
  'totalKg',
  'availableKg',
  'createdAt',
]);

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function hasAtMostTwoDecimals(value: number): boolean {
  const multiplied = value * 100;
  return Number.isInteger(multiplied) || Math.abs(multiplied - Math.round(multiplied)) < 1e-9;
}

const batchSchema = new Schema<IBatch>(
  {
    cropId: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'Crop',
    },
    cropName: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      required: true,
      enum: CROP_CATEGORIES,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    image: {
      type: String,
      required: true,
    },
    district: {
      type: String,
      required: true,
    },
    harvestDate: {
      type: Date,
      required: true,
    },
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    // Approved inventory policy (Option A): totalKg is fixed at creation.
    // Schema immutability is defence-in-depth; the service returns a clear
    // 400 error when a PATCH includes totalKg.
    totalKg: {
      type: Number,
      required: true,
      min: 0,
      immutable: true,
    },
    availableKg: {
      type: Number,
      required: true,
      min: 0,
    },
    pricePerKg: {
      type: Number,
      required: true,
      min: 0,
    },
    minOrderKg: {
      type: Number,
      required: true,
      min: 0,
    },
    deliveryCharge: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      required: true,
      enum: BATCH_STATUSES,
      default: 'open',
    },
    operatorName: {
      type: String,
      required: true,
      trim: true,
    },
    operatorEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    farmName: {
      type: String,
      required: true,
      trim: true,
    },
  },
  {
    collection: 'batches',
    strict: true,
  }
);

/**
 * Index on `operatorEmail` for efficient ownership lookups (operator → batches).
 * Proposed — D2 database design, §3.3 notes this index as Proposed.
 */
batchSchema.index({ operatorEmail: 1 });

/**
 * Index on `status` for efficient public listing queries (open batches).
 */
batchSchema.index({ status: 1 });

export const BatchModel: Model<IBatch> =
  (mongoose.models['Batch'] as Model<IBatch> | undefined) ??
  mongoose.model<IBatch>('Batch', batchSchema);

export {
  isValidHttpUrl,
  hasAtMostTwoDecimals,
};
