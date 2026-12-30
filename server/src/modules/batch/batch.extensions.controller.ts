import type { NextFunction, Request, Response } from 'express';
import { AppHttpError } from '../user/user.service.js';
import {
  getBatchOrders,
  deleteBatch,
  updateBatchStatus,
  getOperatorStats,
} from './batch.extensions.service.js';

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

export async function getBatchOrdersController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const currentUser = req.currentUser;
    if (!currentUser) {
      res.status(401).json({ success: false, message: 'Unauthorized' });
      return;
    }
    const orders = await getBatchOrders(String(req.params.id), currentUser.email);
    res.status(200).json({ success: true, data: { orders } });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

export async function deleteBatchController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const currentUser = req.currentUser;
    if (!currentUser) {
      res.status(401).json({ success: false, message: 'Unauthorized' });
      return;
    }
    await deleteBatch(String(req.params.id), currentUser.email);
    res.status(200).json({ success: true, message: 'Batch deleted successfully.' });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

export async function updateBatchStatusController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const currentUser = req.currentUser;
    if (!currentUser) {
      res.status(401).json({ success: false, message: 'Unauthorized' });
      return;
    }
    const batch = await updateBatchStatus(
      String(req.params.id),
      req.body?.status,
      currentUser.email
    );
    res.status(200).json({ success: true, data: { batch } });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

export async function getOperatorStatsController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const currentUser = req.currentUser;
    if (!currentUser) {
      res.status(401).json({ success: false, message: 'Unauthorized' });
      return;
    }
    const stats = await getOperatorStats(currentUser.email);
    res.status(200).json({ success: true, data: stats });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}
