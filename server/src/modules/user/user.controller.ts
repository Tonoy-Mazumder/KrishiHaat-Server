import type { NextFunction, Request, Response } from 'express';
import {
  AppHttpError,
  getUserProfileByEmail,
  issueAppJwtForSession,
  updateUserProfile,
} from './user.service.js';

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
 * POST /api/users/jwt
 * Issues a 15-minute email-only application JWT for a valid Better Auth session.
 */
export async function issueJwtController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const result = await issueAppJwtForSession(req.headers);
    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * GET /api/users/me
 * Returns the authenticated user's safe profile from MongoDB.
 */
export async function getMeController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const email = req.user?.email;
    if (!email) {
      res.status(401).json({
        success: false,
        message: 'Unauthorized: authentication required.',
      });
      return;
    }

    const user = await getUserProfileByEmail(email);
    res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * PATCH /api/users/profile
 * Updates editable profile fields via Better Auth after dual-credential verification.
 */
export async function updateProfileController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const email = req.user?.email;
    if (!email) {
      res.status(401).json({
        success: false,
        message: 'Unauthorized: authentication required.',
      });
      return;
    }

    const user = await updateUserProfile(email, req.headers, req.body);
    res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}
