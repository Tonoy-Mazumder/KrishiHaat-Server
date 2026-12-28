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
    // Disable Mongoose's automatic index building for this model. autoIndex
    // creates `name_1` without the schema's collation, which races with
    // `ensureCropIndexes()` (drop + recreate with collation) at startup and
    // throws IndexOptionsConflict. `ensureCropIndexes()` in server.ts is the
    // single source of truth for crop indexes.
    autoIndex: false,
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

function hasExpectedNameCollation(index: {
  name?: string;
  unique?: boolean;
  collation?: { locale?: string; strength?: number };
}): boolean {
  return (
    index.name === 'name_1' &&
    index.unique === true &&
    index.collation?.locale === 'en' &&
    index.collation?.strength === 2
  );
}

/**
 * Ensures the case-insensitive unique index on `name` exists with collation.
 * Called once at server startup (see server.ts). Drops any existing
 * `name_1` index and recreates it with collation `{ locale: 'en', strength: 2 }`
 * so case-only variations are treated as duplicates while original display
 * casing is preserved.
 *
 * Robust to races with Mongoose autoIndex: if another process recreates
 * `name_1` without collation between drop and create, we retry once.
 */
export async function ensureCropIndexes(): Promise<void> {
  const ensureNameIndex = async (): Promise<void> => {
    const indexes = (await CropModel.collection.indexes()) as Array<{
      name?: string;
      unique?: boolean;
      collation?: { locale?: string; strength?: number };
    }>;
    const existing = indexes.find((index) => index.name === 'name_1');

    if (existing && hasExpectedNameCollation(existing)) {
      return;
    }

    if (existing) {
      try {
        await CropModel.collection.dropIndex('name_1');
      } catch (error) {
        const code = (error as { code?: number }).code;
        const codeName = (error as { codeName?: string }).codeName;
        if (code !== 27 && codeName !== 'IndexNotFound') {
          throw error;
        }
      }
    }

    await CropModel.collection.createIndex(
      { name: 1 },
      { unique: true, collation: { locale: 'en', strength: 2 } }
    );
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await ensureNameIndex();
      break;
    } catch (error) {
      const code = (error as { code?: number }).code;
      const codeName = (error as { codeName?: string }).codeName;
      const isConflict =
        code === 85 || code === 86 || codeName === 'IndexOptionsConflict' || codeName === 'IndexKeySpecsConflict';
      if (!isConflict || attempt === 1) {
        throw error;
      }
      // Another index builder raced us; re-read and retry once.
    }
  }

  try {
    await CropModel.collection.createIndex({ isActive: 1 });
  } catch {
    // Index may already exist.
  }

  console.log('Crop indexes synced.');
}
