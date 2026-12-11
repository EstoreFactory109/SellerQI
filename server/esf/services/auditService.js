const { SecurityEventRepository } = require('../repositories/securityEventRepository.js');
const { logger } = require('../utils/logger.js');
// Records a security event. It must never break the request it describes, so a failed write is only logged.
// Callers pass short facts (app name, reason), never passwords, codes or tokens.
class AuditService {
    constructor(repo = new SecurityEventRepository()) {
        this.repo = repo;
    }
    async record(type, context = {}) {
        try {
            await this.repo.insert({ userId: context.userId, type, ipAddress: context.ipAddress, userAgent: context.userAgent, detail: context.detail ? JSON.stringify(context.detail) : null });
        }
        catch (error) {
            logger.error('Could not write a security event', error, { type });
        }
    }
}

module.exports = { AuditService };
