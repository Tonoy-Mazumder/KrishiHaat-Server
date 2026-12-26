import type { NextFunction, Request, Response } from 'express';
import { AppHttpError } from '../user/user.service.js';
import {
  createBatch,
  getBatchById,
  listBatches,
  updateBatch,
  type ListBatchesFilters,
} from './batch.service.js';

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
 * GET /api/batches
 * Returns public batches with server-side search, category/district filter,
 * sorting, and pagination.
 */
export async function listBatchesController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const filters = {
      search: req.query.search as string,
      category: req.query.category as string,
      district: req.query.district as string,
      sort: req.query.sort as string,
      page: req.query.page as string | number,
      limit: req.query.limit as string | number,
    } as ListBatchesFilters;
    const result = await listBatches(filters);
    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * GET /api/batches/:id
 * Returns a single batch by ID (Public).
 */
export async function getBatchByIdController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawId =
      typeof req.params['id'] === 'string' ? req.params['id'] : '';
    const batch = await getBatchById(rawId);
    res.status(200).json({
      success: true,
      data: { batch },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * POST /api/batches
 * Creates a batch (verified operator only).
 */
export async function createBatchController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const operatorEmail = req.user?.email ?? '';
    const batch = await createBatch(req.body, operatorEmail);
    res.status(201).json({
      success: true,
      data: { batch },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * PATCH /api/batches/:id
 * Updates an operator's own open batch.
 */
export async function updateBatchController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawId =
      typeof req.params['id'] === 'string' ? req.params['id'] : '';
    const operatorEmail = req.user?.email ?? '';
    const batch = await updateBatch(rawId, req.body, operatorEmail);
    res.status(200).json({
      success: true,
      data: { batch },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}
