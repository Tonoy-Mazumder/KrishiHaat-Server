import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from 'express';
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
 * Optional authentication.
 * Public requests are allowed without a token.
 * Supplied tokens must be valid.
 */
export function optionalAuth(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    next();
    return;
  }

  if (!authHeader.startsWith('Bearer ')) {
    sendError(res, 401, 'Unauthorized: invalid Authorization header.');
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();

  if (!token) {
    sendError(res, 401, 'Unauthorized: missing token.');
    return;
  }

  try {
    const payload = verifyAppJwt(token);
    req.user = { email: payload.email };
    next();
  } catch {
    sendError(res, 401, 'Unauthorized: invalid or expired token.');
  }
}

/**
 * Required authentication.
 */
export function verifyToken(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    sendError(res, 401, 'Unauthorized: missing or invalid Authorization header.');
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();

  if (!token) {
    sendError(res, 401, 'Unauthorized: missing token.');
    return;
  }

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
 * Checks the user's role from the database.
 */
function requireRole(allowedRole: UserRole): RequestHandler {
  return async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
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