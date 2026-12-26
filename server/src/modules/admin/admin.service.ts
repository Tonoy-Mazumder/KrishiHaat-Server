import type { IncomingHttpHeaders } from 'node:http';
import { APIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import mongoose from 'mongoose';
import { getAuth } from '../../config/auth.js';
import { UserModel, type IUser } from '../user/user.model.js';
import { AppHttpError, type SafeUserProfile } from '../user/user.service.js';

export { AppHttpError };

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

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

function parseObjectId(rawId: string): mongoose.Types.ObjectId {
  if (!OBJECT_ID_PATTERN.test(rawId)) {
    throw new AppHttpError(400, 'Invalid user ID.');
  }

  return new mongoose.Types.ObjectId(rawId);
}

function parseIsVerifiedBody(rawBody: unknown): boolean {
  if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
    throw new AppHttpError(400, 'Request body must be a JSON object.');
  }

  const body = rawBody as Record<string, unknown>;
  const keys = Object.keys(body);

  if (keys.length === 0) {
    throw new AppHttpError(400, 'Request body must include "isVerified".');
  }

  for (const key of keys) {
    if (key !== 'isVerified') {
      throw new AppHttpError(400, `Unexpected field "${key}" in request body.`);
    }
  }

  const isVerified = body['isVerified'];
  if (typeof isVerified !== 'boolean') {
    throw new AppHttpError(400, 'isVerified must be a boolean.');
  }

  return isVerified;
}

/**
 * Confirms that the application Bearer JWT and the Better Auth session
 * belong to the same user before any admin write runs (D13, API-09).
 */
async function verifyDualCredentials(
  jwtEmail: string,
  reqHeaders: IncomingHttpHeaders
): Promise<void> {
  const session = await getAuth().api.getSession({
    headers: fromNodeHeaders(reqHeaders),
  });

  const sessionEmail = session?.user?.email;
  if (!session || typeof sessionEmail !== 'string' || sessionEmail.trim() === '') {
    throw new AppHttpError(401, 'Unauthorized: valid Better Auth session is required.');
  }

  if (jwtEmail.trim().toLowerCase() !== sessionEmail.trim().toLowerCase()) {
    throw new AppHttpError(
      401,
      'Unauthorized: application token and session belong to different users.'
    );
  }
}

/**
 * Verifies or unverifies an operator account through Better Auth's Admin Plugin.
 * All writes go through auth.api.adminUpdateUser; the Mongoose UserModel is read-only.
 */
export async function verifyOperatorVerification(
  rawId: string,
  jwtEmail: string,
  reqHeaders: IncomingHttpHeaders,
  rawBody: unknown
): Promise<SafeUserProfile> {
  const objectId = parseObjectId(rawId);
  const isVerified = parseIsVerifiedBody(rawBody);

  await verifyDualCredentials(jwtEmail, reqHeaders);

  const target = await UserModel.findById(objectId).lean();
  if (!target) {
    throw new AppHttpError(404, 'User not found.');
  }

  if (target.role !== 'operator') {
    throw new AppHttpError(400, 'Only operator accounts can be verified or unverified.');
  }

  try {
    await getAuth().api.adminUpdateUser({
      headers: fromNodeHeaders(reqHeaders),
      body: {
        userId: objectId.toHexString(),
        data: { isVerified },
      },
    });
  } catch (error) {
    if (error instanceof APIError) {
      // Better Auth's USER_NOT_FOUND error has statusCode 404.
      const status = typeof error.statusCode === 'number' ? error.statusCode : 400;
      const message =
        typeof error.message === 'string' && error.message.trim() !== ''
          ? error.message
          : 'Unable to update operator verification.';
      throw new AppHttpError(status, message);
    }
    throw error;
  }

  const updatedTarget = await UserModel.findById(objectId).lean();
  if (!updatedTarget) {
    throw new AppHttpError(404, 'User not found.');
  }

  return toSafeUserProfile(updatedTarget);
}
