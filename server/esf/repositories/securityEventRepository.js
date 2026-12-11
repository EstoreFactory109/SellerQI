const { collection, specs, toDoc } = require('../db/schema.js');
const { createId } = require('../utils/ids.js');
class SecurityEventRepository {
    async insert(event) {
        await collection(specs.securityEvents).insertOne(toDoc(specs.securityEvents, {
            id: createId(),
            userId: event.userId ?? null,
            type: event.type,
            ipAddress: event.ipAddress?.slice(0, 64) ?? null,
            userAgent: event.userAgent?.slice(0, 255) ?? null,
            detail: event.detail ?? null
        }));
    }
}

module.exports = { SecurityEventRepository };
