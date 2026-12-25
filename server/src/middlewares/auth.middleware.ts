import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UserModel, type UserRole } from '../modules/user/user.model.js';
import { verifyAppJwt } from '../utils/jwt.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isVerified: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: {
        email: string;
      };
      currentUser?: AuthenticatedUser;
    }
  }
}

function sendError(res: Response, status: number, message: string): void {
  res.status(status).json({
    success: false,
    message,
  });
}

/**
 * Verifies the `Authorization: Bearer <token>` JWT and attaches `{ email }` to `req.user`.
 * Returns 401 if the token is missing, malformed, invalid, or expired.
 */
export function verifyToken(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    sendError(res, 401, 'Unauthorized: missing or invalid Authorization header.');
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();

  try {
    const payload = verifyAppJwt(token);
    req.user = { email: payload.email };
    next();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unauthorized: invalid token.';
    sendError(res, 401, message);
  }
}

/**
 * Creates a role-checking middleware that performs a fresh read-only lookup
 * by `req.user.email` on every protected request (D13, API-09).
 */
function requireRole(allowedRole: UserRole): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const email = req.user?.email;

    if (!email) {
      sendError(res, 401, 'Unauthorized: authentication required.');
      return;
    }

    try {
      const user = await UserModel.findOne({ email }).lean();

      if (!user) {
        sendError(res, 401, 'Unauthorized: user account not found.');
        return;
      }

      if (user.role !== allowedRole) {
        sendError(res, 403, 'Forbidden: insufficient permissions.');
        return;
      }

      req.currentUser = {
        id: String(user._id),
        email: user.email,
        name: user.name,
        role: user.role,
        isVerified: Boolean(user.isVerified),
      };

      next();
    } catch (error) {
      next(error);
    }
  };
}

export const verifyUser: RequestHandler = requireRole('user');
export const verifyOperator: RequestHandler = requireRole('operator');
export const verifyAdmin: RequestHandler = requireRole('admin');
