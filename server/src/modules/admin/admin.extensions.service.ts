import mongoose from 'mongoose';
import { AppHttpError } from '../user/user.service.js';
import { BatchModel } from '../batch/batch.model.js';
import { OrderModel } from '../order/order.model.js';
import { PaymentModel } from '../payment/payment.model.js';
import { UserModel } from '../user/user.model.js';

export async function listAdminBatches(
  filters: { page?: unknown; limit?: unknown; status?: unknown; category?: unknown; district?: unknown }
): Promise<{
  batches: any[];
  total: number;
  page: number;
  totalPages: number;
}> {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const skip = (page - 1) * limit;

  const query: Record<string, unknown> = {};
  if (typeof filters.status === 'string' && filters.status.trim() !== '') {
    query.status = filters.status.trim();
  }
  if (typeof filters.category === 'string' && filters.category.trim() !== '') {
    query.category = filters.category.trim();
  }
  if (typeof filters.district === 'string' && filters.district.trim() !== '') {
    query.district = filters.district.trim();
  }

  const [batches, total] = await Promise.all([
    BatchModel.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    BatchModel.countDocuments(query),
  ]);

  const totalPages = Math.ceil(total / limit);

  return {
    batches: batches as any[],
    total,
    page,
    totalPages,
  };
}

export async function getAdminStats(): Promise<Record<string, unknown>> {
  const [
    totalUsers,
    totalBuyers,
    totalOperators,
    pendingVerification,
    totalBatches,
    totalOrders,
    payments,
  ] = await Promise.all([
    UserModel.countDocuments({}),
    UserModel.countDocuments({ role: 'user' }),
    UserModel.countDocuments({ role: 'operator' }),
    UserModel.countDocuments({ role: 'operator', isVerified: false }),
    BatchModel.countDocuments({}),
    OrderModel.countDocuments({}),
    PaymentModel.find({ status: 'VALID' }).lean(),
  ]);

  const totalValidRevenue = (payments as any[]).reduce(
    (sum, p) => sum + (p.amount || 0),
    0
  );

  return {
    totalUsers,
    totalBuyers,
    totalOperators,
    pendingVerification,
    totalBatches,
    totalOrders,
    totalValidRevenue,
  };
}
