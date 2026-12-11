const { Redis } = require('ioredis');
const { getQueueRedisConnection } = require('../../config/queueRedisConn.js');
const { logger } = require('../utils/logger.js');
// eStore Factory's queues use the same Redis as SellerQI's own queues (config/queueRedisConn.js: QUEUE_REDIS_HOST/PORT, a
// noeviction Redis). Never includes the password in logs.
const redisLabel = (options = getQueueRedisConnection()) => `${options.host}:${options.port}`;
// One log line per 30 s while Redis is down, instead of one per reconnect attempt.
const throttledErrorLog = (role, label) => {
    let lastLogged = 0;
    return (error) => {
        const now = Date.now();
        if (now - lastLogged < 30_000)
            return;
        lastLogged = now;
        logger.error(`Redis (${role}) not reachable at ${label}`, error, { hint: 'Is Redis running? Check QUEUE_REDIS_HOST / QUEUE_REDIS_PORT.' });
    };
};
// role 'producer': for code that adds jobs (fails fast instead of hanging a request when Redis is down).
// role 'worker': for BullMQ workers, which must wait out Redis outages (BullMQ requires maxRetriesPerRequest: null).
// `url` (tests) overrides SellerQI's queue Redis.
const createRedis = (role, url) => {
    const base = url ? {} : getQueueRedisConnection();
    const options = role === 'worker'
        ? { ...base, maxRetriesPerRequest: null }
        : { ...base, maxRetriesPerRequest: 1, enableOfflineQueue: false };
    const connection = url ? new Redis(url, options) : new Redis(options);
    connection.on('error', throttledErrorLog(role, url ? '(test Redis)' : redisLabel(base)));
    return connection;
};

module.exports = { redisLabel, createRedis };
