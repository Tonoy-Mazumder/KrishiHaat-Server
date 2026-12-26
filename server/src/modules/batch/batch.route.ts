import { Router } from 'express';
import { verifyToken, verifyOperator } from '../../middlewares/auth.middleware.js';
import {
  createBatchController,
  getBatchByIdController,
  listBatchesController,
  updateBatchController,
} from './batch.controller.js';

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
