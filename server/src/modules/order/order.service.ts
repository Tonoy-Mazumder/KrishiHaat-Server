import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';

import { isValidBangladeshDistrict } from '../../constants/bangladesh-districts.js';
import {
  isValidBangladeshPhone,
  normalizeBangladeshPhone,
} from '../../utils/phone.js';
import { BatchModel } from '../batch/batch.model.js';
import { AppHttpError } from '../user/user.service.js';
import {
  OrderModel,
  ORDER_STATUSES,
  type IOrder,
  type OrderStatus,
} from './order.model.js';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 9;

// D6 — tranId format: `KH-<UTC YYYYMMDDHHMMSS>-<10-char uppercase
// alphanumeric CSPRNG>`, exactly 28 characters.
const TRAN_ID_PREFIX = 'KH-';
const TRAN_ID_RANDOM_LENGTH = 10;
const TRAN_ID_MAX_ATTEMPTS = 3;
const TRAN_ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
// Rejection-sampling bound: floor(256 / 36) * 36 === 252. Bytes 252–255
// would bias the remainder mapping onto the 36-symbol alphabet, so they are
// discarded and redrawn. Never Math.random() — cryptographically secure RNG
// only (D2 §10.5).
const TRAN_ID_ACCEPT_LIMIT = 252;

function parseObjectId(rawId: string): mongoose.Types.ObjectId {
  if (!OBJECT_ID_PATTERN.test(rawId)) {
    throw new AppHttpError(400, 'Invalid batch ID.');
  }

  return new mongoose.Types.ObjectId(rawId);
}

function validateNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppHttpError(400, `${fieldName} must be a non-empty string.`);
  }

  return value.trim();
}

function validateDistrict(value: unknown): string {
  const district = validateNonEmptyString(value, 'deliveryDistrict');

  if (!isValidBangladeshDistrict(district)) {
    throw new AppHttpError(400, 'Invalid Bangladesh district.');
  }

  return district;
}

/**
 * D7B phone policy: Bangladesh mobile only, national `01XXXXXXXXX` or
 * international `+8801XXXXXXXXX`, normalized to E.164 before storage.
 */
function validateBuyerPhone(value: unknown): string {
  const phone = validateNonEmptyString(value, 'buyerPhone');

  if (!isValidBangladeshPhone(phone)) {
    throw new AppHttpError(
      400,
      'buyerPhone must be a valid Bangladesh mobile number ' +
        '(01XXXXXXXXX or +8801XXXXXXXXX).'
    );
  }

  return normalizeBangladeshPhone(phone);
}

/**
 * quantityKg must be a whole number of kilograms, at least 1 (D2 §3.4).
 * The minOrderKg / availableKg bounds are checked against the batch in
 * `createOrder` (rules 13–14).
 */
function validateQuantityKg(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AppHttpError(
      400,
      'quantityKg must be a whole number of kilograms (≥ 1).'
    );
  }

  return value;
}

function validatePageLimit(page: unknown, limit: unknown): {
  page: number;
  limit: number;
} {
  const parsedPage =
    page === undefined || page === null ? DEFAULT_PAGE : Number(page);
  const parsedLimit =
    limit === undefined || limit === null ? DEFAULT_LIMIT : Number(limit);

  if (!Number.isInteger(parsedPage) || parsedPage < 1) {
    throw new AppHttpError(400, 'Page must be an integer ≥ 1.');
  }

  if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
    throw new AppHttpError(400, 'Limit must be an integer ≥ 1.');
  }

  return { page: parsedPage, limit: parsedLimit };
}

function validateOrderStatusFilter(value: unknown): OrderStatus {
  if (typeof value !== 'string') {
    throw new AppHttpError(400, 'Status filter must be a string.');
  }

  const normalized = value.trim();
  if (!ORDER_STATUSES.includes(normalized as OrderStatus)) {
    throw new AppHttpError(
      400,
      `Invalid status filter. Allowed values: ${ORDER_STATUSES.join(', ')}.`
    );
  }

  return normalized as OrderStatus;
}

/**
 * Rounds a money amount to 2 decimal places, half-up (D5, D2 §3 intro).
 * Order amounts are mathematically exact at 2 dp (whole kg × 2-dp price +
 * 2-dp charge), so `Math.round` only corrects floating-point
 * representation error — a true half-up tie cannot occur here.
 */
