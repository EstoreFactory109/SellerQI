const { refunzoBilling } = require('../billing/billingInstance.js');
const { defaultBidbisonPayloadBuilders } = require('./bidbisonPayloads.js');
const { defaultRefunzoPayloadBuilders } = require('./refunzoPayloads.js');
const { sellerqiFixItDelivery } = require('./sellerqiFixItDelivery.js');
const parseData = (row) => {
    if (!row.data)
        return {};
    try {
        const value = JSON.parse(row.data);
        return value && typeof value === 'object' ? value : {};
    }
    catch {
        return {};
    }
};
// Keys are "<app>:<type>" for a message only one app understands, or "<type>" for one every app understands.
const prefixed = (app, builders) => Object.fromEntries(Object.entries(builders).map(([type, builder]) => [`${app}:${type}`, builder]));
const payloadBuilders = {
    ...prefixed('bidbison', defaultBidbisonPayloadBuilders()),
    ...prefixed('refunzo', defaultRefunzoPayloadBuilders(refunzoBilling)),
    // SellerQI is this backend: Fix it payments are handed over in-process.
    ...sellerqiFixItDelivery(),
    // Proves the whole path (outbox -> queue -> signed call -> app) works. The app answers 2xx on POST <internal>/ping.
    'system.ping': {
        build: async (row) => ({ path: '/ping', scope: 'system:ping', body: { message: String(parseData(row).message || 'ping') } })
    }
};

module.exports = { payloadBuilders };
