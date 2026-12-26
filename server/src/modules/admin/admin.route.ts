import { Router } from 'express';
import { verifyAdmin, verifyToken } from '../../middlewares/auth.middleware.js';
import { verifyOperatorController } from './admin.controller.js';

export const adminRouter: Router = Router();

adminRouter.patch(
  '/users/:id/verify',
  verifyToken,
  verifyAdmin,
  verifyOperatorController
);
