/**
 * Lost / damaged / disposed reimbursements were always $0.
 *
 * Commit ddfe038 moved the FBA reimbursements and ledger detail reports behind
 * services and deleted the old model imports from Reimbursement.js, but never
 * required the new service functions. Each calculator then threw a
 * ReferenceError inside its own try/catch and returned totalExpectedAmount 0,
 * and the damaged/disposed summary fallbacks never ran either.
 *
 * These tests feed each calculator a small fixture that must produce a
 * positive amount, and guard the file against undefined identifiers.
 */

const fs = require('fs');
const path = require('path');

jest.mock('../../../models/inventory/ShipmentModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/MCP/EconomicsMetricsModel.js', () => ({ findOne: jest.fn(), findLatest: jest.fn() }));
jest.mock('../../../models/MCP/AsinWiseSalesForBigAccountsModel.js', () => ({ find: jest.fn() }));
jest.mock('../../../Services/Calculations/ActualFeesCalculations.js', () => ({ calculateFees: jest.fn() }));
jest.mock('../../../Services/Finance/LedgerSummaryViewService.js', () => ({ getLedgerSummaryViewData: jest.fn() }));
jest.mock('../../../Services/inventory/ProductWiseFBADataService.js', () => ({ getProductWiseFBAData: jest.fn() }));
jest.mock('../../../Services/Finance/FBAReimbursementsService.js', () => ({ getFBAReimbursementsData: jest.fn() }));
jest.mock('../../../Services/Finance/LedgerDetailViewService.js', () => ({ getLedgerDetailRowsByReason: jest.fn() }));

const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const { getLedgerSummaryViewData } = require('../../../Services/Finance/LedgerSummaryViewService.js');
const { getProductWiseFBAData } = require('../../../Services/inventory/ProductWiseFBADataService.js');
const { getFBAReimbursementsData } = require('../../../Services/Finance/FBAReimbursementsService.js');
const { getLedgerDetailRowsByReason } = require('../../../Services/Finance/LedgerDetailViewService.js');
const LEDGER_REASONS = ['6', '7', 'E', 'H', 'K', 'U', 'D'];
const logger = require('../../../utils/Logger.js');

const {
    calculateLostInventoryReimbursement,
    calculateDamagedInventoryReimbursement,
    calculateDisposedInventoryReimbursement,
    clearSellerPricingMemo,
    SELLER_PRICING_FIELDS,
} = require('../../../Services/Calculations/Reimbursement.js');

const USER = '6a40e42712ce56d674f734a0';
const COUNTRY = 'US';
const REGION = 'NA';

// One product at $25 with $5 of FBA fees => $20 reimbursable per unit.
const sellerDoc = {
    User: USER,
    sellerAccount: [{
        country: COUNTRY,
        region: REGION,
        products: [{ asin: 'B0TESTASIN', sku: 'SKU-1', price: '25.00' }],
    }],
};
const fbaData = {
    fbaData: [{ asin: 'B0TESTASIN', fnsku: 'X00TESTFN', sku: 'SKU-1', 'estimated-fee-total': '5.00' }],
};

// Seller.findOne(...).select(fields).lean().exec(): only ASIN, SKU and price are read.
// Behaves like a Mongoose Query, not a Promise: it runs when exec()/then()/catch() is called,
// and running it a second time throws. Loading it without exec() once passed review because
// the fake returned a plain Promise, while the real query failed on every call.
const sellerQuery = (doc) => {
    let executed = false;
    const run = () => {
        if (executed) return Promise.reject(new Error('Query was already executed: Seller.findOne()'));
        executed = true;
        return Promise.resolve(doc);
    };
    const q = {
        select: jest.fn(() => q),
        lean: jest.fn(() => q),
        exec: jest.fn(run),
        then: (resolve, reject) => run().then(resolve, reject),
        catch: (reject) => run().catch(reject),
    };
    return q;
};

beforeEach(() => {
    clearSellerPricingMemo();
    Seller.findOne.mockImplementation(() => sellerQuery(sellerDoc));
    getProductWiseFBAData.mockResolvedValue(fbaData);
});

