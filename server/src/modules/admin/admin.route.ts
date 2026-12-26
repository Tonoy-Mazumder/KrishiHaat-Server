import { Router } from 'express';
import { verifyAdmin, verifyToken } from '../../middlewares/auth.middleware.js';
import { listUsersController, verifyOperatorController } from './admin.controller.js';

export const adminRouter: Router = Router();

adminRouter.get('/users', verifyToken, verifyAdmin, listUsersController);

adminRouter.patch(
  '/users/:id/verify',
  verifyToken,
  verifyAdmin,
  verifyOperatorController
);
