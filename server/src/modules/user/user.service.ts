import type { IncomingHttpHeaders } from 'node:http';
import { APIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import { getAuth } from '../../config/auth.js';
import { isValidBangladeshDistrict } from '../../constants/bangladesh-districts.js';
import { signAppJwt } from '../../utils/jwt.js';
import { normalizeBangladeshPhone } from '../../utils/phone.js';
import { UserModel, type IUser, type UserRole } from './user.model.js';

export interface SafeUserProfile {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  role: UserRole;
  phone?: string | null;
  district?: string | null;
  address?: string | null;
  farmName?: string | null;
  isVerified: boolean;
}

export class AppHttpError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

interface UpdateUserPayload {
  name?: string;
  image?: string | null;
  phone?: string;
  district?: string;
  address?: string;
  farmName?: string;
}

function toSafeUserProfile(user: IUser): SafeUserProfile {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    image: user.image ?? null,
    role: user.role,
    phone: user.phone ?? null,
    district: user.district ?? null,
    address: user.address ?? null,
    farmName: user.farmName ?? null,
    isVerified: Boolean(user.isVerified),
  };
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Issues an application Bearer JWT after verifying the caller's Better Auth session.
 */
export async function issueAppJwtForSession(
  reqHeaders: IncomingHttpHeaders
): Promise<{ token: string; user: SafeUserProfile }> {
  const auth = getAuth();
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(reqHeaders),
  });

  const sessionEmail = session?.user?.email;
  if (!session || typeof sessionEmail !== 'string' || sessionEmail.trim() === '') {
    throw new AppHttpError(401, 'Unauthorized: valid Better Auth session is required.');
  }

  const normalizedEmail = sessionEmail.trim().toLowerCase();
  const user = await UserModel.findOne({ email: normalizedEmail }).lean();

  if (!user) {
    throw new AppHttpError(401, 'Unauthorized: user account not found.');
  }

  const token = signAppJwt(user.email);
  return {
    token,
    user: toSafeUserProfile(user),
  };
}

/**
 * Fetches the latest safe user profile from MongoDB by normalized email.
 */
export async function getUserProfileByEmail(email: string): Promise<SafeUserProfile> {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await UserModel.findOne({ email: normalizedEmail }).lean();

  if (!user) {
    throw new AppHttpError(401, 'Unauthorized: user account not found.');
  }

  return toSafeUserProfile(user);
}

const ALLOWED_PROFILE_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'image',
  'phone',
  'district',
  'address',
  'farmName',
]);

export function parseAndValidateProfileInput(
  rawBody: unknown,
  currentUserRole: UserRole
): UpdateUserPayload {
  if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const body = rawBody as Record<string, unknown>;

  for (const key of Object.keys(body)) {
    if (!ALLOWED_PROFILE_FIELDS.has(key)) {
      throw new AppHttpError(400, `Field "${key}" cannot be updated.`);
    }
  }

  const payload: UpdateUserPayload = {};

  if (body['name'] !== undefined) {
    if (typeof body['name'] !== 'string' || body['name'].trim() === '') {
      throw new AppHttpError(400, 'Name must be a non-empty string.');
    }
    payload.name = body['name'].trim();
  }

  if (body['image'] !== undefined) {
    if (body['image'] === null) {
      payload.image = null;
    } else if (typeof body['image'] === 'string' && body['image'].trim() !== '') {
      const trimmedImage = body['image'].trim();
      if (!isValidHttpUrl(trimmedImage)) {
        throw new AppHttpError(400, 'Image must be a valid http:// or https:// URL.');
      }
      payload.image = trimmedImage;
    } else {
      throw new AppHttpError(400, 'Image must be a valid URL or null.');
    }
  }

  if (body['phone'] !== undefined) {
    if (typeof body['phone'] !== 'string') {
      throw new AppHttpError(400, 'Phone must be a string.');
    }
    try {
      payload.phone = normalizeBangladeshPhone(body['phone']);
    } catch (error) {
      throw new AppHttpError(
        400,
        error instanceof Error ? error.message : 'Invalid Bangladesh mobile number.'
      );
    }
  }

  if (body['district'] !== undefined) {
    if (typeof body['district'] !== 'string' || body['district'].trim() === '') {
      throw new AppHttpError(400, 'District must be a non-empty string.');
    }
    const trimmedDistrict = body['district'].trim();
    if (!isValidBangladeshDistrict(trimmedDistrict)) {
      throw new AppHttpError(400, 'Invalid Bangladesh district selected.');
    }
    payload.district = trimmedDistrict;
  }

  if (body['address'] !== undefined) {
    if (typeof body['address'] !== 'string' || body['address'].trim() === '') {
      throw new AppHttpError(400, 'Address must be a non-empty string.');
    }
    payload.address = body['address'].trim();
  }

  if (body['farmName'] !== undefined) {
    if (currentUserRole !== 'operator') {
      throw new AppHttpError(400, 'Only operators can update farmName.');
    }
    if (typeof body['farmName'] !== 'string' || body['farmName'].trim() === '') {
      throw new AppHttpError(400, 'Farm name must be a non-empty string.');
    }
    payload.farmName = body['farmName'].trim();
  }

  if (Object.keys(payload).length === 0) {
    throw new AppHttpError(400, 'No valid profile fields provided to update.');
  }

  return payload;
}

/**
 * Updates the authenticated user's profile via Better Auth (`auth.api.updateUser`).
 * Enforces dual-credential verification: the Bearer JWT email and Better Auth session
 * email must both be valid and match before any update runs.
 */
export async function updateUserProfile(
  jwtEmail: string,
  reqHeaders: IncomingHttpHeaders,
  rawBody: unknown
): Promise<SafeUserProfile> {
  const auth = getAuth();
  const betterAuthHeaders = fromNodeHeaders(reqHeaders);

  const session = await auth.api.getSession({
    headers: betterAuthHeaders,
  });

  const sessionEmail = session?.user?.email;
  if (!session || typeof sessionEmail !== 'string' || sessionEmail.trim() === '') {
    throw new AppHttpError(401, 'Unauthorized: valid Better Auth session is required.');
  }

  const normalizedJwtEmail = jwtEmail.trim().toLowerCase();
  const normalizedSessionEmail = sessionEmail.trim().toLowerCase();

  if (normalizedJwtEmail !== normalizedSessionEmail) {
    throw new AppHttpError(
      401,
      'Unauthorized: application token and session belong to different users.'
    );
  }

  const currentUser = await UserModel.findOne({ email: normalizedJwtEmail }).lean();
  if (!currentUser) {
    throw new AppHttpError(401, 'Unauthorized: user account not found.');
  }

  const updatePayload = parseAndValidateProfileInput(rawBody, currentUser.role);

  try {
    await auth.api.updateUser({
      headers: betterAuthHeaders,
      body: updatePayload,
    });
  } catch (error) {
    if (error instanceof APIError) {
      const status = typeof error.statusCode === 'number' ? error.statusCode : 400;
      throw new AppHttpError(status, error.message);
    }
    throw error;
  }

  return getUserProfileByEmail(normalizedJwtEmail);
}
