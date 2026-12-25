import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

/**
 * Application JWT payload (D13, API-09):
 * Contains only the authenticated user's email.
 */
export interface AppJwtPayload {
  email: string;
}

const APP_JWT_EXPIRES_IN = '15m';
const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value: string): boolean {
  return BASIC_EMAIL_REGEX.test(value);
}

/**
 * Signs an application JWT containing only the user's email with a 15-minute expiry.
 */
export function signAppJwt(email: string): string {
  const normalizedEmail = email.trim().toLowerCase();

  if (!isValidEmail(normalizedEmail)) {
    throw new Error('Cannot sign JWT: a valid email address is required.');
  }

  return jwt.sign({ email: normalizedEmail }, env.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: APP_JWT_EXPIRES_IN,
  });
}

/**
 * Verifies an application JWT signature and expiration, returning the email payload.
 * Throws a safe Error without exposing secret values if the token is invalid or expired.
 */
export function verifyAppJwt(token: string): AppJwtPayload {
  const trimmedToken = token.trim();

  if (trimmedToken === '') {
    throw new Error('Authentication token is missing.');
  }

  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(trimmedToken, env.jwtSecret, {
      algorithms: ['HS256'],
    });
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new Error('Authentication token has expired.');
    }
    throw new Error('Invalid or malformed authentication token.');
  }

  if (typeof decoded !== 'object' || decoded === null) {
    throw new Error('Invalid authentication token payload.');
  }

  const rawEmail: unknown = decoded['email'];
  if (typeof rawEmail !== 'string') {
    throw new Error('Authentication token payload is missing a valid email.');
  }

  const normalizedEmail = rawEmail.trim().toLowerCase();
  if (!isValidEmail(normalizedEmail)) {
    throw new Error('Authentication token payload contains an invalid email.');
  }

  return { email: normalizedEmail };
}
