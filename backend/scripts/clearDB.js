const mongoose = require('mongoose');

async function clearDB() {
  const uri = 'mongodb://localhost:27017/invento';
  try {
    await mongoose.connect(uri);
    console.log('Connected to Database');
    
    const db = mongoose.connection.db;
    const collections = await db.listCollections().toArray();
    
    for (const collection of collections) {
      if (collection.name !== 'users' && !collection.name.startsWith('system.')) {
        await db.collection(collection.name).deleteMany({});
        console.log(`Cleared all data from collection: ${collection.name}`);
      }
    }
    
    console.log('\n✅ Database successfully wiped clean (Login Credentials preserved)!');
  } catch (err) {
    console.error(err);
  } finally {
    await mongoose.disconnect();
  }
}

clearDB();
