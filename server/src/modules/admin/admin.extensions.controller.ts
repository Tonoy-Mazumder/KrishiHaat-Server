import type { NextFunction, Request, Response } from 'express';
import { AppHttpError } from '../user/user.service.js';
import { listAdminBatches, getAdminStats } from './admin.extensions.service.js';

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

export async function listAdminBatchesController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status,
      category: req.query.category,
      district: req.query.district,
    };

    const result = await listAdminBatches(filters);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

export async function getAdminStatsController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const stats = await getAdminStats();
    res.status(200).json({ success: true, data: stats });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}
