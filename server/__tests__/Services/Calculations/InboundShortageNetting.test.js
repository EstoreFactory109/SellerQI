/**
 * Inbound shortages (Reimbursement > Shipment Discrepancy, the Dashboard card and the shortage tasks):
 * - extra units Amazon received on another SKU of the SAME product offset a short line (Amazon calls such a
 *   shipment complete); extra units of a different product do not;
 * - a reimbursement can only be for a shipment that already existed;
 * - the shipment's date is read from its name the way the marketplace writes it (a US name is month/day).
 * The four shipments below are the Kulture Games shipments from the bug report (lines as Amazon returned them).
 */
const { buildInboundShortage, } = require('../../../Services/Calculations/kpi/KpiInputs.js');
const { openInboundShortages, detectInboundShortage } = require('../../../Services/Calculations/kpi/Wave1Detectors.js');
const { shipmentDay, asinBySku, lineAsin } = require('../../../Services/Calculations/ShipmentValue.js');

const line = (SellerSKU, FulfillmentNetworkSKU, QuantityShipped, QuantityReceived) => ({ SellerSKU, FulfillmentNetworkSKU, QuantityShipped: String(QuantityShipped), QuantityReceived: String(QuantityReceived) });

const PRODUCTS = [
    { sku: 'CC_Kids', asin: 'B0FJ8QXT7S' },
    { sku: 'GY-IPRF-JDZK', asin: 'B09MDWS157' },
    { sku: '1I-MOLQ-FUOY', asin: 'B09MDWS157' },
    { sku: 'WE-JYSJ-NYZW', asin: 'B08SVMVWL5' },
    { sku: 'WE-JYSJ-NYZW-1', asin: 'B08SVMVWL5' },
];
const asins = asinBySku(PRODUCTS);

const KULTURE = {
    country: 'US',
    createdAt: new Date('2026-12-09T21:00:00Z'),
    shipmentData: [
        { shipmentId: 'FBA19SRFTYF4', shipmentName: 'FBA ASDN (10/11/2026 19:59)-SCK4', shipmentDate: new Date('2026-10-11T19:59:00Z'), itemDetails: [line('CC_Kids', 'B0FJ8QXT7S', 100, 94)] },
        { shipmentId: 'FBA19SW5Q5MM', shipmentName: 'FBA ASDN (10/12/2026 20:27)-FTW1', shipmentDate: new Date('2026-10-12T20:27:00Z'), itemDetails: [line('1I-MOLQ-FUOY', 'B09MDWS157', 0, 14), line('GY-IPRF-JDZK', 'X00332DJ3X', 30, 16)] },
        { shipmentId: 'FBA19TQ5JVXM', shipmentName: 'FBA ASDN (10/19/2026 19:34)-TCY1', shipmentDate: new Date('2026-10-19T19:34:00Z'), itemDetails: [line('WE-JYSJ-NYZW', 'X002S7R33L', 100, 50), line('WE-JYSJ-NYZW-1', 'B08SVMVWL5', 0, 50)] },
        { shipmentId: 'FBA19TQ6LMK4', shipmentName: 'FBA ASDN (10/19/2026 19:34)-TCY1', shipmentDate: new Date('2026-10-19T19:34:00Z'), itemDetails: [line('CC_Kids', 'B0FJ8QXT7S', 100, 97), line('WE-JYSJ-NYZW', 'X002S7R33L', 100, 100)] },
    ],
};

const reimb = (rows) => ({ data: rows });
const lostInbound = (fnsku, units, approval_date) => ({ reason: 'Lost_Inbound', fnsku, quantity_reimbursed_total: String(units), approval_date });

describe('shipmentDay', () => {
    it('reads a US name month/day (the report: a 19 October shipment must not become "today")', () => {
        expect(shipmentDay('FBA ASDN (10/19/2026 19:34)-TCY1', 'US')).toBe('2026-10-19');
        expect(shipmentDay('FBA ASDN (10/12/2026 20:27)-FTW1', 'US')).toBe('2026-10-12');
        expect(shipmentDay('FBA STA (10/22/2026 11:54)-LBE1', 'US')).toBe('2026-10-22');
    });
    it('reads other marketplaces day/month, and lets a number above 12 settle either order', () => {
        expect(shipmentDay('FBA (08/02/2017 15:36) - 1', 'UK')).toBe('2017-02-08');
        expect(shipmentDay('FBA (29/06/2020, 04:07) - 1', 'US')).toBe('2020-06-29');
        expect(shipmentDay('FBA (06/20/2026 02:54)-SWF2', 'DE')).toBe('2026-06-20');
    });
    it('falls back to the stored date, else null, never to today', () => {
        expect(shipmentDay('my shipment', 'US', new Date('2026-10-12T20:27:00Z'))).toBe('2026-10-12');
        expect(shipmentDay('my shipment', 'US')).toBeNull();
        expect(shipmentDay('', 'US')).toBeNull();
    });
});

describe('lineAsin', () => {
    it('uses the SKU\'s ASIN, else an ASIN-shaped FNSKU (stickerless), else unknown', () => {
        expect(lineAsin('GY-IPRF-JDZK', 'X00332DJ3X', asins)).toBe('B09MDWS157');
        expect(lineAsin('unknown', 'B08SVMVWL5', asins)).toBe('B08SVMVWL5');
        expect(lineAsin('unknown', 'X00332DJ3X', asins)).toBe('');
    });
});

