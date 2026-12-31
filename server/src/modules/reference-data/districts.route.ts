import { Request, Response, Router } from 'express';
import { BANGLADESH_DISTRICTS } from '../../constants/bangladesh-districts.js';

export const districtsRouter = Router();

/**
 * GET /api/v1/reference-data/districts
 * Returns the canonical list of all 64 Bangladesh districts.
 * Public endpoint — no authentication required.
 */
export const getDistricts = (req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    data: BANGLADESH_DISTRICTS,
  });
};

districtsRouter.get("/districts", getDistricts);