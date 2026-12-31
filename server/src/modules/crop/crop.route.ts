import { Router } from 'express';
import { verifyToken } from '../../middlewares/auth.middleware.js';
import {
  createBatchController,
  getBatchByIdController,
  listBatchesController,
  updateBatchController,
} from './batch.controller.js';
import { getBatchOrdersController, deleteBatchController, updateBatchStatusController } from './batch.extensions.controller.js';
import { cropController } from './crop.controller.js';

export const batchRouter: Router = Router();

/**
 * GET /api/batches â€” Public
 * Returns public batches with search, category/district filter, sort, pagination.
 */
batchRouter.get('/', listBatchesController);

/**
 * GET /api/batches/:id â€” Public
 * Returns a single batch by ID.
 */
batchRouter.get('/:id', getBatchByIdController);

/**
 * POST /api/batches â€” Verified operator only
 * Creates a batch.
 */
batchRouter.post('/', verifyToken, verifyOperator, createBatchController);

/**
 * PATCH /api/batches/:id â€” Verified operator (owner) only
 * Updates an operator's own open batch.
 */
batchRouter.patch('/:id', verifyToken, verifyOperator, updateBatchController);

/**
 * GET /api/batches/:id/orders â€” Verified operator (owner) only
 * Returns orders associated with a batch.
 */
batchRouter.get(
  '/:id/orders',
  verifyToken,
  verifyOperator,
  getBatchOrdersController
);

/**
 * DELETE /api/batches/:id â€” Verified operator (owner) only
 * Deletes a batch (rejected if confirmed/active orders exist).
 */
batchRouter.delete(
  '/:id',
  verifyToken,
  verifyOperator,
  deleteBatchController
);

/**
 * PATCH /api/batches/:id/status â€” Verified operator (owner) only
 * Updates batch status with associated order transitions.
 */
batchRouter.patch(
  '/:id/status',
  verifyToken,
  verifyOperator,
  updateBatchStatusController
);

/**
 * GET /api/crops — Returns crops based on user role.
 * Admin sees all crops (active + inactive); non-admin users see only active crops.
 * Public (unauthenticated) requests see only active crops.
 */
cropRouter.get('/', verifyToken, cropController.listCropsController);

/**
 * GET /api/crops/:id — Public
 * Returns a single crop by ID.
 */
cropRouter.get('/:id', getCropByIdController);

/**
 * POST /api/crops — Admin only
 * Creates a crop.
 */
cropRouter.post('/', verifyToken, verifyAdmin, createCropController);

/**
 * PATCH /api/crops/:id — Admin only
 * Updates a crop.
 */
cropRouter.patch('/:id', verifyToken, verifyAdmin, updateCropController);

/**
 * DELETE /api/crops/:id — Admin only
 * Deletes a crop (rejected if referenced by any batch).
 */
cropRouter.delete('/:id', verifyToken, verifyAdmin, deleteCropController);