describe('open inbound shortages: the Kulture shipments from the report', () => {
    const open = (doc, reimbursements, a = asins) => openInboundShortages(buildInboundShortage(doc, reimbursements), { asinBySku: a });

    it('drops the two shipments Amazon received complete (30 of 30, 100 of 100) and keeps the two real shortages', () => {
        const ids = open(KULTURE, reimb([])).map((s) => s.shipmentId);
        expect(ids).toEqual(['FBA19SRFTYF4', 'FBA19TQ6LMK4']);
    });

    it('real shortages keep their units: 6 (94 of 100) and 3 (197 of 200)', () => {
        const r = open(KULTURE, reimb([]));
        expect(r[0].lines[0]).toMatchObject({ short: 6, open: 6, received: 94, covered: 0, netted: 0 });
        expect(r[1].lines[0]).toMatchObject({ short: 3, open: 3, received: 97 });
    });

    it('a 2-unit Lost_Inbound payment from 11 Sep cannot be for a shipment created on 11 Oct', () => {
        const r = open(KULTURE, reimb([lostInbound('B0FJ8QXT7S', 2, '2026-09-11T10:00:00Z')]));
        expect(r[0].lines[0]).toMatchObject({ open: 6, covered: 0 });
    });

    it('a payment dated after the shipment is credited, oldest shipment first (4 + 3 left after 2)', () => {
        const r = open(KULTURE, reimb([lostInbound('B0FJ8QXT7S', 2, '2026-11-02T10:00:00Z')]));
        expect(r[0].lines[0]).toMatchObject({ short: 6, covered: 2, open: 4 });
        expect(r[1].lines[0]).toMatchObject({ covered: 0, open: 3 });
    });

    it('a payment with no date still counts, as before', () => {
        const r = open(KULTURE, reimb([lostInbound('B0FJ8QXT7S', 2, '')]));
        expect(r[0].lines[0]).toMatchObject({ covered: 2, open: 4 });
    });
});

describe('open inbound shortages: offsetting rules', () => {
    const doc = (itemDetails, name = 'FBA ASDN (10/11/2026 19:59)-X') => ({ country: 'US', createdAt: new Date(), shipmentData: [{ shipmentId: 'S1', shipmentName: name, itemDetails }] });
    const open = (d, a = asins, r = reimb([])) => openInboundShortages(buildInboundShortage(d, r), { asinBySku: a });

    it('extra units of a DIFFERENT product do not offset a shortage', () => {
        const d = doc([line('CC_Kids', 'X1', 50, 47), line('WE-JYSJ-NYZW', 'X2', 50, 100)]);
        const r = open(d);
        expect(r).toHaveLength(1);
        expect(r[0].lines[0]).toMatchObject({ sku: 'CC_Kids', short: 3, open: 3 });
    });

    it('a partly offset line keeps only what is still short, and counts the offset units as received', () => {
        const d = doc([line('WE-JYSJ-NYZW', 'X2', 100, 60), line('WE-JYSJ-NYZW-1', 'B08SVMVWL5', 0, 30)]);
        expect(open(d)[0].lines[0]).toMatchObject({ short: 10, received: 90, netted: 30, open: 10 });
    });

    it('one surplus is used once across several short lines of the same product', () => {
        const d = doc([line('GY-IPRF-JDZK', 'X1', 10, 5), line('1I-MOLQ-FUOY', 'X3', 10, 5), line('unlisted-sku', 'B09MDWS157', 0, 6)]);
        const lines = open(d)[0].lines;
        expect(lines.map((l) => l.open).reduce((a, b) => a + b, 0)).toBe(4); // 10 short - 6 surplus
    });

    it('an unknown product (no ASIN for the SKU, FNSKU not an ASIN) is never offset', () => {
        const d = doc([line('mystery-a', 'X1', 10, 0), line('mystery-b', 'X2', 0, 10)]);
        expect(open(d, new Map())[0].lines[0].open).toBe(10);
    });

    it('without any payment dates the old rule applies: every payment is matched oldest shipment first', () => {
        const inbound = { shipments: [
            { shipmentId: 'NEW', shipmentName: 'x', shipmentDate: '2026-11-01T00:00:00Z', lines: [{ sku: 'a', fnsku: 'F', short: 5, received: 0 }], surplus: [] },
            { shipmentId: 'OLD', shipmentName: 'x', shipmentDate: '2026-10-01T00:00:00Z', lines: [{ sku: 'a', fnsku: 'F', short: 5, received: 0 }], surplus: [] },
        ], reimbursedByFnsku: { F: 6 } };
        const r = openInboundShortages(inbound);
        expect(r.map((s) => [s.shipmentId, s.lines[0].open])).toEqual([['NEW', 4]]);
    });
});

describe('the shortage task uses the same rule (so the page and the tasks agree)', () => {
    it('opens no task for a shipment Amazon received complete, and one for a real shortage', () => {
        const products = PRODUCTS.map((p) => ({ ...p, price: '20.00' }));
        const inbound = { ...buildInboundShortage(KULTURE, reimb([])), reimbursementsRead: true, fetchedAt: new Date(), feeByFnsku: { X00332DJ3X: 0, B0FJ8QXT7S: 3 } };
        const { tasks } = detectInboundShortage({ inboundShortage: inbound, products, now: new Date() });
        expect(tasks.map((t) => t.renderData.shipmentId).sort()).toEqual(['FBA19SRFTYF4', 'FBA19TQ6LMK4']);
        expect(tasks.find((t) => t.renderData.shipmentId === 'FBA19SRFTYF4').renderData).toMatchObject({ units: 6, unitsReceived: 94, unitsSent: 100 });
    });
});
