import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '../../../.env') });

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/invento';

// Fallback: Drop login requests instantly instead of hanging infinitely if database is offline.
mongoose.set('bufferCommands', false);

export const connectDB = async (): Promise<void> => {
  const isLocal = MONGO_URI.includes('127.0.0.1') || MONGO_URI.includes('localhost');
  const dbType = isLocal ? 'Local 💻' : 'Cloud ☁️';

  const connectWithRetry = async () => {
    try {
      await mongoose.connect(MONGO_URI);
      console.log(`✅ MongoDB connected successfully (${dbType})`);
    } catch (error) {
      console.error(`❌ MongoDB connection failed (${dbType}).`);
      if (isLocal) {
        console.error('👉 Make sure your local MongoDB instance is installed and running!');
      }
      console.log('🔄 Retrying in 5 seconds...');
      setTimeout(connectWithRetry, 5000);
    }
  };
  connectWithRetry();
};

mongoose.connection.on('error', (err: any) => {
  console.error('MongoDB connection error:', err);
});

mongoose.connection.on('disconnected', () => {
  console.warn('MongoDB disconnected. Attempting reconnection...');
});

export default mongoose;
