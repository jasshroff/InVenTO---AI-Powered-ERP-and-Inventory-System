const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

async function seed() {
  const uri = 'mongodb://localhost:27017/invento';
  try {
    await mongoose.connect(uri);
    console.log('Connected to DB directly');
    const db = mongoose.connection.db;
    const users = db.collection('users');

    const email = 'admin@invento.com';
    const existing = await users.findOne({ email });
    if (existing) {
      console.log('Admin already exists.');
    } else {
      const password_hash = await bcrypt.hash('password123', 10);
      await users.insertOne({
        employee_id: 'EMP-001',
        full_name: 'Admin User',
        email,
        phone: '1234567890',
        password_hash,
        role: 'admin',
        is_active: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        avatar_url: '',
        firebase_uid: ''
      });
      console.log('Admin user created successfully');
    }
  } catch (err) {
    console.error(err);
  } finally {
    await mongoose.disconnect();
  }
}

seed();
