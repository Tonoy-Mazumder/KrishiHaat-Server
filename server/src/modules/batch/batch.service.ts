import mongoose from 'mongoose';

import { AppHttpError } from '../user/user.service.js';
import { UserModel, type IUser } from '../user/user.model.js';
import {
  BatchModel,
  type IBatch,
  type BatchStatus,
  BATCH_STATUSES,
  IMMUTABLE_BATCH_FIELDS,
  isValidHttpUrl,
  hasAtMostTwoDecimals,
} from './batch.model.js';
import { isValidBangladeshDistrict } from '../../constants/bangladesh-districts.js';
import { CropModel } from '../crop/crop.model.js';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 9;

const ALLOWED_SORT_VALUES: ReadonlySet<string> = new Set([
  'price-asc',
  'price-desc',
  'harvestDate-asc',
]);

/**
 * Mutable fields on the general batch update path. Everything else is immutable.
 */
const MUTABLE_BATCH_FIELDS: ReadonlySet<string> = new Set([
  'title',
  'description',
  'image',
  'district',
  'harvestDate',
  'totalKg',
  'pricePerKg',
  'minOrderKg',
  'deliveryCharge',
]);

function parseObjectId(rawId: string): mongoose.Types.ObjectId {
  if (!OBJECT_ID_PATTERN.test(rawId)) {
    throw new AppHttpError(400, 'Invalid batch ID.');
  }

  return new mongoose.Types.ObjectId(rawId);
}

function validatePositiveNumber(
  value: unknown,
  fieldName: string
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new AppHttpError(
      400,
      `${fieldName} must be a positive number.`
    );
  }

  return value;
}

function validateMoney(
  value: unknown,
  fieldName: string
): number {
  const num = validatePositiveNumber(value, fieldName);

  if (!hasAtMostTwoDecimals(num)) {
    throw new AppHttpError(
      400,
      `${fieldName} must have at most 2 decimal places.`
    );
  }

  return num;
}

function validateNonEmptyString(
  value: unknown,
  fieldName: string
): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppHttpError(
      400,
      `${fieldName} must be a non-empty string.`
    );
  }

  return value.trim();
}

function validateDistrict(value: unknown): string {
  const district = validateNonEmptyString(value, 'district');

  if (!isValidBangladeshDistrict(district)) {
    throw new AppHttpError(400, 'Invalid Bangladesh district.');
  }

  return district;
}

function validateFutureDate(value: unknown, fieldName: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new AppHttpError(
      400,
      `${fieldName} must be a valid date.`
    );
  }

  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const input = new Date(value);
  input.setHours(0, 0, 0, 0);

  if (input <= now) {
    throw new AppHttpError(
      400,
      `${fieldName} must be a future date.`
    );
  }

  return value as Date;
}

function validateSort(sort: unknown): string {
  if (typeof sort !== 'string') {
    throw new AppHttpError(400, 'Sort must be a string.');
  }

  if (!ALLOWED_SORT_VALUES.has(sort)) {
    throw new AppHttpError(
      400,
      `Invalid sort value. Allowed values: ${Array.from(ALLOWED_SORT_VALUES).join(', ')}.`
    );
  }

  return sort;
}

function validatePageLimit(page: unknown, limit: unknown): {
  page: number;
  limit: number;
} {
  const parsedPage =
    page === undefined || page === null ? DEFAULT_PAGE : Number(page);
  const parsedLimit =
    limit === undefined || limit === null ? DEFAULT_LIMIT : Number(limit);

  if (
    !Number.isInteger(parsedPage) ||
    parsedPage < 1
  ) {
    throw new AppHttpError(400, 'Page must be an integer ≥ 1.');
  }

  if (
    !Number.isInteger(parsedLimit) ||
    parsedLimit < 1
  ) {
    throw new AppHttpError(400, 'Limit must be an integer ≥ 1.');
  }

  return { page: parsedPage, limit: parsedLimit };
}

function buildSearchCondition(search: unknown): Record<string, unknown> | null {
  if (
    typeof search !== 'string' ||
    search.trim() === ''
  ) {
    return null;
  }

  const terms = search
    .trim()
    .split(/\s+/)
    .filter((term) => term.length > 0);

  if (terms.length === 0) {
    return null;
  }

  const andConditions = terms.map((term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    return {
      $or: [{ title: regex }, { cropName: regex }],
    };
  });

  return { $and: andConditions };
}

function buildSortCondition(sort: string): Record<string, 1 | -1> {
  switch (sort) {
    case 'price-asc':
      return { pricePerKg: 1 };
    case 'price-desc':
      return { pricePerKg: -1 };
    case 'harvestDate-asc':
      return { harvestDate: 1 };
    default:
      // Created-at descending is the default ordering but is not exposed
      // as a user-selectable sort option.
      return { createdAt: -1 };
  }
}

/**
 * Look up the authenticated operator's full profile from MongoDB.
 * Used to snap operatorName and farmName when creating a batch.
 */
