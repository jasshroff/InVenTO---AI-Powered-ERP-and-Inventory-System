import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'path';
import User from '../src/models/User';

// This logic looks at the process root (where you run the command) 
// instead of the file's location
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const MONGO_URI = process.env.MONGO_URI;

const seed = async () => {
  if (!MONGO_URI) {
    console.error('❌ Error: MONGO_URI is still undefined.');
    console.log('Current working directory:', process.cwd());
    process.exit(1);
  }

  try {
    await mongoose.connect(MONGO_URI);
    console.log('✅ Connected to MongoDB Atlas');

    const email = 'admin@invento.com';
    const existing = await User.findOne({ email });

    if (existing) {
      console.log('ℹ️ Admin user already exists.');
    } else {
      const password_hash = await bcrypt.hash('admin123', 10);
      await User.create({
        employee_id: 'EMP-001',
        full_name: 'Admin User',
        email,
        phone: '1234567890',
        password_hash,
        role: 'admin',
        is_active: true
      });
      console.log('🚀 Admin user created successfully!');
    }
  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await mongoose.disconnect();
    process.exit(0);
  }
};

seed();