describe('Reimbursement calculators read their reports through the finance services', () => {
    test('lost: (lost - found - already reimbursed) x (price - fees)', async () => {
        getLedgerSummaryViewData.mockResolvedValue({
            data: [{ date: '09/2026', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', title: 'Widget', lost: '-5', found: '1' }],
        });
        getFBAReimbursementsData.mockResolvedValue({
            data: [
                { asin: 'B0TESTASIN', reason: 'Lost_Warehouse', quantity_reimbursed_total: '1' },
                // Other reasons must not reduce the lost discrepancy.
                { asin: 'B0TESTASIN', reason: 'Damaged_Warehouse', quantity_reimbursed_total: '2' },
            ],
        });

        const result = await calculateLostInventoryReimbursement(USER, COUNTRY, REGION);

        expect(getFBAReimbursementsData).toHaveBeenCalledWith(USER, COUNTRY, REGION);
        expect(result.success).toBe(true);
        expect(result.totalExpectedAmount).toBeGreaterThan(0);
        // 5 lost - 1 found - 1 reimbursed = 3 units x $20
        expect(result.totalLostUnits).toBe(3);
        expect(result.totalExpectedAmount).toBe(60);
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('damaged: unreconciled quantity on reason codes 6/7/E/H/K/U only', async () => {
        getLedgerDetailRowsByReason.mockResolvedValue({
            hasBatch: true,
            rows: [
                { date_and_time: '2026-09-01', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: 'E', reference_id: 'R1', unreconciled_quantity: '2', quantity: '-2' },
                { date_and_time: '2026-09-02', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: '6', reference_id: 'R2', unreconciled_quantity: '1', quantity: '-1' },
                // Duplicate incident: same reference id, asin and fnsku is counted once.
                { date_and_time: '2026-09-02', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: '6', reference_id: 'R2', unreconciled_quantity: '1', quantity: '-1' },
                // Not a damaged reason code.
                { date_and_time: '2026-09-03', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: 'D', reference_id: 'R3', unreconciled_quantity: '9', quantity: '-9' },
            ],
        });

        const result = await calculateDamagedInventoryReimbursement(USER, COUNTRY, REGION);

        expect(getLedgerDetailRowsByReason).toHaveBeenCalledWith(USER, COUNTRY, REGION, LEDGER_REASONS);
        expect(result.success).toBe(true);
        expect(result.totalExpectedAmount).toBeGreaterThan(0);
        expect(result.totalDamagedUnits).toBe(3);
        expect(result.totalExpectedAmount).toBe(60);
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('damaged: falls back to the ledger summary when there is no detail data', async () => {
        getLedgerDetailRowsByReason.mockResolvedValue({ hasBatch: false, rows: [] });
        getLedgerSummaryViewData.mockResolvedValue({
            data: [{ asin: 'B0TESTASIN', fnsku: 'X00TESTFN', damaged: '2' }],
        });

        const result = await calculateDamagedInventoryReimbursement(USER, COUNTRY, REGION);

        expect(result.success).toBe(true);
        expect(result.totalExpectedAmount).toBe(40);
    });

    test('disposed: |quantity| on reason D with an eligible disposition', async () => {
        getLedgerDetailRowsByReason.mockResolvedValue({
            hasBatch: true,
            rows: [
                { date_and_time: '2026-09-01', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: 'D', disposition: 'SELLABLE', reference_id: 'D1', quantity: '-3' },
                { date_and_time: '2026-09-02', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: 'D', disposition: 'EXPIRED', reference_id: 'D2', quantity: '-1' },
                // Ineligible disposition.
                { date_and_time: '2026-09-03', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: 'D', disposition: 'CUSTOMER_DAMAGED', reference_id: 'D3', quantity: '-7' },
                // Not a disposal.
                { date_and_time: '2026-09-04', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: 'E', disposition: 'SELLABLE', reference_id: 'D4', quantity: '-7' },
            ],
        });

        const result = await calculateDisposedInventoryReimbursement(USER, COUNTRY, REGION);

        expect(getLedgerDetailRowsByReason).toHaveBeenCalledWith(USER, COUNTRY, REGION, LEDGER_REASONS);
        expect(result.success).toBe(true);
        expect(result.totalExpectedAmount).toBeGreaterThan(0);
        expect(result.totalDisposedUnits).toBe(4);
        expect(result.totalExpectedAmount).toBe(80);
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('disposed: falls back to the ledger summary when there is no detail data', async () => {
        getLedgerDetailRowsByReason.mockResolvedValue({ hasBatch: false, rows: [] });
        getLedgerSummaryViewData.mockResolvedValue({
            data: [{ asin: 'B0TESTASIN', fnsku: 'X00TESTFN', disposed: '2' }],
        });

        const result = await calculateDisposedInventoryReimbursement(USER, COUNTRY, REGION);

        expect(result.success).toBe(true);
        expect(result.totalExpectedAmount).toBe(40);
    });

    test('a report with no matching rows gives 0 and does not fall back to the summary', async () => {
        getLedgerDetailRowsByReason.mockResolvedValue({ hasBatch: true, rows: [] });
        getLedgerSummaryViewData.mockResolvedValue({
            data: [{ asin: 'B0TESTASIN', fnsku: 'X00TESTFN', damaged: '2', disposed: '2' }],
        });

        const [damaged, disposed] = await Promise.all([
            calculateDamagedInventoryReimbursement(USER, COUNTRY, REGION),
            calculateDisposedInventoryReimbursement(USER, COUNTRY, REGION),
        ]);

        expect(getLedgerSummaryViewData).not.toHaveBeenCalled();
        expect(damaged).toEqual(expect.objectContaining({ success: true, totalExpectedAmount: 0, data: [] }));
        expect(disposed).toEqual(expect.objectContaining({ success: true, totalExpectedAmount: 0, data: [] }));
    });

    test('a failure is logged with the function name and the stack', async () => {
        getLedgerDetailRowsByReason.mockRejectedValue(new Error('boom'));

        const result = await calculateDamagedInventoryReimbursement(USER, COUNTRY, REGION);

        expect(result).toEqual(expect.objectContaining({ success: false, totalExpectedAmount: 0, totalDamagedUnits: 0, data: [] }));
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('calculateDamagedInventoryReimbursement failed'),
            expect.objectContaining({ stack: expect.stringContaining('boom') }),
        );
    });
});

const { findUndefinedIdentifiers } = require('../../helpers/findUndefinedIdentifiers.js');

describe('Reimbursement.js has no undefined identifiers', () => {
    const file = path.join(__dirname, '../../../Services/Calculations/Reimbursement.js');

    test('every referenced identifier is declared, required or a Node global', () => {
        expect(findUndefinedIdentifiers(file)).toEqual([]);
    });

    test('the guard itself catches a missing import', () => {
        const tmp = path.join(require('os').tmpdir(), `reimb-undef-${process.pid}.js`);
        fs.writeFileSync(tmp, 'const a = async () => { try { await getLedgerDetailViewData(1); } catch (e) { return 0; } };\nmodule.exports = { a };\n');
        try {
            expect(findUndefinedIdentifiers(tmp)).toEqual(['getLedgerDetailViewData:1']);
        } finally {
            fs.unlinkSync(tmp);
        }
    });
});

describe('the seller document is read lightly, once per visit', () => {
    const summaryRows = { data: [{ date: '09/2026', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', title: 'Widget', lost: '-5', found: '1', damaged: '2' }] };
    const detailRows = { hasBatch: true, rows: [
        { date_and_time: '2026-09-01', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: 'E', reference_id: 'R1', unreconciled_quantity: '2', quantity: '-2' },
        { date_and_time: '2026-09-01', asin: 'B0TESTASIN', fnsku: 'X00TESTFN', reason: 'D', disposition: 'SELLABLE', reference_id: 'D1', quantity: '-3' },
    ] };

    test('only ASIN, SKU and price of the products, as plain objects', async () => {
        getLedgerSummaryViewData.mockResolvedValue(summaryRows);
        getFBAReimbursementsData.mockResolvedValue({ data: [] });
        await calculateLostInventoryReimbursement(USER, COUNTRY, REGION);
        const query = Seller.findOne.mock.results[0].value;
        expect(query.select).toHaveBeenCalledWith(SELLER_PRICING_FIELDS);
        expect(SELLER_PRICING_FIELDS.split(' ').sort()).toEqual([
            'sellerAccount.country', 'sellerAccount.products.asin', 'sellerAccount.products.price',
            'sellerAccount.products.sku', 'sellerAccount.region',
        ]);
        expect(query.lean).toHaveBeenCalled();
    });

    test('calculations run together share one load', async () => {
        getLedgerSummaryViewData.mockResolvedValue(summaryRows);
        getLedgerDetailRowsByReason.mockResolvedValue(detailRows);
        getFBAReimbursementsData.mockResolvedValue({ data: [] });
        const results = await Promise.all([
            calculateLostInventoryReimbursement(USER, COUNTRY, REGION),
            calculateDamagedInventoryReimbursement(USER, COUNTRY, REGION),
            calculateDisposedInventoryReimbursement(USER, COUNTRY, REGION),
        ]);
        expect(results.map((r) => r.success)).toEqual([true, true, true]);
        expect(Seller.findOne).toHaveBeenCalledTimes(1);
    });
});

describe('shipment discrepancy: own-store fees, only units Amazon has not paid for', () => {
    const ShipmentModel = require('../../../models/inventory/ShipmentModel.js');
    const { calculateShipmentDiscrepancy } = require('../../../Services/Calculations/Reimbursement.js');
    const shipmentsDoc = (shipmentData) => ({ sort: () => ({ lean: async () => ({ shipmentData }) }) });
    const line = (sku, fnsku, shipped, received) => ({ SellerSKU: sku, FulfillmentNetworkSKU: fnsku, QuantityShipped: String(shipped), QuantityReceived: String(received) });

    beforeEach(() => {
        getLedgerSummaryViewData.mockResolvedValue({ data: [] });
        getFBAReimbursementsData.mockResolvedValue({ data: [] });
    });

    test('a US account uses the US fee row, not the higher CA or MX one', async () => {
        // Live case: a $9.99 SKU with US 4.27, CA 12.61, MX 199.32 rows. Keeping the highest
        // fee made price - fees negative and dropped every short shipment.
        getProductWiseFBAData.mockResolvedValue({ fbaData: [
            { sku: 'SKU-1', fnsku: 'X00TESTFN', 'amazon-store': 'MX', currency: 'MXN', 'estimated-fee-total': '199.32' },
            { sku: 'SKU-1', fnsku: 'X00TESTFN', 'amazon-store': 'US', currency: 'USD', 'estimated-fee-total': '5.00' },
            { sku: 'SKU-1', fnsku: 'X00TESTFN', 'amazon-store': 'CA', currency: 'CAD', 'estimated-fee-total': '12.61' },
        ] });
        ShipmentModel.findOne.mockReturnValue(shipmentsDoc([
            { shipmentId: 'FBA1', shipmentName: 'FBA (10/15/2026 18:42)-A', itemDetails: [line('SKU-1', 'X00TESTFN', 10, 7)] },
        ]));

        const result = await calculateShipmentDiscrepancy(USER, COUNTRY, REGION);

        expect(result.success).toBe(true);
        expect(result.data).toHaveLength(1);
        expect(result.data[0]).toEqual(expect.objectContaining({ shipmentId: 'FBA1', discrepancy: 3, estimatedFees: 5, reimbursementAmount: 60 }));
        expect(result.totalReimbursement).toBe(60);
    });

    test('inbound reimbursements are matched to the oldest shipment first and drop paid units', async () => {
        getFBAReimbursementsData.mockResolvedValue({ data: [
            { fnsku: 'X00TESTFN', reason: 'Lost_Inbound', quantity_reimbursed_total: '2' },
            { fnsku: 'X00TESTFN', reason: 'Damaged_Inbound', quantity_reimbursed_total: '1' },
            // Not an inbound reason: does not pay for a shortage.
            { fnsku: 'X00TESTFN', reason: 'Lost_Warehouse', quantity_reimbursed_total: '5' },
        ] });
        ShipmentModel.findOne.mockReturnValue(shipmentsDoc([
            { shipmentId: 'NEW', shipmentName: 'n', shipmentDate: '2026-10-20T00:00:00Z', itemDetails: [line('SKU-1', 'X00TESTFN', 10, 8)] },
            { shipmentId: 'OLD', shipmentName: 'o', shipmentDate: '2026-10-01T00:00:00Z', itemDetails: [line('SKU-1', 'X00TESTFN', 5, 3)] },
        ]));

        const result = await calculateShipmentDiscrepancy(USER, COUNTRY, REGION);

        // 3 units paid: OLD's 2 short units are covered, NEW keeps 2 - 1 = 1 open unit at $20.
        expect(result.data.map((r) => [r.shipmentId, r.discrepancy, r.quantityShipped, r.quantityReceived])).toEqual([['NEW', 1, 10, 8]]);
        expect(result.totalReimbursement).toBe(20);
    });

    test('a shipment Amazon fully paid for is not listed', async () => {
        getFBAReimbursementsData.mockResolvedValue({ data: [{ fnsku: 'X00TESTFN', reason: 'Lost_Inbound', quantity_reimbursed_total: '1' }] });
        ShipmentModel.findOne.mockReturnValue(shipmentsDoc([
            { shipmentId: 'FBA19T7XM039', shipmentName: 'x', itemDetails: [line('SKU-1', 'X00TESTFN', 2, 1)] },
        ]));

        const result = await calculateShipmentDiscrepancy(USER, COUNTRY, REGION);

        expect(result.data).toEqual([]);
        expect(result.totalReimbursement).toBe(0);
    });

    test('the reimbursements report failing still lists every short unit', async () => {
        getFBAReimbursementsData.mockRejectedValue(new Error('down'));
        ShipmentModel.findOne.mockReturnValue(shipmentsDoc([
            { shipmentId: 'FBA1', shipmentName: 'x', itemDetails: [line('SKU-1', 'X00TESTFN', 4, 2)] },
        ]));

        const result = await calculateShipmentDiscrepancy(USER, COUNTRY, REGION);

        expect(result.success).toBe(true);
        expect(result.totalReimbursement).toBe(40);
    });
});
