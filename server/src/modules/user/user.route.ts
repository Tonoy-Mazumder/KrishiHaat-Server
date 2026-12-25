import { Router } from 'express';
import { verifyToken } from '../../middlewares/auth.middleware.js';
import {
  getMeController,
  issueJwtController,
  updateProfileController,
} from './user.controller.js';

export const userRouter: Router = Router();

userRouter.post('/jwt', issueJwtController);
userRouter.get('/me', verifyToken, getMeController);
userRouter.patch('/profile', verifyToken, updateProfileController);
