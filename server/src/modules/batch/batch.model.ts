import mongoose, { Schema, type Model } from 'mongoose';
import { CROP_CATEGORIES, type CropCategory } from '../crop/crop.model.js';

export type BatchStatus = 'open' | 'dispatched' | 'delivered' | 'cancelled';

export const BATCH_STATUSES: BatchStatus[] = [
  'open',
  'dispatched',
  'delivered',
  'cancelled',
];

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

export const IMMUTABLE_BATCH_FIELDS: ReadonlySet<string> = new Set([
  'cropId',
  'cropName',
  'category',
  'operatorName',
  'operatorEmail',
  'farmName',
  'createdAt',
  'status',
  'availableKg',
]);

export function isValidHttpUrl(string: string): boolean {
  try {
    const url = new URL(string);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function hasAtMostTwoDecimals(value: number): boolean {
  return Math.round(value * 100) / 100 === value;
}

const batchSchema = new Schema<IBatch>(
  {
    cropId: {
      type: Schema.Types.ObjectId,
      ref: 'Crop',
      required: true,
      immutable: true,
    },
    cropName: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    category: {
      type: String,
      required: true,
      enum: CROP_CATEGORIES,
      immutable: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 3,
      maxlength: 120,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    image: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: isValidHttpUrl,
        message: 'Batch image must be a valid HTTP or HTTPS URL.',
      },
    },
    district: {
      type: String,
      required: true,
      trim: true,
    },
    harvestDate: {
      type: Date,
      required: true,
    },
    totalKg: {
      type: Number,
      required: true,
      min: 1,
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
      min: 0.01,
      validate: {
        validator: hasAtMostTwoDecimals,
        message: 'Price per kg can have at most 2 decimal places.',
      },
    },
    minOrderKg: {
      type: Number,
      required: true,
      min: 1,
    },
    deliveryCharge: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: hasAtMostTwoDecimals,
        message: 'Delivery charge can have at most 2 decimal places.',
      },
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
      immutable: true,
    },
    operatorEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      immutable: true,
    },
    farmName: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  }
);

batchSchema.index({ status: 1 });
batchSchema.index({ district: 1 });
batchSchema.index({ category: 1 });
batchSchema.index({ operatorEmail: 1 });
batchSchema.index({ harvestDate: 1 });

export const BatchModel: Model<IBatch> =
  mongoose.models.Batch || mongoose.model<IBatch>('Batch', batchSchema);
