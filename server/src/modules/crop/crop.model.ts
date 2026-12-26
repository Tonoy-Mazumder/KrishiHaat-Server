import mongoose, { Schema, type Model } from 'mongoose';

/**
 * Allowed crop categories (Req — D2 database design, §3.2).
 */
export type CropCategory =
  | 'Fruit'
  | 'Vegetable'
  | 'Rice & Grain'
  | 'Fish'
  | 'Honey & Dairy'
  | 'Spice';

export const CROP_CATEGORIES: CropCategory[] = [
  'Fruit',
  'Vegetable',
  'Rice & Grain',
  'Fish',
  'Honey & Dairy',
  'Spice',
];

/**
 * TypeScript representation of a crop document (Req — D2 §3.2).
 */
export interface ICrop {
  _id: mongoose.Types.ObjectId | string;
  name: string;
  category: CropCategory;
  image: string;
  season?: string | null;
  description?: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const cropSchema = new Schema<ICrop>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      required: true,
      enum: CROP_CATEGORIES,
    },
    image: {
      type: String,
      required: true,
    },
    season: {
      type: String,
      required: false,
      trim: true,
    },
    description: {
      type: String,
      required: false,
      trim: true,
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
  },
  {
    collection: 'crops',
    timestamps: true,
    strict: true,
  }
);

/**
 * Case-insensitive unique index on `name` (Req — D9A).
 * Preserves original display casing; rejects case-only duplicates.
 * Applies to all documents regardless of `isActive` (no partial index).
 */
cropSchema.index(
  { name: 1 },
  { unique: true, collation: { locale: 'en', strength: 2 } }
);

/**
 * Index on `isActive` for efficient public listing queries.
 */
cropSchema.index({ isActive: 1 });

export const CropModel: Model<ICrop> =
  (mongoose.models['Crop'] as Model<ICrop> | undefined) ??
  mongoose.model<ICrop>('Crop', cropSchema);

/**
 * Ensures the case-insensitive unique index on `name` exists with collation.
 * Called once at server startup (see server.ts). Drops any existing
 * `name_1` index and recreates it with collation `{ locale: 'en', strength: 2 }`
 * so case-only variations are treated as duplicates while original display
 * casing is preserved.
 */
export async function ensureCropIndexes(): Promise<void> {
  try {
    await CropModel.collection.dropIndex('name_1');
  } catch {
    // Index may not exist yet — that's fine.
  }

  await CropModel.collection.createIndex(
    { name: 1 },
    { unique: true, collation: { locale: 'en', strength: 2 } }
  );

  try {
    await CropModel.collection.createIndex({ isActive: 1 });
  } catch {
    // Index may already exist.
  }

  console.log('Crop indexes synced.');
}