async function getOperatorProfile(operatorEmail: string): Promise<IUser> {
  const normalizedEmail = operatorEmail.trim().toLowerCase();
  const operator = await UserModel.findOne({ email: normalizedEmail }).lean();

  if (!operator) {
    throw new AppHttpError(401, 'Unauthorized: operator account not found.');
  }

  if (operator.role !== 'operator') {
    throw new AppHttpError(403, 'Forbidden: only operators can create batches.');
  }

  if (!operator.isVerified) {
    throw new AppHttpError(
      403,
      'Forbidden: operator account is not verified. Batch creation requires admin verification.'
    );
  }

  return operator as unknown as IUser;
}

/**
 * Create a new batch (verified operator only).
 * - The referenced crop must exist and be active.
 * - cropName and category are snapshots copied from the crop.
 * - operatorName, operatorEmail, farmName are snapshots from the operator.
 * - availableKg is initialized from totalKg.
 * - status defaults to 'open'.
 */
export async function createBatch(
  rawBody: unknown,
  operatorEmail: string
): Promise<IBatch> {
  const operator = await getOperatorProfile(operatorEmail);

  if (
    typeof rawBody !== 'object' ||
    rawBody === null ||
    Array.isArray(rawBody)
  ) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const body = rawBody as Record<string, unknown>;

  const cropId = parseObjectId(
    typeof body['cropId'] === 'string' ? body['cropId'] : ''
  );
  const title = validateNonEmptyString(body['title'], 'title');
  const description = validateNonEmptyString(
    body['description'],
    'description'
  );
  const image = validateNonEmptyString(body['image'], 'image');

  if (!isValidHttpUrl(image)) {
    throw new AppHttpError(400, 'Image must be a valid HTTP or HTTPS URL.');
  }

  const district = validateDistrict(body['district']);
  const harvestDate = validateFutureDate(body['harvestDate'], 'harvestDate');
  const totalKg = validatePositiveNumber(body['totalKg'], 'totalKg');
  const pricePerKg = validateMoney(body['pricePerKg'], 'pricePerKg');
  const minOrderKg = validatePositiveNumber(body['minOrderKg'], 'minOrderKg');
  const deliveryCharge = validateMoney(
    body['deliveryCharge'],
    'deliveryCharge'
  );

  if (minOrderKg > totalKg) {
    throw new AppHttpError(
      400,
      'minOrderKg cannot be greater than totalKg.'
    );
  }

  // The referenced crop must exist and be active.
  const crop = await CropModel.findById(cropId).lean();
  if (!crop) {
    throw new AppHttpError(404, 'Referenced crop not found.');
  }

  if (!crop.isActive) {
    throw new AppHttpError(
      400,
      'Cannot create a batch from an inactive crop.'
    );
  }

  const batch = await BatchModel.create({
    cropId,
    cropName: crop.name,
    category: crop.category,
    title,
    description,
    image,
    district,
    harvestDate,
    createdAt: new Date(),
    totalKg,
    availableKg: totalKg,
    pricePerKg,
    minOrderKg,
    deliveryCharge,
    status: 'open',
    operatorName: operator.name,
    operatorEmail: operator.email,
    farmName: operator.farmName ?? '',
  });

  return batch.toObject() as unknown as IBatch;
}

/**
 * Get a single batch by ID (public).
 */
export async function getBatchById(rawId: string): Promise<IBatch> {
  const objectId = parseObjectId(rawId);

  const batch = await BatchModel.findById(objectId).lean();
  if (!batch) {
    throw new AppHttpError(404, 'Batch not found.');
  }

  return batch as unknown as IBatch;
}

/**
 * List public batches with server-side search, category/district filter,
 * sorting, and pagination.
 *
 * Response shape: { batches, total, page, totalPages }
 */
export interface ListBatchesFilters {
  search?: string;
  category?: string;
  district?: string;
  sort?: string;
  page?: number | string;
  limit?: number | string;
}

export interface ListBatchesResult {
  batches: IBatch[];
  total: number;
  page: number;
  totalPages: number;
}

export async function listBatches(
  filters: ListBatchesFilters
): Promise<ListBatchesResult> {
  const { page, limit } = validatePageLimit(filters.page, filters.limit);

  const query: Record<string, unknown> = {};

  // Search: unanchored case-insensitive $or regex over title and cropName.
  // Whitespace-split terms are ANDed; each term must match at least one field.
  const searchCondition = buildSearchCondition(filters.search);
  if (searchCondition !== null) {
    const existingAnd = Array.isArray(query.$and) ? query.$and : [];
    query.$and = [...existingAnd, searchCondition];
  }

  // Category filter.
  if (
    typeof filters.category === 'string' &&
    filters.category.trim() !== ''
  ) {
    query.category = filters.category.trim();
  }

  // District filter.
  if (
    typeof filters.district === 'string' &&
    filters.district.trim() !== ''
  ) {
    query.district = filters.district.trim();
  }

  const sort = filters.sort ? validateSort(filters.sort) : undefined;
  const sortCondition = buildSortCondition(sort ?? 'createdAt-desc');

  const skip = (page - 1) * limit;

  const [batches, total] = await Promise.all([
    BatchModel.find(query)
      .sort(sortCondition)
      .skip(skip)
      .limit(limit)
      .lean(),
    BatchModel.countDocuments(query),
  ]);

  const totalPages = Math.ceil(total / limit);

  return {
    batches: batches as unknown as IBatch[],
    total,
    page,
    totalPages,
  };
}

