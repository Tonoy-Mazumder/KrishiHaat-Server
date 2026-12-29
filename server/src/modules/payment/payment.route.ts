import { Router } from 'express';
import { verifyToken, verifyUser } from '../../middlewares/auth.middleware.js';
import { initPaymentController } from './payment.controller.js';

export const paymentRouter: Router = Router();

/**
 * POST /api/payment/init — Buyer only (verifyToken, verifyUser)
 * Initializes Stripe Checkout for the buyer's own eligible order using
 * server-computed amount and tranId. No webhook, refund, or history route is
 * added in this step.
 */
paymentRouter.post('/init', verifyToken, verifyUser, initPaymentController);
