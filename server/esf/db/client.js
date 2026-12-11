const mongoose = require('mongoose');
const { env } = require('../config/env.js');
const { logger } = require('../utils/logger.js');
// eStore Factory's data lives in SellerQI's own database, through SellerQI's mongoose connection (config/dbConn.js).
// Every collection here starts with esf_ (see schema.js), so nothing clashes with SellerQI's own collections.
const database = () => {
    const db = mongoose.connection.db;
    if (!db)
        throw new Error('The database is not connected yet.');
    return db;
};
const isDuplicateKey = (error) => error?.code === 11000;
// True when the server cannot run transactions (a standalone mongod: transactions need a replica set, which Atlas always is).
const noTransactions = (error) => error instanceof mongoose.mongo.MongoServerError
    && (error.code === 20 || /Transaction numbers are only allowed/i.test(error.message));
let warned = false;
// Runs `work` so that all its writes commit together or not at all. Pass the session to every repository call inside it.
// Outside production a standalone local mongod (no transactions) still works: the writes then simply run one by one.
const withTransaction = async (work) => {
    const session = await mongoose.connection.startSession();
    try {
        let result;
        await session.withTransaction(async () => { result = await work(session); });
        return result;
    }
    catch (error) {
        if (noTransactions(error) && env.nodeEnv !== 'production') {
            if (!warned) {
                warned = true;
                logger.warn('MongoDB has no replica set, so transactions are off. Fine for local work; production needs a replica set (Atlas has one).');
            }
            return work(undefined);
        }
        throw error;
    }
    finally {
        await session.endSession();
    }
};

module.exports = { database, isDuplicateKey, withTransaction };
