import path from 'path';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { createCloudApp } from './app';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const start = async () => {
  const uri = process.env.CLOUD_MONGO_URI || 'mongodb://127.0.0.1:27017/invyox_cloud';
  const conn = await mongoose.createConnection(uri).asPromise();
  const { app } = await createCloudApp({ conn });
  const port = Number(process.env.PORT || 7001);
  const server = app.listen(port, '0.0.0.0', () => console.log(`InvyoX Cloud listening on port ${port} — console at /console/`));

  // Stop cleanly on docker stop / Ctrl+C (exit 0 instead of being force-killed)
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received — shutting down InvyoX Cloud`);
    setTimeout(() => process.exit(0), 8000).unref();
    server.close(async () => {
      await conn.close().catch(() => undefined);
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

start().catch(err => {
  console.error('💥 InvyoX Cloud failed to start:', err);
  process.exit(1);
});
