/**
 * Central fetch, Phase 3 step 3 (inbound shipments): SellerQI reads shipment items Refunzo already saved (ESF_SHARED_SHIPMENTS).
 */
const assert = require('assert/strict');
const SharedShipments = require('../../../Services/Platform/SharedShipments.js');

const ENV = ['ESF_SHARED_SHIPMENTS', 'ESF_SHIPMENTS_WINDOW_DAYS'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const item = (fn, shipped, received) => ({ SellerSKU: `sku-${fn}`, FulfillmentNetworkSKU: fn, QuantityShipped: shipped, QuantityReceived: received });
const deps = (answers, calls = []) => ({
    internalUrl: () => 'https://rz.test/internal/v1',
    mintToken: () => 'tok',
    sfIdOf: async () => SF,
    fetch: async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        const answer = answers.shift();
        return answer === null ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, json: async () => ({ data: answer }) };
    },
});

describe('SharedShipments', () => {
    it('settings: own and 30 days by default, 365 days at most', () => {
        assert.equal(SharedShipments.mode(), 'own');
        assert.equal(SharedShipments.windowDays(), 30);
        process.env.ESF_SHIPMENTS_WINDOW_DAYS = '900';
        assert.equal(SharedShipments.windowDays(), 365);
        process.env.ESF_SHARED_SHIPMENTS = 'shared';
        assert.equal(SharedShipments.mode(), 'shared');
    });

    it('reads the items Refunzo has, keyed by shipment, in batches of 500', async () => {
        const calls = [];
        const ids = Array.from({ length: 501 }, (_, i) => `FBA${i}`);
        const map = await SharedShipments.itemsFromRefunzo('u1', ids, deps([
            { shipments: [{ shipmentId: 'FBA0', items: [item('X1', 10, 9)] }, { shipmentId: 'FBA1', items: [] }] },
            { shipments: [] },
        ], calls));
        assert.equal(calls.length, 2);
        assert.equal(calls[0].url, 'https://rz.test/internal/v1/data/shipment-items');
        assert.equal(calls[0].body.shipmentIds.length, 500);
        assert.equal(calls[1].body.shipmentIds.length, 1);
        assert.deepEqual([...map.keys()], ['FBA0']);
        assert.deepEqual(map.get('FBA0'), [item('X1', 10, 9)]);
    });

    it('answers null when Refunzo cannot answer or is not set up', async () => {
        assert.equal(await SharedShipments.itemsFromRefunzo('u1', ['FBA1'], deps([null])), null);
        assert.equal(await SharedShipments.itemsFromRefunzo('u1', ['FBA1'], { ...deps([]), internalUrl: () => '' }), null);
        assert.equal(await SharedShipments.itemsFromRefunzo('u1', [], deps([])), null);
    });

    it('compares shipments item by item, in any order', () => {
        const own = new Map([['A', [item('X1', 1, 1), item('X2', 2, 2)]], ['B', [item('X3', 3, 3)]], ['C', [item('X4', 4, 4)]]]);
        const theirs = new Map([['A', [item('X2', 2, 2), item('X1', 1, 1)]], ['B', [item('X3', 3, 2)]]]);
        assert.deepEqual(SharedShipments.compareShipments(own, theirs), { same: 1, different: 1, missing: 1 });
    });
});
