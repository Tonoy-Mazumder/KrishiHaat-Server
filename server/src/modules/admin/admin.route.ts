import { Router } from 'express';
import { verifyAdmin, verifyToken } from '../../middlewares/auth.middleware.js';
import {
  listUsersController,
  listAdminPaymentsController,
  initiateRefundController,
  verifyOperatorController,
} from './admin.controller.js';

export const adminRouter: Router = Router();

adminRouter.get('/users', verifyToken, verifyAdmin, listUsersController);

adminRouter.patch(
  '/users/:id/verify',
  verifyToken,
  verifyAdmin,
  verifyOperatorController
);

adminRouter.get('/payments', verifyToken, verifyAdmin, listAdminPaymentsController);

adminRouter.post(
  '/payments/:paymentId/refunds',
  verifyToken,
  verifyAdmin,
  initiateRefundController
);