/**
 * Update an operator's own open batch.
 * - Only the owning operator (operatorEmail match) may update.
 * - Only open batches can be updated.
 * - Immutable fields (snapshots, status, availableKg, etc.) are ignored.
 * - totalKg cannot be reduced below availableKg (maintains 0 ≤ availableKg ≤ totalKg).
 *   NOTE: The Order Module does not exist yet, so kg-sold-from-orders cannot be
 *   checked. When orders exist, the service should also verify
 *   `newTotalKg >= kgSoldFromOrders`.
 */
export async function updateBatch(
  rawId: string,
  rawUpdates: unknown,
  operatorEmail: string
): Promise<IBatch> {
  const objectId = parseObjectId(rawId);

  const batch = await BatchModel.findById(objectId).lean();
  if (!batch) {
    throw new AppHttpError(404, 'Batch not found.');
  }

  // Only the owning operator may update.
  if (batch.operatorEmail !== operatorEmail.trim().toLowerCase()) {
    throw new AppHttpError(
      403,
      'Forbidden: you do not own this batch.'
    );
  }

  // Only open batches can be updated.
  if (batch.status !== 'open') {
    throw new AppHttpError(
      400,
      `Batch is ${batch.status}; only open batches can be updated.`
    );
  }

  if (
    typeof rawUpdates !== 'object' ||
    rawUpdates === null ||
    Array.isArray(rawUpdates)
  ) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const updates = rawUpdates as Record<string, unknown>;
  const update: Record<string, unknown> = {};

  for (const key of Object.keys(updates)) {
    // Immutable fields cannot be changed through the general update path.
    if (IMMUTABLE_BATCH_FIELDS.has(key)) {
      continue;
    }

    // Reject unknown fields outright.
    if (!MUTABLE_BATCH_FIELDS.has(key)) {
      throw new AppHttpError(
        400,
        `Field "${key}" cannot be updated.`
      );
    }

    if (key === 'title') {
      update.title = validateNonEmptyString(updates[key], 'title');
    } else if (key === 'description') {
      update.description = validateNonEmptyString(
        updates[key],
        'description'
      );
    } else if (key === 'image') {
      const imageUrl = validateNonEmptyString(updates[key], 'image');
      if (!isValidHttpUrl(imageUrl)) {
        throw new AppHttpError(400, 'Image must be a valid HTTP or HTTPS URL.');
      }
      update.image = imageUrl;
    } else if (key === 'district') {
      update.district = validateDistrict(updates[key]);
    } else if (key === 'harvestDate') {
      update.harvestDate = validateFutureDate(updates[key], 'harvestDate');
    } else if (key === 'totalKg') {
      const newTotalKg = validatePositiveNumber(updates[key], 'totalKg');

      // Maintain the 0 ≤ availableKg ≤ totalKg invariant.
      if (newTotalKg < batch.availableKg) {
        throw new AppHttpError(
          400,
          'totalKg cannot be reduced below availableKg.'
        );
      }

      update.totalKg = newTotalKg;
    } else if (key === 'pricePerKg') {
      update.pricePerKg = validateMoney(updates[key], 'pricePerKg');
    } else if (key === 'minOrderKg') {
      const newMinOrderKg = validatePositiveNumber(
        updates[key],
        'minOrderKg'
      );

      // minOrderKg must not exceed totalKg (use the new totalKg if being updated,
      // otherwise the current totalKg).
      const effectiveTotalKg: number =
        update.totalKg !== undefined ? (update.totalKg as number) : batch.totalKg;

      if (newMinOrderKg > effectiveTotalKg) {
        throw new AppHttpError(
          400,
          'minOrderKg cannot be greater than totalKg.'
        );
      }

      update.minOrderKg = newMinOrderKg;
    } else if (key === 'deliveryCharge') {
      update.deliveryCharge = validateMoney(
        updates[key],
        'deliveryCharge'
      );
    }
  }

  if (Object.keys(update).length === 0) {
    throw new AppHttpError(400, 'No valid fields provided to update.');
  }

  const updatedBatch = await BatchModel.findByIdAndUpdate(
    objectId,
    { $set: update },
    { new: true, runValidators: true }
  ).lean();

  if (!updatedBatch) {
    throw new AppHttpError(404, 'Batch not found.');
  }

  return updatedBatch as unknown as IBatch;
}

export type { IBatch, BatchStatus };
export { BATCH_STATUSES, IMMUTABLE_BATCH_FIELDS };
