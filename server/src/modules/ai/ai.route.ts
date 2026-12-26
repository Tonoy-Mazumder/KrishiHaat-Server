import { Router } from 'express';
import { verifyToken, verifyUser } from '../../middlewares/auth.middleware.js';
import { chatController } from './ai.controller.js';

export const aiRouter: Router = Router();

// POST /api/ai/chat — buyer-facing Harvest Assistant chat.
// verifyToken first (Bearer JWT), then verifyUser (role === 'user').
aiRouter.post('/chat', verifyToken, verifyUser, chatController);