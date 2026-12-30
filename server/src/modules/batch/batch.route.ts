import { Router } from 'express';
import { verifyToken, verifyOperator } from '../../middlewares/auth.middleware.js';
import {
  createBatchController,
  getBatchByIdController,
  listBatchesController,
  updateBatchController,
} from './batch.controller.js';
import {
  getBatchOrdersController,
  deleteBatchController,
  updateBatchStatusController,
} from './batch.extensions.controller.js';

export const batchRouter: Router = Router();

/**
 * GET /api/batches — Public
 * Returns public batches with search, category/district filter, sort, pagination.
 */
batchRouter.get('/', listBatchesController);

/**
 * GET /api/batches/:id — Public
 * Returns a single batch by ID.
 */
batchRouter.get('/:id', getBatchByIdController);

/**
 * POST /api/batches — Verified operator only
 * Creates a batch.
 */
batchRouter.post('/', verifyToken, verifyOperator, createBatchController);

/**
 * PATCH /api/batches/:id — Verified operator (owner) only
 * Updates an operator's own open batch.
 */
batchRouter.patch('/:id', verifyToken, verifyOperator, updateBatchController);

/**
 * GET /api/batches/:id/orders — Verified operator (owner) only
 * Returns orders associated with a batch.
 */
batchRouter.get(
  '/:id/orders',
  verifyToken,
  verifyOperator,
  getBatchOrdersController
);

/**
 * DELETE /api/batches/:id — Verified operator (owner) only
 * Deletes a batch (rejected if confirmed/active orders exist).
 */
batchRouter.delete(
  '/:id',
  verifyToken,
  verifyOperator,
  deleteBatchController
);

/**
 * PATCH /api/batches/:id/status — Verified operator (owner) only
 * Updates batch status with associated order transitions.
 */
batchRouter.patch(
  '/:id/status',
  verifyToken,
  verifyOperator,
  updateBatchStatusController
);
