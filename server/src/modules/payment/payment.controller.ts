import type { NextFunction, Request, Response } from 'express';
import { AppHttpError } from '../user/user.service.js';
import { initPayment } from './payment.service.js';

/**
 * POST /api/payment/init — Buyer only (verifyToken, verifyUser)
 * Creates a Stripe Checkout Session for the buyer's own eligible order and
 * returns `{ gateway, checkoutUrl }`. No `payments` record or inventory change
 * occurs here; the Stripe webhook confirms payment in a later step.
 */
export async function initPaymentController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const currentUser = req.currentUser;
    if (!currentUser) {
      res.status(401).json({
        success: false,
        message: 'Unauthorized: authentication required.',
      });
      return;
    }

    const result = await initPayment(req.body, currentUser.email);
    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    if (error instanceof AppHttpError) {
      res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
      return;
    }

    next(error);
  }
}
