import { mongodbAdapter } from '@better-auth/mongo-adapter';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { admin } from 'better-auth/plugins';
import { createAccessControl } from 'better-auth/plugins/access';
import { adminAc, defaultStatements } from 'better-auth/plugins/admin/access';
import mongoose from 'mongoose';
import { isValidBangladeshDistrict } from '../constants/bangladesh-districts.js';
import { validatePassword } from '../utils/password.js';
import { normalizeBangladeshPhone } from '../utils/phone.js';
import { env } from './env.js';

const ac = createAccessControl(defaultStatements);

const roles = {
  user: ac.newRole({}),
  operator: ac.newRole({}),
  admin: adminAc,
};

// Better Auth's Admin Plugin marks `role` as input:false, so the public
// Account Type field cannot be sent in /sign-up/email. Hold it per request
// until the user.create.before hook coerces and saves it on the server.
const requestedRegistrationRoles = new WeakMap<object, unknown>();

function resolveRegistrationRole(rawRole: unknown): 'user' | 'operator' {
  // Public registration only allows 'user' or 'operator'; anything else (including 'admin') becomes 'user'.
  if (rawRole === 'operator') {
    return 'operator';
  }
  return 'user';
}

function buildAuthInstance() {
  const db = mongoose.connection.db;

  if (!db) {
    throw new Error(
      'MongoDB connection must be established before initializing Better Auth.'
    );
  }

  return betterAuth({
    secret: env.betterAuthSecret,
    baseURL: env.betterAuthUrl,
    trustedOrigins: env.trustedOrigins,
    advanced: {
      defaultCookieAttributes: {
        sameSite: 'none',
        secure: true,
      },
    },
    // Omit `client` so Better Auth does not assume standalone MongoDB supports transactions.
    database: mongodbAdapter(db),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
    },
    socialProviders: {
      google: {
        clientId: env.googleClientId,
        clientSecret: env.googleClientSecret,
      },
    },
    user: {
      additionalFields: {
        phone: {
          type: 'string',
          required: false,
        },
        district: {
          type: 'string',
          required: false,
        },
        address: {
          type: 'string',
          required: false,
        },
        farmName: {
          type: 'string',
          required: false,
        },
        isVerified: {
          type: 'boolean',
          required: false,
          defaultValue: false,
          // Prevent clients from setting isVerified directly
          input: false,
        },
      },
    },
    plugins: [
      admin({
        ac,
        roles,
        defaultRole: 'user',
        adminRoles: ['admin'],
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-up/email') {
          return;
        }

        const body = ctx.body as Record<string, unknown> | undefined;

        if (body && 'role' in body) {
          requestedRegistrationRoles.set(ctx.context, body['role']);
          delete body['role'];
        }

        const password = body?.['password'];

        if (typeof password !== 'string') {
          return;
        }

        const passwordCheck = validatePassword(password);
        if (!passwordCheck.valid) {
          throw new APIError('BAD_REQUEST', {
            message: passwordCheck.message,
          });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            // The before hook removed `role` from ctx.body to satisfy the Admin
            // Plugin's input:false rule, so read the held value from the WeakMap.
            const requestedRole =
              ctx?.path === '/sign-up/email' && ctx.context
                ? requestedRegistrationRoles.get(ctx.context)
                : undefined;

            const safeRole = resolveRegistrationRole(requestedRole);
            const userRecord = user as Record<string, unknown>;

            const rawDistrict = userRecord['district'];
            let validatedDistrict: string | undefined;
            if (typeof rawDistrict === 'string' && rawDistrict.trim() !== '') {
              const trimmedDistrict = rawDistrict.trim();
              if (!isValidBangladeshDistrict(trimmedDistrict)) {
                throw new APIError('BAD_REQUEST', {
                  message: 'Invalid Bangladesh district selected.',
                });
              }
              validatedDistrict = trimmedDistrict;
            }

            const rawPhone = userRecord['phone'];
            let normalizedPhone: string | undefined;
            if (typeof rawPhone === 'string' && rawPhone.trim() !== '') {
              try {
                normalizedPhone = normalizeBangladeshPhone(rawPhone);
              } catch (error) {
                throw new APIError('BAD_REQUEST', {
                  message:
                    error instanceof Error
                      ? error.message
                      : 'Invalid Bangladesh mobile number.',
                });
              }
            }

            // Operators must provide a Farm / Group Name at registration (00 L242).
            let validatedFarmName: string | undefined;
            if (safeRole === 'operator' && ctx?.path === '/sign-up/email') {
              const rawFarmName = userRecord['farmName'];
              if (typeof rawFarmName !== 'string' || rawFarmName.trim() === '') {
                throw new APIError('BAD_REQUEST', {
                  message: 'Farm / Group Name is required for operator registration.',
                });
              }
              validatedFarmName = rawFarmName.trim();
            }

            return {
              data: {
                ...user,
                role: safeRole,
                isVerified: false,
                ...(validatedDistrict !== undefined
                  ? { district: validatedDistrict }
                  : {}),
                ...(normalizedPhone !== undefined ? { phone: normalizedPhone } : {}),
                ...(validatedFarmName !== undefined
                  ? { farmName: validatedFarmName }
                  : {}),
              },
            };
          },
        },
      },
    },
  });
}

export type AppAuth = ReturnType<typeof buildAuthInstance>;

let authInstance: AppAuth | null = null;

/**
 * Initializes the Better Auth singleton after MongoDB connects.
 */
export function createAuth(): AppAuth {
  if (!authInstance) {
    authInstance = buildAuthInstance();
  }
  return authInstance;
}

/**
 * Returns the initialized Better Auth instance.
 */
export function getAuth(): AppAuth {
  if (!authInstance) {
    throw new Error('Better Auth has not been initialized yet.');
  }
  return authInstance;
}
