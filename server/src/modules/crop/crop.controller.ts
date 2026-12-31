import type { NextFunction, Request, Response } from 'express';
import { AppHttpError } from '../user/user.service.js';
import { UserModel } from '../user/user.model.js';
import {
  createCrop,
  deleteCrop,
  getCropById,
  listCrops,
  updateCrop,
} from './crop.service.js';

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
 * GET /api/crops
 * Returns crops based on user role.
 * Admin sees all crops (active + inactive); non-admin users see only active crops.
 * Public (unauthenticated) requests see only active crops.
 */
export async function listCropsController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    let includeInactive = false;

    // Check if user is authenticated and is admin
    if (req.user && req.user.email) {
      const user = await UserModel.findOne({ email: req.user.email }).lean();
      if (user && user.role === 'admin') {
        includeInactive = true;
      }
    }

    const crops = await listCrops(includeInactive);
    res.status(200).json({
      success: true,
      data: { crops },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * GET /api/crops/:id
 * Returns a single crop by ID (Public).
 */
export async function getCropByIdController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawId = typeof req.params['id'] === 'string' ? req.params['id'] : '';
    const crop = await getCropById(rawId);
    res.status(200).json({
      success: true,
      data: { crop },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * POST /api/crops
 * Creates a crop (Admin only).
 */
export async function createCropController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const crop = await createCrop(req.body);
    res.status(201).json({
      success: true,
      data: { crop },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * PATCH /api/crops/:id
 * Updates a crop (Admin only).
 */
export async function updateCropController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawId = typeof req.params['id'] === 'string' ? req.params['id'] : '';
    const crop = await updateCrop(rawId, req.body);
    res.status(200).json({
      success: true,
      data: { crop },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * DELETE /api/crops/:id
 * Deletes a crop (Admin only).
 */
export async function deleteCropController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawId = typeof req.params['id'] === 'string' ? req.params['id'] : '';
    await deleteCrop(rawId);
    res.status(200).json({
      success: true,
      data: { crop: null },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}