function roundMoneyHalfUp(amount: number): number {
  return Math.round(amount * 100) / 100;
}

/**
 * Generates `length` uppercase-alphanumeric characters with a
 * cryptographically secure RNG using rejection sampling (D6).
 */
function generateRandomSegment(length: number): string {
  let segment = '';

  while (segment.length < length) {
    const byte = randomBytes(1).readUInt8(0);
    if (byte >= TRAN_ID_ACCEPT_LIMIT) {
      continue; // Rejected byte — redraw.
    }

    const character = TRAN_ID_ALPHABET[byte % TRAN_ID_ALPHABET.length];
    if (character !== undefined) {
      segment += character;
    }
  }

  return segment;
}

/**
 * Generates a D6 transaction ID: `KH-<UTC YYYYMMDDHHMMSS>-<10-char CSPRNG>`,
 * exactly 28 characters from `A–Z`, `0–9`, `-`.
 */
function generateTranId(): string {
  // `2026-12-27T10:30:45.123Z` → `20261227103045` (14 UTC digits).
  const timestamp = new Date()
    .toISOString()
    .replace(/[-:T]/g, '')
    .slice(0, 14);

  return `${TRAN_ID_PREFIX}${timestamp}-${generateRandomSegment(
    TRAN_ID_RANDOM_LENGTH
  )}`;
}

/**
 * True when an insert failed with an E11000 duplicate-key error on the
 * unique `tranId` index (D2 §7.4, §10.5).
 */
function isTranIdDuplicateError(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error)) {
    return false;
  }

  const mongoError = error as {
    code?: number;
    keyPattern?: Record<string, unknown>;
  };

  return (
    mongoError.code === 11000 &&
    mongoError.keyPattern?.['tranId'] !== undefined
  );
}

export interface OrderBuyer {
  email: string;
  name: string;
}

/**
 * Create a `pending` / `unpaid` order for the authenticated buyer
 * (Req — 00 L179, L270; D2 §8.4 rules 13–16).
 *
 * - Buyer identity comes exclusively from the token-verified account —
 *   never from the request body or URL (D2 §8.4 rule 19).
 * - `totalAmount` is always calculated on the server (D2 §8.4 rule 15).
 * - `availableKg` is NEVER modified here: stock drops only after a validated
 *   payment in the future Payment Module (D2 §8.4 rule 17, §9).
 * - A fresh D6 `tranId` is generated per insert attempt; the unique index
 *   is authoritative and an E11000 duplicate retries with a bounded count.
 */
