import { Router } from 'express';
import { verifyAdmin, verifyToken } from '../../middlewares/auth.middleware.js';
import {
  listUsersController,
  listAdminPaymentsController,
  initiateRefundController,
  reconcileRefundController,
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

adminRouter.post(
  '/payments/:paymentId/refunds/:refundAttemptId/reconcile',
  verifyToken,
  verifyAdmin,
  reconcileRefundController
);
