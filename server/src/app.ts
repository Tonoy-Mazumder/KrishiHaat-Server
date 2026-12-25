import { toNodeHandler } from 'better-auth/node';
import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import type { AppAuth } from './config/auth.js';
import { env } from './config/env.js';

export function createApp(auth: AppAuth): Express {
  const app: Express = express();

  app.use(
    cors({
      origin: env.corsAllowedOrigins,
      credentials: true,
    })
  );

  // Mount Better Auth before express.json() so it can read the raw request stream
  app.all('/api/auth/*splat', toNodeHandler(auth));

  app.use(express.json());

  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      message: 'KrishiHaat API is running',
    });
  });

  return app;
}
