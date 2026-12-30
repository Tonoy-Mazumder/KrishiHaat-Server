import { Router } from 'express';
import { verifyAdmin, verifyToken } from '../../middlewares/auth.middleware.js';
import {
  listUsersController,
  listAdminPaymentsController,
  initiateRefundController,
  reconcileRefundController,
  verifyOperatorController,
} from './admin.controller.js';
import {
  listAdminBatchesController,
  getAdminStatsController,
} from './admin.extensions.controller.js';

export const adminRouter: Router = Router();

adminRouter.get('/users', verifyToken, verifyAdmin, listUsersController);

adminRouter.patch(
  '/users/:id/verify',
  verifyToken,
  verifyAdmin,
  verifyOperatorController
);

adminRouter.get('/payments', verifyToken, verifyAdmin, listAdminPaymentsController);

adminRouter.get('/batches', verifyToken, verifyAdmin, listAdminBatchesController);

adminRouter.get('/stats', verifyToken, verifyAdmin, getAdminStatsController);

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
