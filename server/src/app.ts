import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import { env } from './config/env.js';

export const app: Express = express();

app.use(
  cors({
    origin: env.corsAllowedOrigins,
    credentials: true,
  })
);

app.use(express.json());

app.get('/', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    message: 'KrishiHaat API is running',
  });
});

export default app;
