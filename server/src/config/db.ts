import mongoose from 'mongoose';

/**
 * Connects to MongoDB using Mongoose.
 *
 * Important: Multi-document MongoDB transactions (used in later phases for
 * Stripe webhook idempotency and refund reservations) require a MongoDB
 * replica set or sharded cluster. A standalone MongoDB instance does not
 * support multi-document transactions.
 */
export async function connectDatabase(mongodbUri: string): Promise<typeof mongoose> {
  try {
    const connection = await mongoose.connect(mongodbUri);
    console.log(
      `Connected to MongoDB (database: ${connection.connection.name || 'default'})`
    );
    return connection;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`MongoDB connection error: ${message}`);
    throw error;
  }
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
}