export async function createOrder(
  rawBody: unknown,
  buyer: OrderBuyer
): Promise<IOrder> {
  if (
    typeof rawBody !== 'object' ||
    rawBody === null ||
    Array.isArray(rawBody)
  ) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const body = rawBody as Record<string, unknown>;

  // --- Order form fields (D2 §3.4) ---
  const batchId = parseObjectId(
    typeof body['batchId'] === 'string' ? body['batchId'] : ''
  );
  const buyerPhone = validateBuyerPhone(body['buyerPhone']);
  const deliveryAddress = validateNonEmptyString(
    body['deliveryAddress'],
    'deliveryAddress'
  );
  const deliveryDistrict = validateDistrict(body['deliveryDistrict']);
  const quantityKg = validateQuantityKg(body['quantityKg']);

  // --- Buyer identity: exclusively from the authenticated account ---
  const buyerEmail = buyer.email.trim().toLowerCase();
  if (buyerEmail === '') {
    throw new AppHttpError(401, 'Unauthorized: authentication required.');
  }
  const buyerName = validateNonEmptyString(buyer.name, 'name');

  // --- Load the batch and enforce the ordering rules (D2 §8.4) ---
  const batch = await BatchModel.findById(batchId).lean();
  if (!batch) {
    throw new AppHttpError(404, 'Batch not found.');
  }

  // Rule 13: order only from an open batch.
  if (batch.status !== 'open') {
    throw new AppHttpError(
      400,
      `Batch is not open for orders (current status: ${batch.status}).`
    );
  }

  // Rule 13: harvestDate must not have passed. Compared at day granularity,
  // consistent with how batch creation treats harvestDate as a calendar day
  // (see `validateFutureDate` in the batch service): ordering stays open
  // through the harvest day itself.
  const harvestDay = new Date(batch.harvestDate);
  harvestDay.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (harvestDay < today) {
    throw new AppHttpError(
      400,
      'The harvest date has passed; this batch can no longer be ordered.'
    );
  }

  // Rule 14: quantityKg ≥ batch minOrderKg.
  if (quantityKg < batch.minOrderKg) {
    throw new AppHttpError(
      400,
      `quantityKg must be at least the batch minimum of ${batch.minOrderKg} kg.`
    );
  }

  // Rule 14: quantityKg ≤ batch availableKg (this is an advisory pre-check
  // only — the atomic guard at validated payment is authoritative, D2 §9).
  if (quantityKg > batch.availableKg) {
    throw new AppHttpError(
      400,
      batch.availableKg <= 0
        ? 'This batch is sold out.'
        : `Only ${batch.availableKg} kg is available on this batch.`
    );
  }

  // --- Server-side total (D2 §8.4 rule 15, D5 half-up 2 dp) ---
  const totalAmount = roundMoneyHalfUp(
    quantityKg * batch.pricePerKg + batch.deliveryCharge
  );

  // --- Insert with a fresh D6 tranId per attempt. The unique `tranId`
  // index is authoritative: an E11000 duplicate regenerates the random
  // segment and retries with bounded attempts — never check-then-insert. ---
  for (let attempt = 1; attempt <= TRAN_ID_MAX_ATTEMPTS; attempt++) {
    try {
      const order = await OrderModel.create({
        batchId,
        batchTitle: batch.title,
        cropName: batch.cropName,
        image: batch.image,
        harvestDate: batch.harvestDate,
        operatorEmail: batch.operatorEmail,
        farmName: batch.farmName,
        buyerName,
        buyerEmail,
        buyerPhone,
        deliveryAddress,
        deliveryDistrict,
        quantityKg,
        pricePerKg: batch.pricePerKg,
        deliveryCharge: batch.deliveryCharge,
        totalAmount,
        status: 'pending',
        paymentStatus: 'unpaid',
        tranId: generateTranId(),
        review: null,
        createdAt: new Date(),
      });

      return order.toObject() as unknown as IOrder;
    } catch (error) {
      if (!isTranIdDuplicateError(error)) {
        throw error;
      }
      // Duplicate tranId — loop and regenerate with a fresh CSPRNG segment.
    }
  }

  throw new AppHttpError(
    500,
    `Could not generate a unique transaction ID after ${TRAN_ID_MAX_ATTEMPTS} attempts.`
  );
}

export interface ListMyOrdersFilters {
  status?: string;
  page?: number | string;
  limit?: number | string;
}

export interface ListMyOrdersResult {
  orders: IOrder[];
  total: number;
  page: number;
  totalPages: number;
}

/**
 * List the authenticated buyer's own orders (Req — 00 L281).
 *
 * - Always filtered by the buyer email from the token — never from the URL
 *   or body (D2 §8.4 rule 19).
 * - Optional documented status filter (All / Confirmed / Dispatched /
 *   Delivered / Cancelled / Failed, plus `pending` which exists in the
 *   documented status vocabulary).
 * - Newest first; pagination mirrors the documented batch pattern.
 * - Response shape: { orders, total, page, totalPages } (API-08 envelope
 *   is Open — mirrored from GET /api/batches).
 */
export async function listMyOrders(
  buyerEmail: string,
  filters: ListMyOrdersFilters
): Promise<ListMyOrdersResult> {
  const { page, limit } = validatePageLimit(filters.page, filters.limit);

  const query: Record<string, unknown> = {
    buyerEmail: buyerEmail.trim().toLowerCase(),
  };

  const status = filters.status;
  if (status !== undefined && status !== null && status !== '') {
    query.status = validateOrderStatusFilter(status);
  }

  const skip = (page - 1) * limit;

  const [orders, total] = await Promise.all([
    OrderModel.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    OrderModel.countDocuments(query),
  ]);

  const totalPages = Math.ceil(total / limit);

  return {
    orders: orders as unknown as IOrder[],
    total,
    page,
    totalPages,
  };
}
