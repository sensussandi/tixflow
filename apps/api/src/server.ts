import { buildApp } from './app.js';
import { config } from './config.js';
import { pool } from './db/index.js';

async function start(): Promise<void> {
  const app = await buildApp();

  const shutdown = async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  try {
    await app.listen({ port: config.port, host: '0.0.0.0' });
  } catch (error) {
    app.log.error(error);
    await app.close();
    await pool.end();
    process.exit(1);
  }
}

void start();
