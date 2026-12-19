/**
 * Central fetch, Phase 3 step 3 (inbound shipments): Refunzo owns the inbound shipment items.
 *
 * SellerQI still asks Amazon for the list of closed shipments in its window (one or two calls), but reads each shipment's items
 * from Refunzo (POST <refunzo internal>/data/shipment-items, scope data:read) instead of one Amazon call per shipment.
 * A shipment Refunzo does not have is fetched by SellerQI itself, as before.
 *
 * ESF_SHARED_SHIPMENTS: own (default, as before) | compare (SellerQI still asks Amazon for every shipment's items and logs how
 * Refunzo's match, tag [SharedShipments]) | shared (Refunzo's items are used where it has them).
 * ESF_SHIPMENTS_WINDOW_DAYS: how far back the closed-shipment list goes (default 30, up to 365).
 */
const logger = require('../../utils/Logger.js');

const MODES = new Set(['own', 'compare', 'shared']);
const mode = () => (MODES.has(String(process.env.ESF_SHARED_SHIPMENTS || '').trim()) ? String(process.env.ESF_SHARED_SHIPMENTS).trim() : 'own');

const windowDays = () => {
    const n = Number.parseInt(process.env.ESF_SHIPMENTS_WINDOW_DAYS || '', 10);
    return Number.isFinite(n) && n >= 1 ? Math.min(n, 365) : 30;
};

const BATCH = 500;
const ASK_TIMEOUT_MS = 15_000;

const defaults = {
    internalUrl: () => require('../../config/estorefactory.js').estorefactory().apps?.refunzo?.internalUrl || '',
    mintToken: (app, scopes) => require('./ServiceTokens.js').serviceTokens().mintAppToken(app, scopes),
    sfIdOf: (userId) => require('../Billing/people.js').sfIdOf(userId),
    fetch: (...a) => fetch(...a),
};

/** Map shipmentId -> items (SellerQI's item shape) for the shipments Refunzo has, or null when Refunzo cannot answer. */
async function itemsFromRefunzo(userId, shipmentIds, deps = {}) {
    const d = { ...defaults, ...deps };
    const base = d.internalUrl();
    const ids = [...new Set((shipmentIds || []).filter(Boolean).map(String))];
    if (!base || !ids.length) return null;
    try {
        const sfUserId = await d.sfIdOf(userId);
        if (!sfUserId) return null;
        const out = new Map();
        for (let i = 0; i < ids.length; i += BATCH) {
            const response = await d.fetch(`${base}/data/shipment-items`, {
                method: 'POST',
                redirect: 'error',
                signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
                headers: { 'content-type': 'application/json', authorization: `Bearer ${d.mintToken('refunzo', ['data:read'])}` },
                body: JSON.stringify({ sfUserId, shipmentIds: ids.slice(i, i + BATCH) }),
            });
            if (!response.ok) {
                logger.info(`[SharedShipments] Refunzo has no shipment items for this account (HTTP ${response.status})`);
                return null;
            }
            const data = (await response.json().catch(() => ({}))).data;
            if (!data || !Array.isArray(data.shipments)) return null;
            for (const s of data.shipments) {
                if (!s || typeof s.shipmentId !== 'string' || !Array.isArray(s.items) || !s.items.length) continue;
                out.set(s.shipmentId, s.items.map((it) => ({
                    SellerSKU: it.SellerSKU,
                    FulfillmentNetworkSKU: it.FulfillmentNetworkSKU,
                    QuantityShipped: it.QuantityShipped,
                    QuantityReceived: it.QuantityReceived,
                })));
            }
        }
        return out;
    } catch (error) {
        logger.warn(`[SharedShipments] asking Refunzo failed: ${error.message}`);
        return null;
    }
}

const itemKey = (it) => `${it.FulfillmentNetworkSKU}|${it.SellerSKU}|${Number(it.QuantityShipped)}|${Number(it.QuantityReceived)}`;

/** Shipments whose items match exactly, differ, or Refunzo does not have. */
function compareShipments(own, theirs) {
    let same = 0;
    let different = 0;
    let missing = 0;
    for (const [id, items] of own) {
        const other = theirs.get(id);
        if (!other) { missing += 1; continue; }
        const a = items.map(itemKey).sort().join('\n');
        const b = other.map(itemKey).sort().join('\n');
        if (a === b) same += 1; else different += 1;
    }
    return { same, different, missing };
}

module.exports = { mode, windowDays, itemsFromRefunzo, compareShipments };
