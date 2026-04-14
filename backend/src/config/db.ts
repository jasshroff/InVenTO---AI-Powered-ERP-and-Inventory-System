import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

// This points to the .env in your backend root
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const connectDB = async () => {
  try {
    const uri = process.env.MONGO_URI;

    if (!uri) {
      throw new Error("MONGO_URI is not defined in .env file");
    }

    const conn = await mongoose.connect(uri);
    
    console.log(`✅ MongoDB Connected: ${conn.connection.host}`);
  } catch (error) {
    console.error(`❌ MongoDB Connection Error: ${(error as Error).message}`);
    // Don't exit here; let index.ts handle the crash logic
    throw error; 
  }
};

export default connectDB;