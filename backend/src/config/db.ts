import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '../../../.env') });

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/invento';

// Fallback: Drop login requests instantly instead of hanging infinitely if database is offline.
mongoose.set('bufferCommands', false);

export const connectDB = async (): Promise<void> => {
  const connectWithRetry = async () => {
    try {
      await mongoose.connect(MONGO_URI);
      console.log('✅ MongoDB connected successfully');
    } catch (error) {
      console.error('❌ MongoDB connection failed. Make sure your local MongoDB instance is running!');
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
