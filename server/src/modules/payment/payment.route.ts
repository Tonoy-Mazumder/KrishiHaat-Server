import { Router } from 'express';
import {
  initPaymentController,
  listMyPaymentsController,
} from './payment.controller.js';
import { verifyToken, verifyUser } from '../../middlewares/auth.middleware.js';

export const paymentRouter: Router = Router();

/**
 * POST /api/payment/init — Buyer only (verifyToken, verifyUser)
 * Initializes Stripe Checkout for the buyer's own eligible order using
 * server-computed amount and tranId.
 */
paymentRouter.post('/init', verifyToken, verifyUser, initPaymentController);

/**
 * Buyer payment history router, mounted at `/api/payments` (plural) per
 * docs/03 API-04. Kept separate from `/api/payment/init` (singular) so the
 * documented paths stay exact.
 */
export const paymentHistoryRouter: Router = Router();

paymentHistoryRouter.get('/my', verifyToken, verifyUser, listMyPaymentsController);
