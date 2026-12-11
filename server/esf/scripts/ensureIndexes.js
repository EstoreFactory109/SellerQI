// Usage: npm run esf:indexes
// Creates the indexes (including the unique rules) on the esf_* collections. Safe to run any number of times.
// The API and the worker also do this when they start; run it by hand to see the error if that fails.
require('dotenv').config();
const mongoose = require('mongoose');
const dbConnect = require('../../config/dbConn.js');
const { INDEXES, ensureIndexes } = require('../db/indexes.js');
const main = async () => {
    await dbConnect();
    try {
        await ensureIndexes();
        console.log(`Indexes ready on ${Object.keys(INDEXES).length} collections.`);
    }
    finally {
        await mongoose.disconnect();
    }
};
main().catch((error) => { console.error(error); process.exit(1); });
