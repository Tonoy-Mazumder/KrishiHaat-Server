import mongoose from 'mongoose';

import { AppHttpError } from '../user/user.service.js';
import { CropModel, type ICrop, type CropCategory } from './crop.model.js';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const CropCategoryList: string[] = [
  'Fruit',
  'Vegetable',
  'Rice & Grain',
  'Fish',
  'Honey & Dairy',
  'Spice',
];

function validateCategory(category: unknown): CropCategory {
  if (typeof category !== 'string') {
    throw new AppHttpError(400, 'Category must be a string.');
  }

  const normalized = category.trim();
  if (!CropCategoryList.includes(normalized as CropCategory)) {
    throw new AppHttpError(
      400,
      `Invalid category. Allowed values: ${CropCategoryList.join(', ')}.`
    );
  }

  return normalized as CropCategory;
}

function parseObjectId(rawId: string): mongoose.Types.ObjectId {
  if (!OBJECT_ID_PATTERN.test(rawId)) {
    throw new AppHttpError(400, 'Invalid crop ID.');
  }

  return new mongoose.Types.ObjectId(rawId);
}

function validateImageUrl(image: unknown): string {
  if (typeof image !== 'string' || image.trim() === '') {
    throw new AppHttpError(400, 'Image must be a non-empty URL.');
  }

  const trimmed = image.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new AppHttpError(400, 'Image must be an HTTP or HTTPS URL.');
    }
  } catch {
    throw new AppHttpError(400, 'Image must be a valid URL.');
  }

  return trimmed;
}

function validateName(name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new AppHttpError(400, 'Name must be a non-empty string.');
  }

  return name.trim();
}

/**
 * Create a new crop (Admin only).
 * Name is trimmed but original display casing is preserved.
 * Case-insensitive uniqueness is enforced by the MongoDB unique index.
 */
export async function createCrop(rawBody: unknown): Promise<ICrop> {
  if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const body = rawBody as Record<string, unknown>;

  const name = validateName(body['name']);
  const category = validateCategory(body['category']);
  const image = validateImageUrl(body['image']);
  const season =
    body['season'] !== undefined && body['season'] !== null
      ? String(body['season']).trim()
      : undefined;
  const description =
    body['description'] !== undefined && body['description'] !== null
      ? String(body['description']).trim()
      : undefined;
  const isActive = body['isActive'] === undefined ? true : Boolean(body['isActive']);

  try {
    const crop = await CropModel.create({
      name,
      category,
      image,
      ...(season !== undefined ? { season } : {}),
      ...(description !== undefined ? { description } : {}),
      isActive,
    });

    return crop.toObject() as unknown as ICrop;
  } catch (error) {
    // E11000 duplicate key from the case-insensitive unique index on `name`.
    if (
      error instanceof Error &&
      'code' in error &&
      (error as { code?: number }).code === 11000
    ) {
      throw new AppHttpError(
        409,
        'A crop with this name already exists (case-insensitive).'
      );
    }
    throw error;
  }
}

/**
 * List active crops for the public listing (Public).
 * Only `isActive: true` crops are returned.
 */
export async function listCrops(): Promise<ICrop[]> {
  const crops = await CropModel.find({ isActive: true })
    .sort({ createdAt: -1, name: 1 })
    .lean();

  return crops as unknown as ICrop[];
}

/**
 * Get a single crop by ID (Public).
 */
export async function getCropById(rawId: string): Promise<ICrop> {
  const objectId = parseObjectId(rawId);

  const crop = await CropModel.findById(objectId).lean();
  if (!crop) {
    throw new AppHttpError(404, 'Crop not found.');
  }

  return crop as unknown as ICrop;
}

/**
 * Update a crop by ID (Admin only).
 * Supports renaming with case-insensitive uniqueness guard and activate/deactivate.
 */
export async function updateCrop(
  rawId: string,
  rawBody: unknown
): Promise<ICrop> {
  const objectId = parseObjectId(rawId);

  if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const body = rawBody as Record<string, unknown>;
  const update: Record<string, unknown> = {};

  if (body['name'] !== undefined) {
    update.name = validateName(body['name']);
  }

  if (body['category'] !== undefined) {
    update.category = validateCategory(body['category']);
  }

  if (body['image'] !== undefined) {
    update.image = validateImageUrl(body['image']);
  }

  if (body['season'] !== undefined) {
    update.season =
      body['season'] === null ? null : String(body['season']).trim();
  }

  if (body['description'] !== undefined) {
    update.description =
      body['description'] === null ? null : String(body['description']).trim();
  }

  if (body['isActive'] !== undefined) {
    update.isActive = Boolean(body['isActive']);
  }

  if (Object.keys(update).length === 0) {
    throw new AppHttpError(400, 'No valid fields provided to update.');
  }

  try {
    const crop = await CropModel.findByIdAndUpdate(objectId, update, {
      new: true,
      runValidators: true,
    }).lean();

    if (!crop) {
      throw new AppHttpError(404, 'Crop not found.');
    }

    return crop as unknown as ICrop;
  } catch (error) {
    if (error instanceof AppHttpError) {
      throw error;
    }

    // E11000 duplicate key from the case-insensitive unique index on `name`.
    if (
      error instanceof Error &&
      'code' in error &&
      (error as { code?: number }).code === 11000
    ) {
      throw new AppHttpError(
        409,
        'A crop with this name already exists (case-insensitive).'
      );
    }

    throw error;
  }
}

/**
 * Delete a crop by ID (Admin only).
 * Rejects if the crop is referenced by any batch.
 *
 * NOTE: The Batch module does not exist yet, so the batch-reference guard
 * cannot be enforced at this time. When `modules/batch` is implemented,
 * add a `BatchModel.exists({ cropId: objectId })` check here and reject
 * deletion with a clear error if any batch references this crop.
 * For now, deletion proceeds without the batch-reference guard.
 */
export async function deleteCrop(rawId: string): Promise<void> {
  const objectId = parseObjectId(rawId);

  const crop = await CropModel.findById(objectId).lean();
  if (!crop) {
    throw new AppHttpError(404, 'Crop not found.');
  }

  // Batch-reference guard placeholder (Batch module not yet implemented):
  // Uncomment and implement when modules/batch exists:
  //
  // const batchExists = await BatchModel.exists({ cropId: objectId });
  // if (batchExists) {
  //   throw new AppHttpError(409, 'Cannot delete crop: it is referenced by one or more batches.');
  // }

  await CropModel.findByIdAndDelete(objectId);
}
