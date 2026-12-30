import { Router } from 'express';
import { verifyToken, verifyOperator } from '../../middlewares/auth.middleware.js';
import { getOperatorStatsController } from '../batch/batch.extensions.controller.js';

export const operatorRouter: Router = Router();

operatorRouter.get('/stats', verifyToken, verifyOperator, getOperatorStatsController);