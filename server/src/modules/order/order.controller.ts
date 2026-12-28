import type { NextFunction, Request, Response } from 'express';
import { AppHttpError } from '../user/user.service.js';
import {
  createOrder,
  listMyOrders,
  type ListMyOrdersFilters,
} from './order.service.js';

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
 * POST /api/orders
 * Creates a pending / unpaid order (buyer only). Buyer identity comes from
 * the token-verified account set by `verifyUser`, never from the body.
 */
export async function createOrderController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const currentUser = req.currentUser;
    if (!currentUser) {
      res.status(401).json({
        success: false,
        message: 'Unauthorized: authentication required.',
      });
      return;
    }

    const order = await createOrder(req.body, {
      email: currentUser.email,
      name: currentUser.name,
    });
    res.status(201).json({
      success: true,
      data: { order },
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * GET /api/orders/my
 * Returns the authenticated buyer's own orders with optional status filter
 * and pagination.
 */
export async function listMyOrdersController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const currentUser = req.currentUser;
    if (!currentUser) {
      res.status(401).json({
        success: false,
        message: 'Unauthorized: authentication required.',
      });
      return;
    }

    const filters = {
      status: req.query.status as string,
      page: req.query.page as string | number,
      limit: req.query.limit as string | number,
    } as ListMyOrdersFilters;
    const result = await listMyOrders(currentUser.email, filters);
    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}
