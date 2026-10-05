import mongoose from 'mongoose';

/**
 * Connect a maintenance script to the cloud database, saying which one (credentials hidden) and failing
 * fast with a clear hint instead of a long driver stack trace.
 */
export const connectCloudDb = async () => {
  const uri = process.env.CLOUD_MONGO_URI || 'mongodb://127.0.0.1:27017/invyox_cloud';
  const shown = uri.replace(/\/\/[^@/]+@/, '//***@');
  console.log(`Cloud database: ${shown}`);
  try {
    return await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
  } catch {
    console.error(`Can't reach ${shown}. Is that MongoDB running? For the Docker stack use CLOUD_MONGO_URI=mongodb://127.0.0.1:27017/invyox_cloud (set in cloud/.env or before the command). Nothing was changed.`);
    process.exit(1);
  }
};
