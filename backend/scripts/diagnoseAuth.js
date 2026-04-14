const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

async function diagnose() {
  const uri = process.env.MONGO_URI;
  console.log('Connecting to:', uri ? 'Atlas (configured)' : 'Local (fallback)');
  
  try {
    await mongoose.connect(uri || 'mongodb://localhost:27017/invento');
    console.log('✅ Connected to MongoDB');
    
    const db = mongoose.connection.db;
    const users = db.collection('users');
    
    const email = 'admin@invento.com';
    const user = await users.findOne({ email });
    
    if (!user) {
      console.log('❌ User NOT FOUND: admin@invento.com');
      return;
    }
    
    console.log('✅ User Found:', user.full_name, `(${user.email})`);
    console.log('Role:', user.role);
    console.log('Is Active:', user.is_active);
    
    const testPassword = 'admin123';
    const isValid = await bcrypt.compare(testPassword, user.password_hash);
    
    if (isValid) {
      console.log('✅ Password verification successful for "admin123"');
    } else {
      console.log('❌ Password verification FAILED for "admin123"');
      console.log('Hash in DB:', user.password_hash);
    }
    
  } catch (err) {
    console.error('💥 Error during diagnosis:', err.message);
  } finally {
    await mongoose.disconnect();
    console.log('Connection closed.');
  }
}

diagnose();
