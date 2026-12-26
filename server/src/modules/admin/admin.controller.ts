import type { NextFunction, Request, Response } from 'express';
import {
  AppHttpError,
  listUsers,
  verifyOperatorVerification,
} from './admin.service.js';

function handleControllerError(
  error: unknown,
  res: Response,
  next: NextFunction
): void {
  if (error instanceof AppHttpError) {
    res.status(error.statusCode).json({
      success: false,
      message: error.message,
    });
    return;
  }
  next(error);
}

/**
 * GET /api/admin/users
 * Lists all users or users filtered by role with safe fields only.
 */
export async function listUsersController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const result = await listUsers(req.query['role']);

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * PATCH /api/admin/users/:id/verify
 * Verifies or unverifies an operator through Better Auth after dual-credential checks.
 */
export async function verifyOperatorController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawId = typeof req.params['id'] === 'string' ? req.params['id'] : '';
    const email = req.user?.email;

    if (!email) {
      res.status(401).json({
        success: false,
        message: 'Unauthorized: authentication required.',
      });
      return;
    }

    const user = await verifyOperatorVerification(
      rawId,
      email,
      req.headers,
      req.body
    );

    res.status(200).json({
      success: true,
      data: user,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}
