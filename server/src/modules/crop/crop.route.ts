import { Router } from 'express';
import { verifyToken, verifyAdmin } from '../../middlewares/auth.middleware.js';
import {
  createCropController,
  deleteCropController,
  getCropByIdController,
  listCropsController,
  updateCropController,
} from './crop.controller.js';

export const cropRouter: Router = Router();

/**
 * GET /api/crops — Public
 * Returns the active crop master list.
 */
cropRouter.get('/', listCropsController);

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
