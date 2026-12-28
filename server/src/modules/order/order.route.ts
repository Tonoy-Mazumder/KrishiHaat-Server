import { Router } from 'express';
import { verifyToken, verifyUser } from '../../middlewares/auth.middleware.js';
import {
  createOrderController,
  listMyOrdersController,
} from './order.controller.js';

export const orderRouter: Router = Router();

/**
 * POST /api/orders — Buyer only (verifyToken, verifyUser)
 * Validates the batch and order rules, calculates `totalAmount` on the
 * server, and saves a pending / unpaid order with a unique D6 `tranId`.
 * Never modifies batch `availableKg` — stock drops only after a validated
 * payment in the future Payment Module.
 */
orderRouter.post('/', verifyToken, verifyUser, createOrderController);

/**
 * GET /api/orders/my — Buyer only (verifyToken, verifyUser)
 * Returns the authenticated buyer's own orders, filtered by the token
 * email only, with optional status filter and pagination.
 */
orderRouter.get('/my', verifyToken, verifyUser, listMyOrdersController);
