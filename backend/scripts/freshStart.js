/**
 * freshStart.js — Nuclear reset for InVenTO
 * Drops EVERY collection in the database, then seeds a single admin user.
 *
 * Usage:  node backend/scripts/freshStart.js
 */

const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');
const path     = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/invento';

async function freshStart() {
  try {
    await mongoose.connect(MONGO_URI);
    const dbName = mongoose.connection.db.databaseName;
    console.log(`\n🔌  Connected to "${dbName}" (${MONGO_URI.includes('mongodb+srv') ? 'Atlas' : 'Local'})\n`);

    // ── 1. Drop every collection ──────────────────────────────────
    const collections = await mongoose.connection.db.listCollections().toArray();

    if (collections.length === 0) {
      console.log('   Database is already empty.');
    } else {
      for (const col of collections) {
        await mongoose.connection.db.dropCollection(col.name);
        console.log(`   🗑  Dropped collection: ${col.name}`);
      }
    }

    console.log('\n✅  All collections dropped.\n');

    // ── 2. Seed a fresh admin user ────────────────────────────────
    const usersCol = mongoose.connection.db.collection('users');

    const now = new Date();
    const password_hash = await bcrypt.hash('admin123', 10);

    await usersCol.insertOne({
      employee_id: 'EMP-001',
      full_name:   'Admin User',
      email:       'admin@invento.com',
      phone:       '9876543210',
      password_hash,
      role:        'admin',
      avatar_url:  '',
      is_active:   true,
      last_login:  null,
      token_version: 0,
      firebase_uid: '',
      createdAt:   now,
      updatedAt:   now,
    });

    console.log('👤  Admin user created');
    console.log('    Email:    admin@invento.com');
    console.log('    Password: admin123');
    console.log('    Role:     admin\n');

    console.log('🎉  Fresh start complete — the database is clean!\n');

  } catch (err) {
    console.error('❌  Error:', err);
  } finally {
    await mongoose.disconnect();
  }
}

freshStart();
