import type { NextFunction, Request, Response } from 'express';
import {
  AppHttpError,
  listUsers,
  verifyOperatorVerification,
} from './admin.service.js';
import {
  type CreateStripeRefund,
  initiatePaymentRefund,
  listAdminPayments,
  reconcilePaymentRefund,
} from '../payment/payment.service.js';

function handleControllerError(
  error: unknown,
  res: Response,
  next: NextFunction
): void {
  if (error instanceof AppHttpError) {
    res.status(error.statusCode).json({
      success: false,
      message: error.message,
    });
    return;
  }
  next(error);
}

/**
 * GET /api/admin/users
 * Lists all users or users filtered by role with safe fields only.
 */
export async function listUsersController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const result = await listUsers(req.query['role']);

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * GET /api/admin/payments — Admin only (verifyToken, verifyAdmin)
 * Returns all payment records with the safe projection and net valid revenue
 * (Σ VALID amounts − Σ succeeded refunds), computed on integer poisha.
 */
export async function listAdminPaymentsController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const filters = {
      status: req.query['status'],
      gateway: req.query['gateway'],
      page: req.query['page'],
      limit: req.query['limit'],
    };

    const result = await listAdminPayments(filters);
    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

/**
 * POST /api/admin/payments/:paymentId/refunds — Admin only (verifyToken,
 * verifyAdmin). Initiates a server-side Stripe refund for an eligible VALID
 * payment. A mocked Stripe gateway may be injected via `app.set(
 * 'createStripeRefund', fn)` for focused tests; production uses the default
 * Stripe adapter with no external dependency injected.
 */
export async function initiateRefundController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const createStripeRefund = req.app.get('createStripeRefund') as
      | CreateStripeRefund
      | undefined;

    const result = await initiatePaymentRefund(
      req.params['paymentId'],
      req.body,
      req.user?.email,
      createStripeRefund ? { createStripeRefund } : undefined
    );

    res.status(201).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

export async function reconcileRefundController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const createStripeRefund = req.app.get('createStripeRefund') as
      | CreateStripeRefund
      | undefined;
    const retrieveStripeRefund = req.app.get('retrieveStripeRefund') as
      | import('../payment/payment.service.js').RetrieveStripeRefund
      | undefined;

    const result = await reconcilePaymentRefund(
      req.params['paymentId'],
      req.params['refundAttemptId'],
      req.user?.email,
      retrieveStripeRefund ? { retrieveStripeRefund } : undefined
    );

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}

export async function verifyOperatorController(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawId = typeof req.params['id'] === 'string' ? req.params['id'] : '';
    const email = req.user?.email;

    if (!email) {
      res.status(401).json({
        success: false,
        message: 'Unauthorized: authentication required.',
      });
      return;
    }

    const user = await verifyOperatorVerification(
      rawId,
      email,
      req.headers,
      req.body
    );

    res.status(200).json({
      success: true,
      data: user,
    });
  } catch (error) {
    handleControllerError(error, res, next);
  }
}
