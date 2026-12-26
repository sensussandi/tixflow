import { buildApp } from './app.js';
import { config } from './config.js';
import { db, pool } from './db/index.js';
import { startExpiryWorker } from './modules/orders/expiry-worker.js';

async function start(): Promise<void> {
  const app = await buildApp();
  let stopExpiryWorker: (() => Promise<void>) | null = null;

  const shutdown = async () => {
    if (stopExpiryWorker) {
      await stopExpiryWorker();
    }
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  try {
    await app.listen({ port: config.port, host: '0.0.0.0' });
    stopExpiryWorker = startExpiryWorker(db, 10_000, app.publishSeatUpdate, (error) => {
      app.log.error(error, 'Expiry worker sweep failed');
    });
  } catch (error) {
    app.log.error(error);
    if (stopExpiryWorker) {
      await stopExpiryWorker();
    }
    await app.close();
    await pool.end();
    process.exit(1);
  }
}

void start();
