import { buildHub } from './app.js';
import { config } from './config.js';

const hub = await buildHub();
await hub.app.listen({ port: config.port, host: config.host });
console.log(`[hub] Home Hub listening on http://${config.host}:${config.port}`);

const shutdown = async (signal: string): Promise<void> => {
  console.log(`[hub] ${signal} received, shutting down`);
  await hub.stop();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
