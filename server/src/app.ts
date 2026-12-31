import { toNodeHandler } from 'better-auth/node';
import cors from 'cors';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import type { AppAuth } from './config/auth.js';
import { env } from './config/env.js';
import { adminRouter } from './modules/admin/admin.route.js';
import { aiRouter } from './modules/ai/ai.route.js';
import { batchRouter } from './modules/batch/batch.route.js';
import { cropRouter } from './modules/crop/crop.route.js';
import { orderRouter } from './modules/order/order.route.js';
import { operatorRouter } from './modules/operator/operator.route.js';
import { districtsRouter } from './modules/reference-data/districts.route.js';
import {
  paymentHistoryRouter,
  paymentRouter,
} from './modules/payment/payment.route.js';
import { processStripeWebhook } from './modules/payment/payment.service.js';
import { userRouter } from './modules/user/user.route.js';

export function createApp(auth: AppAuth): Express {
  const app: Express = express();

  app.use(
    cors({
      origin: env.corsAllowedOrigins,
      credentials: true,
    })
  );

  // Mount Better Auth before any body parsing so it can read the raw request stream
  app.all('/api/auth/*splat', toNodeHandler(auth));

  // Stripe webhook: mounted BEFORE express.json() so the raw request body is
  // available for signature verification. express.raw() is the documented
  // Express middleware for this purpose (Step 12.4.2 / docs/03 §8.3, §8.5).
  // The route is public (no JWT) — Stripe authenticates via signature.
  app.post(
    '/api/payments/webhooks/stripe',
    express.raw({ type: 'application/json', limit: '1mb' }),
    processStripeWebhook
  );

  app.use(express.json());

  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      message: 'KrishiHaat API is running',
    });
  });

  app.use('/api/v1/reference-data', districtsRouter);
  app.use('/api/users', userRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/crops', cropRouter);
  app.use('/api/batches', batchRouter);
  app.use('/api/orders', orderRouter);
  app.use('/api/operator', operatorRouter);
  app.use('/api/payment', paymentRouter);
  app.use('/api/payments', paymentHistoryRouter);
  app.use('/api/ai', aiRouter);

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
      // express.json() rejects non-object/array JSON before any route runs.
      if (err instanceof SyntaxError && 'status' in err && err.status === 400) {
        res.status(400).json({
          success: false,
          message: 'Invalid JSON request body.',
        });
        return;
      }

      console.error('Unhandled server error:', err);
      res.status(500).json({
        success: false,
        message: 'Internal server error',
      });
    }
  );

  return app;
}
