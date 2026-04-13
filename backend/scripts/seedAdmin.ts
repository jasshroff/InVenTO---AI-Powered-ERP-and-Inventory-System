import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'path';
import User from '../src/models/User';

dotenv.config({ path: path.join(__dirname, '../../.env') });

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/invento';

const seed = async () => {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to DB');
    
    const email = 'admin@invento.com';
    const existing = await User.findOne({ email });
    if (existing) {
      console.log('Admin already exists.');
    } else {
      const password_hash = await bcrypt.hash('password123', 10);
      await User.create({
        employee_id: 'EMP-001',
        full_name: 'Admin User',
        email,
        phone: '1234567890',
        password_hash,
        role: 'admin',
        is_active: true
      });
      console.log('Admin user created successfully');
    }
  } catch (error) {
    console.error(error);
  } finally {
    await mongoose.disconnect();
  }
};

seed();
