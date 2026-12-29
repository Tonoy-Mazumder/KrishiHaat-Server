import { createApp } from './app.js';
import { createAuth } from './config/auth.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { ensureCropIndexes } from './modules/crop/crop.model.js';
import { ensureOrderIndexes } from './modules/order/order.model.js';
import { ensurePaymentIndexes } from './modules/payment/payment.model.js';

async function startServer(): Promise<void> {
  try {
    await connectDatabase(env.mongodbUri);

    // Ensure crop indexes (including case-insensitive unique name index) are
    // created with the correct collation. This fixes indexes created without
    // collation by Mongoose's autoIndex on first startup.
    await ensureCropIndexes();
    await ensureOrderIndexes();
    await ensurePaymentIndexes();

    const auth = createAuth();
    const app = createApp(auth);

    const server = app.listen(env.port, () => {
      console.log(`KrishiHaat server listening on port ${env.port}`);
    });

    server.on('error', async (error: NodeJS.ErrnoException) => {
      console.error(`HTTP server error: ${error.message}`);
      try {
        await disconnectDatabase();
      } catch {
        // Ignore cleanup errors during fatal server failure
      }
      process.exit(1);
    });

    const shutdown = async (signal: string): Promise<void> => {
      console.log(`Received ${signal}. Shutting down gracefully...`);
      server.close(async (closeError) => {
        if (closeError) {
          console.error(`Error closing HTTP server: ${closeError.message}`);
          process.exit(1);
        }
        try {
          await disconnectDatabase();
        } catch (dbError) {
          const message = dbError instanceof Error ? dbError.message : String(dbError);
          console.error(`Error disconnecting from MongoDB: ${message}`);
          process.exit(1);
        }
        process.exit(0);
      });
    };

    process.on('SIGINT', () => {
      void shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
      void shutdown('SIGTERM');
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to start KrishiHaat server: ${message}`);
    process.exit(1);
  }
}

void startServer();
