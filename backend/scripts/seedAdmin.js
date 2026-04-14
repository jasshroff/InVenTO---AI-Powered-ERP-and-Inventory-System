const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

async function seed() {
  try {
    // Load .env
    require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
    const uri = process.env.MONGO_URI || 'mongodb://localhost:27017/invento';

    await mongoose.connect(uri);
    console.log(`Connected to DB: ${uri.includes('mongodb+srv') ? 'Atlas' : 'Local'}`);
    const db = mongoose.connection.db;
    const users = db.collection('users');

    const email = 'admin@invento.com';
    const existing = await users.findOne({ email });
    if (existing) {
      await users.updateOne({ email }, { $set: { password_hash: await bcrypt.hash('admin123', 10) } });
      console.log('Admin password updated successfully.');
    } else {
      const password_hash = await bcrypt.hash('admin123', 10);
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