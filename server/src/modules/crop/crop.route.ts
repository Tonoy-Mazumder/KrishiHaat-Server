import { Router } from 'express';
import {
  optionalAuth,
  verifyToken,
  verifyAdmin,
} from '../../middlewares/auth.middleware.js';

import {
  createCropController,
  deleteCropController,
  getCropByIdController,
  listCropsController,
  updateCropController,
} from './crop.controller.js';

export const cropRouter: Router = Router();

// Public crop routes
// Admin gets all crops; public users get active crops only.
cropRouter.get('/', optionalAuth, listCropsController);
cropRouter.get('/:id', getCropByIdController);

// Admin-only crop management routes
cropRouter.post('/', verifyToken, verifyAdmin, createCropController);
cropRouter.patch('/:id', verifyToken, verifyAdmin, updateCropController);
cropRouter.delete('/:id', verifyToken, verifyAdmin, deleteCropController);