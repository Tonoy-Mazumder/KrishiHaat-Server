import mongoose from 'mongoose';
import { AppHttpError } from '../user/user.service.js';
import { BatchModel, type IBatch, type BatchStatus, BATCH_STATUSES } from './batch.model.js';
import { OrderModel } from '../order/order.model.js';
import { PaymentModel } from '../payment/payment.model.js';

export async function getBatchOrders(
  batchIdStr: string,
  operatorEmail: string
): Promise<any[]> {
  if (!mongoose.Types.ObjectId.isValid(batchIdStr)) {
    throw new AppHttpError(400, 'Invalid batch ID.');
  }

  const batch = await BatchModel.findById(batchIdStr).lean();
  if (!batch) {
    throw new AppHttpError(404, 'Batch not found.');
  }

  if (batch.operatorEmail !== operatorEmail.trim().toLowerCase()) {
    throw new AppHttpError(403, 'Forbidden: you do not own this batch.');
  }

  const orders = await OrderModel.find({ batchId: batch._id })
    .sort({ createdAt: -1 })
    .lean();

  return orders;
}

export async function deleteBatch(
  batchIdStr: string,
  operatorEmail: string
): Promise<void> {
  if (!mongoose.Types.ObjectId.isValid(batchIdStr)) {
    throw new AppHttpError(400, 'Invalid batch ID.');
  }

  const batch = await BatchModel.findById(batchIdStr).lean();
  if (!batch) {
    throw new AppHttpError(404, 'Batch not found.');
  }

  if (batch.operatorEmail !== operatorEmail.trim().toLowerCase()) {
    throw new AppHttpError(403, 'Forbidden: you do not own this batch.');
  }

  // Check if confirmed orders exist
  const confirmedCount = await OrderModel.countDocuments({
    batchId: batch._id,
    status: { $in: ['confirmed', 'dispatched', 'delivered'] },
  });

  if (confirmedCount > 0) {
    throw new AppHttpError(
      409,
      'Conflict: cannot delete batch with confirmed or active orders.'
    );
  }

  await BatchModel.findByIdAndDelete(batch._id);
}

export async function updateBatchStatus(
  batchIdStr: string,
  newStatus: unknown,
  operatorEmail: string
): Promise<IBatch> {
  if (!mongoose.Types.ObjectId.isValid(batchIdStr)) {
    throw new AppHttpError(400, 'Invalid batch ID.');
  }

  if (typeof newStatus !== 'string' || !BATCH_STATUSES.includes(newStatus as BatchStatus)) {
    throw new AppHttpError(400, 'Invalid status.');
  }

  const targetStatus = newStatus as BatchStatus;

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const batch = await BatchModel.findById(batchIdStr).session(session);
    if (!batch) {
      throw new AppHttpError(404, 'Batch not found.');
    }

    if (batch.operatorEmail !== operatorEmail.trim().toLowerCase()) {
      throw new AppHttpError(403, 'Forbidden: you do not own this batch.');
    }

    const currentStatus = batch.status;

    // Validate transitions
    // open -> dispatched
    // open -> cancelled
    // dispatched -> delivered
    // delivered and cancelled are terminal
    let allowed = false;
    if (currentStatus === 'open' && (targetStatus === 'dispatched' || targetStatus === 'cancelled')) {
      allowed = true;
    } else if (currentStatus === 'dispatched' && targetStatus === 'delivered') {
      allowed = true;
    }

    if (!allowed) {
      throw new AppHttpError(
        400,
        `Invalid status transition from "${currentStatus}" to "${targetStatus}".`
      );
    }

    batch.status = targetStatus;
    await batch.save({ session });

    // Update associated orders
    if (targetStatus === 'dispatched') {
      await OrderModel.updateMany(
        { batchId: batch._id, status: 'confirmed' },
        { $set: { status: 'dispatched' } },
        { session }
      );
    } else if (targetStatus === 'cancelled') {
      await OrderModel.updateMany(
        { batchId: batch._id, status: 'confirmed' },
        { $set: { status: 'cancelled', paymentStatus: 'refund_pending' } },
        { session }
      );
    } else if (targetStatus === 'delivered') {
      await OrderModel.updateMany(
        { batchId: batch._id, status: 'dispatched' },
        { $set: { status: 'delivered' } },
        { session }
      );
    }

    await session.commitTransaction();
    session.endSession();

    return batch.toObject() as IBatch;
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    throw error;
  }
}

export async function getOperatorStats(operatorEmail: string): Promise<Record<string, unknown>> {
  const email = operatorEmail.trim().toLowerCase();

  const batches = await BatchModel.find({ operatorEmail: email }).lean();
  const totalBatches = batches.length;
  const openBatches = batches.filter((b) => b.status === 'open').length;
  const totalKg = batches.reduce((sum, b) => sum + b.totalKg, 0);
  const availableKg = batches.reduce((sum, b) => sum + b.availableKg, 0);
  const soldKg = totalKg - availableKg;

  // Calculate revenue from valid payments for this operator's batches
  const batchIds = batches.map((b) => b._id);
  const orders = await OrderModel.find({ batchId: { $in: batchIds } }).lean();
  const orderIds = orders.map((o) => o._id);

  const payments = await PaymentModel.find({
    orderId: { $in: orderIds },
    status: 'VALID',
  }).lean();

  const totalRevenue = payments.reduce((sum, p) => sum + (p.amount || 0), 0);

  return {
    totalBatches,
    openBatches,
    totalKg,
    availableKg,
    soldKg,
    totalRevenue,
  };
}
