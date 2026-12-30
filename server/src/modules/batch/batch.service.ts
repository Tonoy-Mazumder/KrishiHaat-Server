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
 * Mutable fields on the general batch update path. Everything else is immutable —
 * in particular `totalKg` (approved Option A inventory policy) and `availableKg`
 * (changed only by validated payment deduction).
 */
const MUTABLE_BATCH_FIELDS: ReadonlySet<string> = new Set([
  'title',
  'description',
  'image',
  'district',
  'harvestDate',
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

/**
 * Strict ISO-8601 date or timestamp string: `YYYY-MM-DD` or
 * `YYYY-MM-DDTHH:mm(:ss(.sss)?)?(Z|[+-]HH:mm)`. The pattern plus calendar
 * range checks avoid permissive `Date.parse()` behavior (which would accept
 * strings like "December 31, 2027" or roll over impossible dates like
 * "2027-02-30").
 */
const ISO_DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2}))?$/;

function parseIsoDateString(value: string): Date | null {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  // Verify the calendar date is real (rejects e.g. 2027-02-30 rollover).
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(0, 0, 0, 0);
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return null;
  }

  // When a time component is present, check its ranges and the offset.
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) {
      return null;
    }

    const offset = match[8];
    if (offset !== undefined && offset !== 'Z') {
      const offsetHour = Number(offset.slice(1, 3));
      const offsetMinute = Number(offset.slice(4, 6));
      if (offsetHour > 23 || offsetMinute > 59) {
        return null;
      }
    }
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function validateFutureDate(value: unknown, fieldName: string): Date {
  let parsed: Date | null = null;

  if (value instanceof Date) {
    parsed = Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    parsed = trimmed === '' ? null : parseIsoDateString(trimmed);
  }

  if (parsed === null) {
    throw new AppHttpError(
      400,
      `${fieldName} must be a valid date.`
    );
  }

  // Day-granularity comparison using the server's local calendar day,
  // unchanged from the previous Date-instance-only implementation.
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const input = new Date(parsed.getTime());
  input.setHours(0, 0, 0, 0);

  if (input <= now) {
    throw new AppHttpError(
      400,
      `${fieldName} must be a future date.`
    );
  }

  return parsed;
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
    operatorEmail: operator.email.trim().toLowerCase(),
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
 * - `totalKg` is immutable after creation; any PATCH containing it is rejected
 *   with a 400 error (approved Option A inventory policy), even if the value
 *   matches the stored value.
 * - Other immutable fields (snapshots, status, availableKg, etc.) are ignored.
 * - `availableKg` starts equal to `totalKg` and can only decrease through a
 *   successfully validated payment's atomic conditional deduction.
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
  if (batch.operatorEmail.trim().toLowerCase() !== operatorEmail.trim().toLowerCase()) {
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
    // totalKg is fixed at creation (approved Option A). Reject explicitly —
    // never silently ignore and never allow a same-value bypass. Checking
    // before any database write also prevents partial updates when totalKg
    // is combined with another mutable field.
    if (key === 'totalKg') {
      throw new AppHttpError(
        400,
        'totalKg cannot be changed after batch creation.'
      );
    }

    // Other immutable fields cannot be changed through the general update path.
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
    } else if (key === 'pricePerKg') {
      update.pricePerKg = validateMoney(updates[key], 'pricePerKg');
    } else if (key === 'minOrderKg') {
      const newMinOrderKg = validatePositiveNumber(
        updates[key],
        'minOrderKg'
      );

      // minOrderKg must not exceed the batch's fixed totalKg.
      if (newMinOrderKg > batch.totalKg) {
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
