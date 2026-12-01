/**
 * Tests for the ESF Reports service.
 *
 * The parts most likely to go quietly wrong, and so the parts pinned here:
 *
 *  - SP-API report columns arrive as STRINGS ("0", "", "--", "1,234"). Every
 *    count and total on the page is a sum of those, so a coercion slip shows up
 *    as a plausible-looking wrong number rather than an error.
 *  - The aged-inventory bands are recombined from Amazon's narrower bands. Drop
 *    one and the report under-reports ageing stock — again, silently.
 *  - "Snapshots losing" counts a CONSECUTIVE run from the newest snapshot
 *    backwards. Counting all zero snapshots instead would overstate how long a
 *    listing has been losing the Buy Box.
 *  - A report with no data must come back `available: false` with no numbers,
 *    and one builder throwing must not take the other six down with it.
 */

const mockFindOne = (result) => ({ sort: () => ({ lean: () => Promise.resolve(result) }), select: () => ({ lean: () => Promise.resolve(result) }), lean: () => Promise.resolve(result) });

jest.mock('../../../models/inventory/GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT_Model.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/inventory/GET_FBA_INVENTORY_PLANNING_DATA_Model.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/MCP/BuyBoxDataModel.js', () => ({ find: jest.fn(), distinct: jest.fn() }));
jest.mock('../../../models/user-auth/AccountHistory.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/seller-performance/V2_Seller_Performance_ReportModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/seller-performance/V1_Seller_Performance_Report_Model.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/inventory/StrandedInventoryUIDataItemModel.js', () => ({ countDocuments: jest.fn() }));
jest.mock('../../../Services/inventory/StrandedInventoryUIDataService.js', () => ({ getStrandedInventoryUIData: jest.fn() }));
jest.mock('../../../models/system/TopOpportunitiesModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/inventory/FbaInventoryApiDetailModel.js', () => ({ countDocuments: jest.fn() }));
jest.mock('../../../models/inventory/ProductWiseFBADataItemModel.js', () => ({ countDocuments: jest.fn() }));
jest.mock('../../../models/seller-performance/NumberOfProductReviewsModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/seller-performance/APlusContentModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/seller-performance/APlusPremiumModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/products/CompetitiveOffersModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/products/SuppressedListingsModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/inventory/RemovalOrdersModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/review/ReviewOrderModel.js', () => ({ aggregate: jest.fn(), countDocuments: jest.fn(), findOne: jest.fn() }));
jest.mock('../../../models/user-auth/userModel.js', () => ({
    findById: jest.fn(() => ({ select: () => ({ lean: () => Promise.resolve(null) }) })),
}));
jest.mock('../../../models/MCP/SalesOnlyMetricsModel.js', () => ({ aggregate: jest.fn(), findOne: jest.fn(), distinct: jest.fn() }));
jest.mock('../../../models/amazon-ads/PPCMetricsModel.js', () => ({ aggregate: jest.fn(), findOne: jest.fn() }));
jest.mock('../../../models/finance/DailySkuFinanceModel.js', () => ({ aggregate: jest.fn(), findOne: jest.fn(), distinct: jest.fn() }));
jest.mock('../../../Services/Finance/FinanceDashboardReadService.js', () => ({ getTotals: jest.fn() }));
jest.mock('../../../utils/Logger.js', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const Restock = require('../../../models/inventory/GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT_Model.js');
const Planning = require('../../../models/inventory/GET_FBA_INVENTORY_PLANNING_DATA_Model.js');
const BuyBoxData = require('../../../models/MCP/BuyBoxDataModel.js');
const AccountHistory = require('../../../models/user-auth/AccountHistory.js');
const V2Perf = require('../../../models/seller-performance/V2_Seller_Performance_ReportModel.js');
const V1Perf = require('../../../models/seller-performance/V1_Seller_Performance_Report_Model.js');
const Stranded = require('../../../models/inventory/StrandedInventoryUIDataItemModel.js');
const TopOpps = require('../../../models/system/TopOpportunitiesModel.js');
const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const FbaDetail = require('../../../models/inventory/FbaInventoryApiDetailModel.js');
const FbaFeeItem = require('../../../models/inventory/ProductWiseFBADataItemModel.js');
const Content = require('../../../models/seller-performance/NumberOfProductReviewsModel.js');
const APlus = require('../../../models/seller-performance/APlusContentModel.js');
const APlusPremium = require('../../../models/seller-performance/APlusPremiumModel.js');
const Pricing = require('../../../models/products/CompetitiveOffersModel.js');
const SuppressedListings = require('../../../models/products/SuppressedListingsModel.js');
const RemovalOrders = require('../../../models/inventory/RemovalOrdersModel.js');
const ReviewOrder = require('../../../models/review/ReviewOrderModel.js');
const User = require('../../../models/user-auth/userModel.js');
const SalesOnlyMetrics = require('../../../models/MCP/SalesOnlyMetricsModel.js');
const PPCMetrics = require('../../../models/amazon-ads/PPCMetricsModel.js');
const DailySkuFinance = require('../../../models/finance/DailySkuFinanceModel.js');
const { getTotals: getFinanceTotals } = require('../../../Services/Finance/FinanceDashboardReadService.js');

const {
    getEsfReports,
    getEsfReportRows,
    getEsfReportHistory,
    num,
    pctChange,
    PREVIEW_ROWS,
    MAX_PAGE_ROWS,
} = require('../../../Services/Calculations/EsfReportsService.js');

const USER = '507f1f77bcf86cd799439011';

/** Every collection empty — the baseline each test overrides one piece of. */
const stubEmpty = () => {
    Restock.findOne.mockReturnValue(mockFindOne(null));
    Planning.findOne.mockReturnValue(mockFindOne(null));
    BuyBoxData.find.mockReturnValue({
        sort: () => ({
            limit: () => ({ lean: () => Promise.resolve([]) }),
            select: () => ({ lean: () => Promise.resolve([]) }),
        }),
    });
    // The Buy Box report lists its days with distinct() and then fetches each day. Derive
    // the days from whatever the find() mock returns, so each test only stubs find().
    BuyBoxData.distinct.mockImplementation(async (field, q) => {
        const docs = await BuyBoxData.find(q).sort({ date: -1, createdAt: -1 }).limit(1000).lean();
        return [...new Set((docs || []).map((doc) => doc[field]).filter(Boolean))];
    });
    AccountHistory.findOne.mockReturnValue(mockFindOne(null));
    V2Perf.findOne.mockReturnValue(mockFindOne(null));
    V1Perf.findOne.mockReturnValue(mockFindOne(null));
    Stranded.countDocuments.mockResolvedValue(0);
    require('../../../Services/inventory/StrandedInventoryUIDataService.js').getStrandedInventoryUIData.mockResolvedValue(null);
    TopOpps.findOne.mockReturnValue(mockFindOne(null));
    Seller.findOne.mockReturnValue(mockFindOne(null));
    FbaDetail.countDocuments.mockResolvedValue(0);
    FbaFeeItem.countDocuments.mockResolvedValue(0);
    Content.findOne.mockReturnValue(mockFindOne(null));
    APlus.findOne.mockReturnValue(mockFindOne(null));
    APlusPremium.findOne.mockReturnValue(mockFindOne(null));
    Pricing.findOne.mockReturnValue(mockFindOne(null));
    SuppressedListings.findOne.mockReturnValue(mockFindOne(null));
    RemovalOrders.findOne.mockReturnValue(mockFindOne(null));
    ReviewOrder.aggregate.mockResolvedValue([]);
    ReviewOrder.countDocuments.mockResolvedValue(0);
    ReviewOrder.findOne.mockReturnValue({ sort: () => ({ select: () => ({ lean: () => Promise.resolve(null) }) }) });
    SalesOnlyMetrics.aggregate.mockResolvedValue([]);
    SalesOnlyMetrics.findOne.mockReturnValue(chainOf(null));
    SalesOnlyMetrics.distinct.mockResolvedValue([]);
    PPCMetrics.aggregate.mockResolvedValue([]);
    PPCMetrics.findOne.mockReturnValue(chainOf(null));
    DailySkuFinance.aggregate.mockResolvedValue([]);
    DailySkuFinance.findOne.mockReturnValue(chainOf(null));
    DailySkuFinance.distinct.mockResolvedValue([]);
    // getTotals is null for a window with no DailySkuFinance rows.
    getFinanceTotals.mockResolvedValue(null);
};

/** A query chain where sort/select/limit are optional before lean(). */
const chainOf = (value) => ({ sort: () => chainOf(value), select: () => chainOf(value), limit: () => chainOf(value), lean: () => Promise.resolve(value) });

/** Fake only the clock, so mocked async calls still resolve normally. */
const freezeClockAt = (now) => jest.useFakeTimers({
    now: new Date(now).getTime(),
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'],
});

/** Every YYYY-MM-DD of the month a day falls in. */
const daysOfMonth = (ymd) => {
    const d = new Date(`${ymd}T00:00:00Z`);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return Array.from({ length: last }, (_, i) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), i + 1)).toISOString().slice(0, 10));
};

/**
 * Data held for a month: `live` (DailySkuFinance), `sales` (SalesOnlyMetrics) and `ppc`
 * each name a day of the month they hold in full. The clock is set to 08:30 on the 3rd of
 * the following month — the monthly send — so the report covers exactly that month.
 */
const latestMetricDays = ({ sales = null, ppc = null, live = null }) => {
    const newest = [live, sales, ppc].filter(Boolean).sort().pop();
    if (newest) {
        const d = new Date(`${newest}T00:00:00Z`);
        freezeClockAt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 3, 8, 30)));
    }
    DailySkuFinance.distinct.mockResolvedValue(live ? daysOfMonth(live) : []);
    SalesOnlyMetrics.distinct.mockResolvedValue(sales ? daysOfMonth(sales) : []);
    DailySkuFinance.findOne.mockReturnValue(chainOf(live ? { date: live } : null));
    SalesOnlyMetrics.findOne.mockReturnValue(chainOf(sales ? { date: sales } : null));
    PPCMetrics.findOne.mockReturnValue(chainOf(ppc ? { metricDate: ppc } : null));
};

const byKey = (payload, key) => payload.reports.find((report) => report.key === key);

beforeEach(stubEmpty);
afterEach(() => jest.useRealTimers());

describe('num', () => {
    it('coerces the string forms SP-API reports actually contain', () => {
        expect(num('0')).toBe(0);
        expect(num('42')).toBe(42);
        expect(num('1,234')).toBe(1234);
        expect(num('12.50')).toBe(12.5);
        expect(num('--')).toBe(0);
        expect(num('')).toBe(0);
        expect(num(null)).toBe(0);
        expect(num(undefined)).toBe(0);
    });
});

describe('pctChange', () => {
    it('returns null rather than Infinity when there is no baseline', () => {
        expect(pctChange(100, 0)).toBeNull();
    });

    it('treats zero-from-zero as no change, not as missing', () => {
        expect(pctChange(0, 0)).toBe(0);
    });

    it('computes a signed percentage', () => {
        expect(pctChange(150, 100)).toBe(50);
        expect(pctChange(50, 100)).toBe(-50);
    });
});

describe('getEsfReports', () => {
    it('returns every report type, all unavailable, when no data exists', async () => {
        const payload = await getEsfReports(USER, 'US', 'NA');

        expect(payload.reports).toHaveLength(7);
        expect(payload.counts).toEqual({ total: 7, available: 0 });
        expect(payload.featuredKey).toBeNull();

        for (const report of payload.reports) {
            expect(report.available).toBe(false);
            expect(report.reason).toEqual(expect.any(String));
            // The point of the rule: nothing that reads as a real figure.
            expect(report.insight).toBe('');
            expect(report.summary).toBeUndefined();
        }
    });

    it('does not let one failing report take down the others', async () => {
        Restock.findOne.mockImplementation(() => { throw new Error('collection exploded'); });
        Planning.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-03-01T00:00:00Z'),
            data: [{ asin: 'B1', quantity_to_be_charged_ais_365_plus_days: '10', unfulfillable_quantity: '0' }],
        }));

        const payload = await getEsfReports(USER, 'US', 'NA');

        expect(byKey(payload, 'inventory-restock').available).toBe(false);
        expect(byKey(payload, 'fba-aged-inventory').available).toBe(true);
    });

    describe('inventory restock', () => {
        const withProducts = (products) => Restock.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-04-25T00:00:00Z'),
            Products: products,
        }));

        it('counts urgency from Amazon\'s alert column and totals the reorder value', async () => {
            withProducts([
                { asin: 'B1', merchantSku: 'SKU-1', price: '10.00', recommendedReplenishmentQty: '5', available: '0', alert: 'Urgent - Out of Stock' },
                { asin: 'B2', merchantSku: 'SKU-2', price: '20.00', recommendedReplenishmentQty: '3', available: '12', alert: '' },
                { asin: 'B3', merchantSku: 'SKU-3', price: '5.00', recommendedReplenishmentQty: '0', available: '40', alert: '' },
            ]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'inventory-restock');
            const stat = (label) => report.summary.stats.find((item) => item.label === label).value;

            expect(report.available).toBe(true);
            expect(stat('SKUs tracked')).toBe(3);
            expect(stat('Urgent')).toBe(1);
            expect(stat('Need restock')).toBe(2);   // only rows with a qty > 0
            expect(stat('Out of stock')).toBe(1);
            expect(stat('Est. reorder value')).toBe(5 * 10 + 3 * 20);
            // Singular, because exactly one row is urgent.
            expect(report.insight).toBe('1 SKU urgent, 2 need restock');
        });

        it('converts Amazon\'s days of supply into weeks of cover', async () => {
            withProducts([
                { asin: 'B1', merchantSku: 'SKU-1', price: '10', recommendedReplenishmentQty: '1', available: '5', totalDaysOfSupply: '14' },
            ]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'inventory-restock');
            expect(report.summary.rows[0].weeksOfCover).toBe(2);
        });

        it('blames the empty marketplace, not our sync, when there is no FBA stock', async () => {
            FbaDetail.countDocuments.mockResolvedValue(0);
            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'inventory-restock');

            expect(report.available).toBe(false);
            expect(report.reason).toMatch(/no fba inventory in this marketplace/i);
            expect(report.reason).not.toMatch(/fetched/i);
        });

        it('treats fee-report rows alone as proof of FBA, so one stale sync cannot mislabel a seller', async () => {
            FbaDetail.countDocuments.mockResolvedValue(0);   // this sync has not run
            FbaFeeItem.countDocuments.mockResolvedValue(120); // but this one shows FBA

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'inventory-restock');
            expect(report.reason).toMatch(/not publish this report for every marketplace/i);
            expect(report.reason).not.toMatch(/no fba inventory/i);
        });

        it('says Amazon withheld the report when FBA stock does exist', async () => {
            // The live India case: stock and ageing data present, restock never
            // supplied because Amazon does not publish it for that marketplace.
            FbaDetail.countDocuments.mockResolvedValue(739);
            const report = byKey(await getEsfReports(USER, 'IN', 'EU'), 'inventory-restock');

            expect(report.available).toBe(false);
            expect(report.reason).toMatch(/not publish this report for every marketplace/i);
        });

        it('puts urgent rows first', async () => {
            withProducts([
                { asin: 'B1', merchantSku: 'CALM', price: '10', recommendedReplenishmentQty: '100', available: '50', alert: '' },
                { asin: 'B2', merchantSku: 'URGENT', price: '1', recommendedReplenishmentQty: '1', available: '0', alert: 'Urgent - Out of Stock' },
            ]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'inventory-restock');
            // Ahead of CALM despite CALM having the far larger reorder value.
            expect(report.summary.rows[0].sku).toBe('URGENT');
        });
    });

    describe('FBA aged inventory', () => {
        it('recombines Amazon\'s narrow bands into the reported ones', async () => {
            Planning.findOne.mockReturnValue(mockFindOne({
                createdAt: new Date('2026-02-01T00:00:00Z'),
                data: [{
                    asin: 'B1',
                    quantity_to_be_charged_ais_181_210_days: '1',
                    quantity_to_be_charged_ais_211_240_days: '2',
                    quantity_to_be_charged_ais_241_270_days: '3',
                    quantity_to_be_charged_ais_271_300_days: '4',
                    quantity_to_be_charged_ais_301_330_days: '5',
                    quantity_to_be_charged_ais_331_365_days: '6',
                    quantity_to_be_charged_ais_365_plus_days: '7',
                    unfulfillable_quantity: '8',
                }],
            }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'fba-aged-inventory');
            const stat = (label) => report.summary.stats.find((item) => item.label === label).value;

            expect(stat('181–270 days')).toBe(1 + 2 + 3);
            expect(stat('271–365 days')).toBe(4 + 5 + 6);
            expect(stat('365+ days')).toBe(7);
            expect(stat('Unfulfillable')).toBe(8);
        });

        it('separates "nothing has aged" from "no stock at all"', async () => {
            FbaDetail.countDocuments.mockResolvedValue(500);
            let report = byKey(await getEsfReports(USER, 'US', 'NA'), 'fba-aged-inventory');
            expect(report.reason).toMatch(/aged past 180 days/i);

            FbaDetail.countDocuments.mockResolvedValue(0);
            report = byKey(await getEsfReports(USER, 'US', 'NA'), 'fba-aged-inventory');
            expect(report.reason).toMatch(/nothing ageing/i);
        });

        it('declares the two bands Amazon sends but we never store', async () => {
            Planning.findOne.mockReturnValue(mockFindOne({
                createdAt: new Date('2026-02-01T00:00:00Z'),
                data: [{ asin: 'B1', quantity_to_be_charged_ais_365_plus_days: '1', unfulfillable_quantity: '0' }],
            }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'fba-aged-inventory');
            expect(report.caveats.join(' ')).toMatch(/0–90 and 91–180/);
        });
    });

    describe('buy box', () => {
        /** Newest snapshot first, the order the service reads them in. */
        const snapshots = (percentagesNewestFirst) => BuyBoxData.find.mockReturnValue({
            sort: () => ({
                limit: () => ({
                    lean: () => Promise.resolve(percentagesNewestFirst.map((pct, index) => ({
                        createdAt: new Date(2026, 0, 30 - index),
                        date: `2026-01-${String(30 - index).padStart(2, '0')}`,
                        totalProducts: 2,
                        productsWithBuyBox: pct === 0 ? 1 : 2,
                        productsWithLowBuyBox: 0,
                        asinBuyBoxData: [
                            { childAsin: 'B1', buyBoxPercentage: pct, sessions: 10 },
                            { childAsin: 'B2', buyBoxPercentage: 100, sessions: 5 },
                        ],
                    }))),
                }),
            }),
        });

        it('counts only the consecutive run of losing snapshots', async () => {
            // Lost the last three, held it before that. A naive count of every
            // zero snapshot would say 4.
            snapshots([0, 0, 0, 100, 0]);
            Seller.findOne.mockReturnValue(mockFindOne({
                sellerAccount: [{ region: 'NA', country: 'US', products: [{ asin: 'B1', sku: 'SKU-1', price: '19.99', itemName: 'Thing' }] }],
            }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
            const row = report.summary.rows.find((item) => item.asin === 'B1');

            expect(row.periodsLosing).toBe(3);
            expect(row.sku).toBe('SKU-1');      // joined through the catalogue
            expect(row.ourPrice).toBe(19.99);
        });

        it('counts a day captured twice once, and skips empty days, in the streak', async () => {
            const snap = (date, pct, totalProducts = 2) => ({
                createdAt: new Date(`${date}T12:00:00Z`),
                date,
                totalProducts,
                asinBuyBoxData: [{ childAsin: 'B1', buyBoxPercentage: pct, sessions: 10 }],
            });
            let query;
            BuyBoxData.find.mockImplementation((q) => {
                query = q;
                return {
                    sort: () => ({
                        limit: () => ({
                            lean: () => Promise.resolve([
                                snap('2026-01-30', 0),
                                snap('2026-01-30', 0), // second capture of the same day
                                snap('2026-01-29', 100),
                            ]),
                        }),
                    }),
                };
            });
            Seller.findOne.mockReturnValue(mockFindOne({ sellerAccount: [] }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
            const row = report.summary.rows.find((item) => item.asin === 'B1');

            expect(row.periodsLosing).toBe(1);
            expect(query.totalProducts).toEqual({ $gt: 0 });
        });

        describe('competitor pricing', () => {
            /** A catalogue whose one losing ASIN is listed at 19.99. */
            const catalogue = () => Seller.findOne.mockReturnValue(mockFindOne({
                sellerAccount: [{
                    region: 'NA', country: 'US',
                    products: [{ asin: 'B1', sku: 'SKU-1', price: '19.99', itemName: 'Thing' }],
                }],
            }));

            it('says nothing at all before the first pricing fetch', async () => {
                snapshots([0]);
                catalogue();

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
                const row = report.summary.rows[0];

                // Not null and not zero: an em dash, because "we have not
                // looked" and "there is no competitor" are opposite facts that
                // a blank cell would render identically.
                expect(row.competingSeller).toBe('-');
                expect(row.competingPrice).toBeNull();
                expect(row.priceGap).toBeNull();
                expect(row.pricingFlag).toBe('-');
                // No tile either — "0 priced above" on an unfetched account is
                // a false all-clear.
                expect(report.summary.stats.some((stat) => stat.label === 'Priced above Buy Box')).toBe(false);
                expect(report.caveats.join(' ')).toMatch(/from the next sync onwards/);
            });

            it('reports the Buy Box price, its seller and the gap against our landed price', async () => {
                snapshots([0]);
                catalogue();
                Pricing.findOne.mockReturnValue(mockFindOne({
                    createdAt: new Date('2026-09-20T00:00:00Z'),
                    asinsRequested: 1,
                    items: [{
                        asin: 'B1',
                        currency: 'USD',
                        buyBoxPrice: 17.5,
                        buyBoxSellerId: 'A1COMPETITOR',
                        buyBoxIsFba: true,
                        ourLandedPrice: 22.49,
                        totalOfferCount: 4,
                    }],
                }));

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
                const row = report.summary.rows[0];

                expect(row.competingPrice).toBe(17.5);
                expect(row.competingSeller).toBe('A1COMPETITOR');
                // 22.49 - 17.50, from LANDED prices on both sides. The
                // catalogue's 19.99 list price is deliberately not used here.
                expect(row.priceGap).toBe(4.99);
                expect(row.pricingFlag).toBe('Priced above');
                expect(report.summary.stats.find((stat) => stat.label === 'Priced above Buy Box').value).toBe(1);
                expect(report.summary.stats.find((stat) => stat.label === 'Widest price gap').value).toBe(4.99);
                expect(report.summary.columns.map((column) => column.key))
                    .toEqual(expect.arrayContaining(['competingPrice', 'priceGap', 'pricingFlag', 'competingSeller']));
            });

            it('falls back to the list price only when our own offer is missing, and says so', async () => {
                snapshots([0]);
                catalogue();
                Pricing.findOne.mockReturnValue(mockFindOne({
                    createdAt: new Date('2026-09-20T00:00:00Z'),
                    asinsRequested: 1,
                    // Amazon returned the Buy Box but not our offer.
                    items: [{ asin: 'B1', currency: 'USD', buyBoxPrice: 17.5, ourLandedPrice: null }],
                }));

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');

                expect(report.summary.rows[0].priceGap).toBe(2.49); // 19.99 list - 17.50
                // The fallback is stated, not silently applied: that gap has no
                // delivery in it and can be wrong by the shipping charge.
                expect(report.caveats.join(' ')).toMatch(/catalogue list price, which excludes delivery/);
            });

            it('calls a cheaper listing Priced below, and a matching one Matched', async () => {
                snapshots([0]);
                catalogue();
                Pricing.findOne.mockReturnValue(mockFindOne({
                    createdAt: new Date('2026-09-20T00:00:00Z'),
                    items: [{ asin: 'B1', currency: 'USD', buyBoxPrice: 25, ourLandedPrice: 20 }],
                }));
                let report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
                expect(report.summary.rows[0].pricingFlag).toBe('Priced below');
                expect(report.summary.rows[0].priceGap).toBe(-5);
                // Losing while cheaper is the finding that matters: price is
                // not the reason, so no "priced above" count.
                expect(report.summary.stats.find((stat) => stat.label === 'Priced above Buy Box').value).toBe(0);

                Pricing.findOne.mockReturnValue(mockFindOne({
                    createdAt: new Date('2026-09-20T00:00:00Z'),
                    items: [{ asin: 'B1', currency: 'USD', buyBoxPrice: 20, ourLandedPrice: 20 }],
                }));
                report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
                expect(report.summary.rows[0].pricingFlag).toBe('Matched');
            });

            it('separates "nobody holds the Buy Box" from "we did not look"', async () => {
                snapshots([0]);
                catalogue();
                Pricing.findOne.mockReturnValue(mockFindOne({
                    createdAt: new Date('2026-09-20T00:00:00Z'),
                    // Amazon answered; there is simply no Buy Box holder.
                    items: [{ asin: 'B1', currency: 'USD', buyBoxPrice: null, ourLandedPrice: 20 }],
                }));

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
                expect(report.summary.rows[0].pricingFlag).toBe('No Buy Box holder');
                expect(report.summary.rows[0].priceGap).toBeNull();
            });

            it('keeps the price when Amazon withholds the seller identity', async () => {
                snapshots([0]);
                catalogue();
                Pricing.findOne.mockReturnValue(mockFindOne({
                    createdAt: new Date('2026-09-20T00:00:00Z'),
                    items: [{ asin: 'B1', currency: 'USD', buyBoxPrice: 17.5, buyBoxSellerId: '', ourLandedPrice: 22.49 }],
                }));

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');

                // Half an answer beats none: the gap is what gets actioned.
                expect(report.summary.rows[0].competingSeller).toBe('-');
                expect(report.summary.rows[0].priceGap).toBe(4.99);
                expect(report.caveats.join(' ')).toMatch(/withheld the seller identity/);
            });

            it('reports an ASIN the fetch could not price, without inventing a gap', async () => {
                snapshots([0]);
                catalogue();
                Pricing.findOne.mockReturnValue(mockFindOne({
                    createdAt: new Date('2026-09-20T00:00:00Z'),
                    asinsRequested: 1,
                    items: [{ asin: 'B1', error: 'Amazon returned 404 for this ASIN' }],
                }));

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
                expect(report.summary.rows[0].pricingFlag).toBe('-');
                expect(report.summary.rows[0].priceGap).toBeNull();
            });
        });

        it('stays good-toned when nothing is losing', async () => {
            snapshots([100]);
            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');

            expect(report.tone).toBe('good');
            expect(report.insight).toBe('0 of 2 ASINs losing buy box');
        });

        it('explains an empty table instead of leaving the panel blank', async () => {
            // Nothing losing is the good outcome, but it leaves no rows to list.
            snapshots([100]);
            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');

            expect(report.summary.rows).toEqual([]);
            expect(report.summary.emptyMessage).toMatch(/currently holds the Buy Box/i);
        });
    });

    describe('listings audit', () => {
        it('scores each listing against the content checks and names what is missing', async () => {
            Seller.findOne.mockReturnValue(mockFindOne({
                sellerAccount: [{
                    region: 'NA',
                    country: 'US',
                    products: [
                        { asin: 'B1', sku: 'FULL', itemName: 'Complete', status: 'Active' },
                        { asin: 'B2', sku: 'BARE', itemName: 'Empty', status: 'Active' },
                    ],
                }],
            }));
            Content.findOne.mockReturnValue(mockFindOne({
                createdAt: new Date('2026-09-17T00:00:00Z'),
                Products: [{
                    asin: 'B1',
                    about_product: ['a'],
                    product_description: ['d'],
                    product_photos: ['1', '2', '3', '4', '5'],
                    video_url: ['v'],
                    has_brandstory: true,
                }],
            }));
            APlus.findOne.mockReturnValue(mockFindOne({ ApiContentDetails: [{ Asins: 'B1', status: 'APPROVED' }] }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'listings-audit');
            const rows = Object.fromEntries(report.summary.rows.map((row) => [row.sku, row]));

            expect(rows.FULL.score).toBe('6/6');
            expect(rows.FULL.missing).toBe('-');
            // BARE was never captured by the scrape and has no A+ record, so no
            // check can be judged. It used to score 0/6 with everything "Missing",
            // a finding about our data rather than the listing; now it is
            // "Not available" and stays out of the completion figure.
            expect(rows.BARE.score).toBe('-');
            expect(rows.BARE.missing).toBe('-');
            expect(rows.BARE.video).toBe('Not available');
            expect(rows.BARE.brandStory).toBe('Not available');
            expect(report.summary.stats.find((item) => item.label === 'Completion').value).toBe(100);
            expect(report.caveats.join(' ')).toMatch(/Not available/);
        });

        it('scores real gaps, treats empty bullets/description as not available, and skips inactive listings', async () => {
            Seller.findOne.mockReturnValue(mockFindOne({
                sellerAccount: [{
                    region: 'NA',
                    country: 'US',
                    products: [
                        { asin: 'B1', sku: 'FULL', status: 'Active' },
                        { asin: 'B2', sku: 'GAPS', status: 'Active' },
                        { asin: 'B3', sku: 'OFF', status: 'Inactive' },
                    ],
                }],
            }));
            Content.findOne.mockReturnValue(mockFindOne({
                createdAt: new Date('2026-09-17T00:00:00Z'),
                Products: [
                    { asin: 'B1', about_product: ['a'], product_description: ['d'], product_photos: ['1', '2', '3', '4', '5'], video_url: ['v'], has_brandstory: true },
                    { asin: 'B2', about_product: [], product_description: [], product_photos: ['1'], video_url: [], has_brandstory: false },
                    { asin: 'B3', about_product: [], product_description: [], product_photos: [], video_url: [], has_brandstory: false },
                ],
            }));
            APlus.findOne.mockReturnValue(mockFindOne({ ApiContentDetails: [
                { Asins: 'B1', status: 'APPROVED' },
                { Asins: 'B2', status: 'NOT_AVAILABLE' },
            ] }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'listings-audit');
            const rows = Object.fromEntries(report.summary.rows.map((row) => [row.sku, row]));

            expect(rows.OFF).toBeUndefined();
            expect(report.summary.stats.find((item) => item.label === 'Listings reviewed').value).toBe(2);
            // Images, video, A+ and Brand Story are judged; bullets/description are not.
            expect(rows.GAPS.score).toBe('0/4');
            expect(rows.GAPS.missing).toBe('5+ images, Video, A+ Content, Brand Story');
            expect(rows.GAPS.missing).not.toMatch(/Bullet|Description/);
            // 6 passed of 10 judged checks.
            expect(report.summary.stats.find((item) => item.label === 'Completion').value).toBe(60);
        });

        it('does not score Brand Story in a marketplace where no listing shows one', async () => {
            Seller.findOne.mockReturnValue(mockFindOne({
                sellerAccount: [{ region: 'NA', country: 'US', products: [{ asin: 'B1', sku: 'S', status: 'Active' }] }],
            }));
            Content.findOne.mockReturnValue(mockFindOne({
                createdAt: new Date('2026-09-17T00:00:00Z'),
                Products: [{ asin: 'B1', about_product: ['a'], product_description: ['d'], product_photos: ['1', '2', '3', '4', '5'], video_url: ['v'], has_brandstory: false }],
            }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'listings-audit');
            expect(report.summary.rows[0].brandStory).toBe('Not available');
            expect(report.summary.rows[0].missing).not.toMatch(/Brand Story/);
            expect(report.summary.stats.find((item) => item.label === 'Brand Story').value).toBeNull();
            expect(report.caveats.join(' ')).toMatch(/Brand Registry/);
        });

        it('declares the fields it cannot audit', async () => {
            Seller.findOne.mockReturnValue(mockFindOne({
                sellerAccount: [{ region: 'NA', country: 'US', products: [{ asin: 'B1', sku: 'S', status: 'Active' }] }],
            }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'listings-audit');
            expect(report.caveats.join(' ')).toMatch(/Premium A\+.*Storefront.*language/);
        });
    });

    describe('A+ Premium in the listings audit', () => {
        const oneListing = () => {
            Seller.findOne.mockReturnValue(mockFindOne({
                sellerAccount: [{
                    region: 'NA', country: 'US',
                    products: [{ asin: 'B1', sku: 'S', itemName: 'One', status: 'Active' }],
                }],
            }));
        };

        /** Premium is a separate eligibility tier, so it gets its own column. */
        it('reports Yes for a listing Amazon badges as Premium', async () => {
            oneListing();
            APlusPremium.findOne.mockReturnValue(mockFindOne({
                documents: [{ asin: 'B1', isPremium: true }],
            }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'listings-audit');
            expect(report.summary.rows[0].aPlusPremium).toBe('Yes');
            expect(report.summary.columns.some((column) => column.key === 'aPlusPremium')).toBe(true);
            expect(report.summary.stats.find((stat) => stat.label === 'A+ Premium').value).toBe(1);
        });

        /** Fetched, and genuinely not Premium — a real No. */
        it('reports No for a listing the fetch did not cover', async () => {
            oneListing();
            APlusPremium.findOne.mockReturnValue(mockFindOne({ documents: [] }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'listings-audit');
            expect(report.summary.rows[0].aPlusPremium).toBe('No');
            expect(report.summary.stats.find((stat) => stat.label === 'A+ Premium').value).toBe(0);
        });

        /**
         * The distinction that matters. Before the A+ Content API has ever run
         * there is no answer, and "No" would read as a finding about the
         * listing. An em dash says nothing, which is the honest thing to say.
         */
        it('says nothing at all before the first fetch, rather than No', async () => {
            oneListing();
            APlusPremium.findOne.mockReturnValue(mockFindOne(null));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'listings-audit');
            expect(report.summary.rows[0].aPlusPremium).toBe('-');
            // No count either: reporting zero Premium is the same false claim
            // in another shape.
            expect(report.summary.stats.some((stat) => stat.label === 'A+ Premium')).toBe(false);
            expect(report.caveats.join(' ')).toMatch(/captured from the next/);
        });

        it('drops the not-captured caveat once the fetch has run', async () => {
            oneListing();
            APlusPremium.findOne.mockReturnValue(mockFindOne({ documents: [] }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'listings-audit');
            expect(report.caveats.join(' ')).not.toMatch(/captured from the next/);
            expect(report.caveats.join(' ')).toMatch(/Storefront.*language/);
        });
    });

    describe('review requests', () => {
        /** The newest order the account holds (only used to spot stale ingestion). */
        const newestOrderAt = (iso) => ReviewOrder.findOne.mockReturnValue({
            sort: () => ({ select: () => ({ lean: () => Promise.resolve(iso ? { purchaseDate: new Date(iso) } : null) }) }),
        });
        const autoSend = (on) => User.findById.mockReturnValue({
            select: () => ({ lean: () => Promise.resolve({ reviewRequestAuthStatus: on }) }),
        });
        const DAY = 24 * 60 * 60 * 1000;
        const daysAgo = (d) => new Date(Date.now() - d * DAY).toISOString();
        const stats = (report) => Object.fromEntries(report.summary.stats.map((s) => [s.label, s.value]));
        const matchOfLastRun = () => ReviewOrder.aggregate.mock.calls.at(-1)[0][0].$match;
        const build = async () => byKey(await getEsfReports(USER, 'US', 'NA'), 'review-requests');

        beforeEach(() => {
            newestOrderAt(daysAgo(1));
            autoSend(true);
            ReviewOrder.aggregate.mockResolvedValue([]);
        });

        it('covers a fixed week ending at the latest weekly send, so editions never overlap', async () => {
            await build();
            const [sentClause] = matchOfLastRun().$or;
            const { $gte: start, $lt: end } = sentClause.reviewRequestLastSentAt;

            // Default weekly send is Tuesday 08:00 UTC; the week is the 7 whole days before
            // that Tuesday (Tue-Mon), so the printed dates are exactly what is counted.
            expect(end.getUTCDay()).toBe(2);
            expect(end.toISOString().slice(11)).toBe('00:00:00.000Z');
            expect(end.getTime()).toBeLessThanOrEqual(Date.now());
            expect(end.getTime() - start.getTime()).toBe(7 * DAY);
            // End is exclusive, so next week's start (this end) is not counted twice.
            expect(sentClause.reviewRequestLastSentAt.$lte).toBeUndefined();
        });

        it('counts each order once, in the week its final result became known', async () => {
            await build();
            const clauses = matchOfLastRun().$or;

            // Sent / failed by their own timestamps; never by updatedAt (ingestion moves it)
            // or eligibilityLastCheckedAt (a "no" is re-checked every few days).
            expect(clauses).toEqual([
                { reviewRequestStatus: 'sent', reviewRequestLastSentAt: expect.any(Object) },
                { reviewRequestStatus: 'failed', reviewRequestFailedAt: expect.any(Object) },
                { reviewRequestStatus: 'not_requested', purchaseDate: expect.any(Object) },
            ]);
            // Unsent orders only once their request window has closed (45 days).
            const sentWeek = clauses[0].reviewRequestLastSentAt;
            expect(sentWeek.$gte - clauses[2].purchaseDate.$gte).toBe(45 * DAY);
            expect(sentWeek.$lt - clauses[2].purchaseDate.$lt).toBe(45 * DAY);
        });

        it('builds the funnel from the final results', async () => {
            ReviewOrder.aggregate.mockResolvedValue([{
                sent: 60, alreadyRequested: 4, failed: 2, closedNotAllowed: 28, closedNotSent: 3, closed: 41,
            }]);

            const report = await build();
            const s = stats(report);

            expect(s['Requests sent']).toBe(60);
            expect(s['Already requested']).toBe(4);
            expect(s['Failed']).toBe(2);
            expect(s['Eligible']).toBe(69);           // 60 + 4 + 2 + 3
            expect(s['Orders checked']).toBe(97);     // eligible + 28 Amazon refused
            expect(s['Not eligible']).toBe(28);       // only what Amazon refused
            expect(s['Never checked']).toBe(10);      // 41 closed - 28 - 3, never called "not eligible"
            expect(report.insight).toBe('60 requests sent this week');
            expect(report.tone).toBe('watch');
        });

        it('says so when automatic requests are switched off', async () => {
            autoSend(false);
            const report = await build();

            expect(report.available).toBe(true);
            expect(report.caveats.join(' ')).toMatch(/switched off/);
        });

        it('flags stale order data, and stays quiet when it is recent', async () => {
            newestOrderAt(daysAgo(20));
            expect((await build()).caveats.join(' ')).toMatch(/not been imported yet/);

            newestOrderAt(daysAgo(2));
            expect((await build()).caveats).toEqual([]);
        });

        it('is unavailable only when there is genuinely no order at all', async () => {
            newestOrderAt(null);
            const report = await build();

            expect(report.available).toBe(false);
            expect(report.reason).toMatch(/no orders have been ingested/i);
        });

        it('keeps the insight line grammatical for a single request', async () => {
            ReviewOrder.aggregate.mockResolvedValue([{ sent: 1 }]);
            expect((await build()).insight).toBe('1 request sent this week');
        });
    });

    describe('monthly performance', () => {
        it('reports the complete previous calendar month, even when newer data exists', async () => {
            // Sent on 3 Sep: covers all of August, never a sliver of September.
            latestMetricDays({ live: '2026-08-31' });
            freezeClockAt(new Date('2026-09-03T08:30:00Z'));
            getFinanceTotals.mockResolvedValue({ productSales: 500, units: 50 });

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.available).toBe(true);
            expect(report.date).toBe('August 2026');
            expect(getFinanceTotals.mock.calls[0][0]).toMatchObject({ startDate: '2026-08-01', endDate: '2026-08-31' });
        });

        it('compares with the whole month before, never running into the reported month', async () => {
            // Regression: a 31-day month's "same span" comparison ran 1 Sep + 30 days = 1 Oct.
            latestMetricDays({ sales: '2026-10-31' });
            SalesOnlyMetrics.aggregate.mockResolvedValue([{ totalSales: 100, unitsSold: 10 }]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.date).toBe('October 2026');
            expect(report.summary.headline).toBe('October 2026 against September 2026');
            const ranges = SalesOnlyMetrics.aggregate.mock.calls.map((call) => call[0][0].$match.date);
            expect(ranges[0]).toEqual({ $gte: '2026-10-01', $lte: '2026-10-31' });
            expect(ranges[1]).toEqual({ $gte: '2026-09-01', $lte: '2026-09-30' });
        });

        it('handles February against a 31-day January', async () => {
            latestMetricDays({ live: '2027-02-28' });
            getFinanceTotals.mockResolvedValue({ productSales: 100, units: 1 });

            await getEsfReports(USER, 'US', 'NA');

            expect(getFinanceTotals.mock.calls[0][0]).toMatchObject({ startDate: '2027-02-01', endDate: '2027-02-28' });
            expect(getFinanceTotals.mock.calls[1][0]).toMatchObject({ startDate: '2027-01-01', endDate: '2027-01-31' });
        });

        it('names the days of the month with no sales data yet', async () => {
            latestMetricDays({ live: '2026-08-31' });
            // Amazon has not delivered the last two days.
            DailySkuFinance.distinct.mockResolvedValue(daysOfMonth('2026-08-01').slice(0, 29));
            getFinanceTotals.mockResolvedValue({ productSales: 500, units: 50 });

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.caveats.join(' ')).toMatch(/No sales data yet for Sun 30 Aug and Mon 31 Aug/);
        });

        it('says plainly when an account\'s sales data stopped arriving mid-month', async () => {
            latestMetricDays({ live: '2026-10-31' });
            DailySkuFinance.distinct.mockResolvedValue(daysOfMonth('2026-10-01').slice(0, 12));
            DailySkuFinance.findOne.mockReturnValue(chainOf({ date: '2026-10-12' }));
            getFinanceTotals.mockResolvedValue({ productSales: 500, units: 50 });

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.caveats.join(' ')).toMatch(/SellerQI has no sales data from Tue 13 Oct to Sat 31 Oct, so those 19 days are not included/);
            expect(report.caveats.join(' ')).not.toMatch(/1-3 days late/);
        });

        it('does not call a mid-month day without sales "missing data"', async () => {
            // Seen live: a small seller with no orders on a few October days. Data after
            // those days exists, so they are days with no sales, not data still to come.
            latestMetricDays({ live: '2026-08-31' });
            DailySkuFinance.distinct.mockResolvedValue(daysOfMonth('2026-08-01').filter((d) => d !== '2026-08-12'));
            getFinanceTotals.mockResolvedValue({ productSales: 500, units: 50 });

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.caveats.join(' ')).not.toMatch(/No sales data/);
        });

        it('says nothing about the last days once a later day has arrived', async () => {
            latestMetricDays({ live: '2026-08-31' });
            DailySkuFinance.distinct.mockResolvedValue(daysOfMonth('2026-08-01').slice(0, 29));
            // September data is already in, so 30-31 Aug simply had no sales.
            DailySkuFinance.findOne.mockReturnValue(chainOf({ date: '2026-09-01' }));
            getFinanceTotals.mockResolvedValue({ productSales: 500, units: 50 });

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.caveats.join(' ')).not.toMatch(/No sales data/);
        });

        it('says nothing about missing days when the whole month is in', async () => {
            latestMetricDays({ live: '2026-08-31' });
            getFinanceTotals.mockResolvedValue({ productSales: 500, units: 50 });

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.caveats.join(' ')).not.toMatch(/No sales data/);
        });

        it('is unavailable when no metric day exists at all', async () => {
            latestMetricDays({});
            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.available).toBe(false);
            expect(report.reason).toMatch(/no sales or advertising data has been recorded/i);
        });

        it('calls a dormant marketplace dormant rather than missing', async () => {
            // Seen live: 31 days of metrics, every one of them zero. Reporting
            // that as missing data reads as a sync failure to the client.
            latestMetricDays({ sales: '2026-08-06' });
            SalesOnlyMetrics.aggregate.mockResolvedValue([{ totalSales: 0, unitsSold: 0 }]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(report.available).toBe(false);
            expect(report.reason).toMatch(/dormant/i);
        });

        it('compares the anchor month against the one before it', async () => {
            latestMetricDays({ sales: '2026-08-31', ppc: '2026-08-31' });
            // First call is the current month, second the previous one.
            SalesOnlyMetrics.aggregate
                .mockResolvedValueOnce([{ totalSales: 150, unitsSold: 15 }])
                .mockResolvedValueOnce([{ totalSales: 100, unitsSold: 10 }]);
            PPCMetrics.aggregate
                .mockResolvedValueOnce([{ adSales: 100, adSpend: 40 }])
                .mockResolvedValueOnce([{ adSales: 100, adSpend: 50 }]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');
            const stat = (label) => report.summary.stats.find((item) => item.label === label);

            expect(stat('Total sales').value).toBe(150);
            expect(stat('Total sales').delta).toBe(50);
            expect(stat('ACOS').value).toBe(40);
            expect(stat('ACOS').delta).toBe(-10);
            // Falling ACOS and ad spend are improvements, and must be coloured so.
            expect(stat('ACOS').deltaGoodWhen).toBe('down');
            expect(stat('Ad spend').deltaGoodWhen).toBe('down');
        });

        describe('sales from live finance (DailySkuFinance)', () => {
            const stat = (report, label) => report.summary.stats.find((item) => item.label === label);
            // BuyBox units for windows starting on a given day; none elsewhere
            // (other reports read BuyBoxData too, so match on the window).
            const buyBoxUnits = (unitsByStart) => {
                BuyBoxData.find.mockImplementation((query) => {
                    const units = unitsByStart[query?.date?.$gte];
                    const rows = units === undefined
                        ? []
                        : [{ date: query.date.$gte, asinBuyBoxData: [{ childAsin: 'A1', unitsOrdered: units, sessions: 100 }] }];
                    return {
                        sort: () => ({
                            limit: () => ({ lean: () => Promise.resolve([]) }),
                            select: () => ({ lean: () => Promise.resolve(rows) }),
                        }),
                    };
                });
            };

            it('anchors on and sums DailySkuFinance, not SalesOnlyMetrics', async () => {
                latestMetricDays({ live: '2026-08-31', sales: '2026-03-31' });
                getFinanceTotals
                    .mockResolvedValueOnce({ productSales: 1200.456, units: 60 })
                    .mockResolvedValueOnce({ productSales: 1000, units: 50 });
                // A stale SalesOnlyMetrics month that must be ignored for totals.
                SalesOnlyMetrics.aggregate.mockResolvedValue([{ totalSales: 5 }]);
                PPCMetrics.aggregate
                    .mockResolvedValueOnce([{ adSales: 200, adSpend: 60 }])
                    .mockResolvedValueOnce([{ adSales: 100, adSpend: 50 }]);

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

                expect(report.date).toBe('August 2026');
                expect(getFinanceTotals.mock.calls[0][0]).toMatchObject({ country: 'US', region: 'NA', startDate: '2026-08-01', endDate: '2026-08-31' });
                expect(getFinanceTotals.mock.calls[1][0]).toMatchObject({ startDate: '2026-07-01', endDate: '2026-07-31' });
                expect(stat(report, 'Total sales')).toMatchObject({ value: 1200.46, delta: 20.05 });
                expect(stat(report, 'Organic sales').value).toBe(1000.46);
                // No BuyBox units, so live units stand in.
                expect(stat(report, 'Units sold')).toMatchObject({ value: 60, previous: 50 });
                expect(stat(report, 'TACOS').value).toBe(5);
            });

            it('keeps BuyBox units primary over live units', async () => {
                latestMetricDays({ live: '2026-08-31' });
                getFinanceTotals.mockResolvedValue({ productSales: 1000, units: 60 });
                buyBoxUnits({ '2026-08-01': 40 });

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

                expect(stat(report, 'Units sold')).toMatchObject({ value: 40, previous: 60 });
                expect(stat(report, 'Avg selling price').value).toBe(25);
            });

            it('clamps organic sales at zero when ad sales exceed booked sales', async () => {
                latestMetricDays({ live: '2026-08-31' });
                getFinanceTotals.mockResolvedValue({ productSales: 100, units: 5 });
                PPCMetrics.aggregate.mockResolvedValue([{ adSales: 150, adSpend: 30 }]);

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

                expect(stat(report, 'Organic sales').value).toBe(0);
                expect(report.summary.rows.find((row) => row.metric === 'Organic revenue')).toMatchObject({ current: 0, previous: 0 });
            });

            it('shows sales-derived tiles as not available when no source holds the month', async () => {
                // Anchored by ads alone: no DailySkuFinance and no SalesOnlyMetrics rows.
                latestMetricDays({ ppc: '2026-08-31' });
                PPCMetrics.aggregate
                    .mockResolvedValueOnce([{ adSales: 200, adSpend: 60 }])
                    .mockResolvedValueOnce([{ adSales: 100, adSpend: 50 }]);

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

                expect(report.available).toBe(true);
                for (const label of ['Total sales', 'Organic sales', 'TACOS', 'Avg selling price', 'Units sold']) {
                    expect(stat(report, label)).toMatchObject({ value: null, delta: null });
                }
                for (const metric of ['Total sales', 'Organic revenue', 'Avg selling price']) {
                    expect(report.summary.rows.find((row) => row.metric === metric)).toMatchObject({ current: null, previous: null, change: '-' });
                }
                expect(report.summary.rows.find((row) => row.metric === 'TACOS')).toMatchObject({ current: '-', previous: '-' });
                // Never a fabricated 0 or a negative organic figure.
                const numbers = report.summary.stats.filter((s) => ['Total sales', 'Organic sales'].includes(s.label)).map((s) => s.value);
                expect(numbers).toEqual([null, null]);
                expect(report.caveats.join(' ')).toMatch(/Total sales are not available/);
                expect(stat(report, 'Ad sales').value).toBe(200);
            });

            it('is unavailable, not dormant, with no sales data and no ad sales', async () => {
                latestMetricDays({ ppc: '2026-08-31' });

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

                expect(report.available).toBe(false);
                expect(report.reason).toMatch(/not available/i);
                expect(report.reason).not.toMatch(/dormant/i);
            });

            it('falls back to SalesOnlyMetrics only for a marketplace with no finance rows', async () => {
                latestMetricDays({ sales: '2026-08-31' });
                SalesOnlyMetrics.aggregate.mockResolvedValue([{ totalSales: 300, unitsSold: 3 }]);

                const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

                // DailySkuFinance is asked first and has no days for the month.
                expect(DailySkuFinance.distinct).toHaveBeenCalled();
                expect(stat(report, 'Total sales').value).toBe(300);
            });

            it('reads B2B from SalesOnlyMetrics alongside live sales, and hides it without rows', async () => {
                latestMetricDays({ live: '2026-08-31' });
                getFinanceTotals.mockResolvedValue({ productSales: 1000, units: 100 });
                SalesOnlyMetrics.aggregate.mockResolvedValue([{ totalSales: 1, b2bCapturedDays: 31, b2bReportedDays: 31, b2bUnits: 20, b2bOrderItems: 8, splitTotalUnits: 100 }]);

                let report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');
                expect(stat(report, 'Total sales').value).toBe(1000);
                expect(stat(report, 'B2B units').value).toBe(20);

                SalesOnlyMetrics.aggregate.mockResolvedValue([]);
                report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');
                expect(stat(report, 'B2B units')).toBeUndefined();
                expect(stat(report, 'Regular units')).toBeUndefined();
                expect(report.summary.rows.find((row) => row.metric === 'B2B units')).toBeUndefined();
                expect(report.caveats.join(' ')).toMatch(/split is not available for this marketplace/);
            });
        });

        it('derives ACOS from summed spend and sales, never from averaged daily rates', async () => {
            latestMetricDays({ sales: '2026-08-31', ppc: '2026-08-31' });
            SalesOnlyMetrics.aggregate.mockResolvedValue([{ totalSales: 1000, unitsSold: 10 }]);
            PPCMetrics.aggregate.mockResolvedValue([{ adSales: 200, adSpend: 50 }]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');
            expect(report.summary.stats.find((item) => item.label === 'ACOS').value).toBe(25);
        });
    });

    it('features the most recently generated available report', async () => {
        Restock.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-01-01T00:00:00Z'),
            Products: [{ asin: 'B1', merchantSku: 'S', price: '1', recommendedReplenishmentQty: '1', available: '1' }],
        }));
        Planning.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-06-01T00:00:00Z'),
            data: [{ asin: 'B1', quantity_to_be_charged_ais_365_plus_days: '1', unfulfillable_quantity: '0' }],
        }));

        const payload = await getEsfReports(USER, 'US', 'NA');
        expect(payload.featuredKey).toBe('fba-aged-inventory');
        expect(payload.counts.available).toBe(2);
    });
});

/**
 * Pagination.
 *
 * The card payload carries only the first page, and the total row count travels
 * with it. If those two ever disagree the pager shows the wrong number of pages,
 * so the truncation point is pinned here rather than left to each builder.
 */
describe('Tuesday-to-Monday weeks and app-matching counts', () => {
    const { getStrandedInventoryUIData } = require('../../../Services/inventory/StrandedInventoryUIDataService.js');
    // A Tuesday send: the week reported is Tue 27 Jan - Mon 2 Feb 2026.
    const SEND = new Date('2026-02-03T08:00:00Z');

    beforeEach(() => getStrandedInventoryUIData.mockResolvedValue(null));

    it('reportWeek is the Tuesday-to-Monday week ending the day before the send', () => {
        const { reportWeek } = require('../../../Services/Calculations/EsfReportsService.js');
        const week = reportWeek(SEND);

        expect(week.start.toISOString()).toBe('2026-01-27T00:00:00.000Z');   // Tuesday
        expect(week.lastDay.toISOString()).toBe('2026-02-02T00:00:00.000Z'); // Monday
        expect(week.end.toISOString()).toBe('2026-02-03T00:00:00.000Z');
        // Later in the week (a rebuild or download) it is still the same week.
        expect(reportWeek(new Date('2026-02-06T15:00:00Z')).start.toISOString()).toBe('2026-01-27T00:00:00.000Z');
    });

    it('buy box shows the newest day inside the week and names the days not in yet', async () => {
        let query;
        BuyBoxData.find.mockImplementation((q) => {
            query = q;
            return chainOf([{
                createdAt: new Date('2026-01-31T03:00:00Z'), date: '2026-01-30', totalProducts: 1, productsWithBuyBox: 1,
                asinBuyBoxData: [{ childAsin: 'B1', buyBoxPercentage: 100, sessions: 5 }],
            }]);
        });

        const report = byKey(await getEsfReports(USER, 'US', 'NA', { now: SEND }), 'buybox');

        expect(BuyBoxData.distinct.mock.calls[0][1].date).toEqual({ $lte: '2026-02-02' });   // never a day of the next week
        expect(query.date).toBe('2026-01-30');                // then that day's newest capture
        expect(report.caveats[0]).toMatch(/Winning and losing counts are for Fri 30 Jan, the newest day/);
        expect(report.caveats[0]).toMatch(/Sat 31 Jan, Sun 1 Feb and Mon 2 Feb are not in yet/);
    });

    it('buy box ownership is the session-weighted average over the week\'s days', async () => {
        const day = (date, pctB1, pctB2) => ({
            createdAt: new Date(`${date}T03:00:00Z`), date, totalProducts: 2, productsWithBuyBox: 1,
            asinBuyBoxData: [
                { childAsin: 'B1', buyBoxPercentage: pctB1, sessions: 30 },
                { childAsin: 'B2', buyBoxPercentage: pctB2, sessions: 10 },
            ],
        });
        // Fri, Thu, Wed of the week (newest first) and the Monday before it, which must not count.
        BuyBoxData.find.mockImplementation(() => chainOf([
            day('2026-01-30', 100, 0), day('2026-01-29', 100, 50), day('2026-01-28', 40, 100), day('2026-01-26', 0, 0),
        ]));

        const report = byKey(await getEsfReports(USER, 'US', 'NA', { now: SEND }), 'buybox');
        const stat = (label) => report.summary.stats.find((s) => s.label === label)?.value;

        // (100*30 + 0*10 + 100*30 + 50*10 + 40*30 + 100*10) / 120 = 72.5
        expect(stat('Buy Box ownership')).toBe(72.5);
        expect(stat('Days of the week in report')).toBe(3);
        expect(stat('Losing')).toBe(1);                       // newest day: B2 at 0%
        const b2 = report.summary.rows.find((r) => r.asin === 'B2');
        expect(b2.ownership).toBe(0);
        expect(b2.weekOwnership).toBe(50);                    // (0 + 50 + 100) / 3
        expect(report.caveats[0]).toMatch(/average of Wed 28 Jan – Fri 30 Jan \(3 of the week's 7 days\); Tue 27 Jan, Sat 31 Jan, Sun 1 Feb and Mon 2 Feb are not in yet/);
    });

    it('stranded inventory counts the latest batch the way the dashboard does', async () => {
        Seller.findOne.mockReturnValue(mockFindOne({ sellerAccount: [{ country: 'US', region: 'NA', products: [
            { asin: 'A1', status: 'Active', quantity: 1 },
            { asin: 'A2', status: 'Inactive', quantity: 0 },
        ] }] }));
        getStrandedInventoryUIData.mockResolvedValue({
            createdAt: new Date('2026-02-01T00:00:00Z'),
            // A1 twice, an inactive listing, and one no longer in the catalogue.
            strandedUIData: [[{ asin: 'A1' }, { asin: 'A1' }, { asin: 'A2' }, { asin: 'A3' }]],
        });

        const report = byKey(await getEsfReports(USER, 'US', 'NA', { now: SEND }), 'account-overview');
        const row = report.summary.secondaryTable.rows.find((r) => r.metric === 'Stranded inventory');

        expect(row.status).toBe('1');
        expect(report.date).toBe('27 Jan 2026 – 2 Feb 2026');
    });

    it('stranded inventory older than a week is not counted, as in the app', async () => {
        Seller.findOne.mockReturnValue(mockFindOne({ sellerAccount: [{ country: 'US', region: 'NA', products: [{ asin: 'A1', status: 'Active', quantity: 1 }] }] }));
        getStrandedInventoryUIData.mockResolvedValue({ createdAt: new Date('2026-01-20T00:00:00Z'), strandedUIData: [[{ asin: 'A1' }]] });

        const report = byKey(await getEsfReports(USER, 'US', 'NA', { now: SEND }), 'account-overview');

        expect((report.summary.secondaryTable?.rows || []).find((r) => r.metric === 'Stranded inventory')).toBeUndefined();
    });

    it('restock says how old Amazon\'s report is once it is past the app\'s 7-day limit', async () => {
        Restock.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-01-20T00:00:00Z'),
            Products: [{ asin: 'B1', merchantSku: 'S', price: '1', recommendedReplenishmentQty: '1', available: '1' }],
        }));

        const stale = byKey(await getEsfReports(USER, 'US', 'NA', { now: SEND }), 'inventory-restock');
        expect(stale.caveats.join(' ')).toMatch(/last received on 20 Jan 2026, 14 days before this report/);

        const fresh = byKey(await getEsfReports(USER, 'US', 'NA', { now: new Date('2026-01-22T08:15:00Z') }), 'inventory-restock');
        expect(fresh.caveats).toEqual([]);
    });
});

describe('report row pagination', () => {
    /** N restock products, enough to span several pages. */
    const withManyProducts = (count) => Restock.findOne.mockReturnValue(mockFindOne({
        createdAt: new Date('2026-04-25T00:00:00Z'),
        Products: Array.from({ length: count }, (_, i) => ({
            asin: `B${i}`,
            merchantSku: `SKU-${i}`,
            price: '10',
            // Descending qty so the sort order is deterministic and checkable.
            recommendedReplenishmentQty: String(count - i),
            available: '5',
        })),
    }));

    it('sends only a preview page on the card, but the true total alongside it', async () => {
        withManyProducts(57);
        const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'inventory-restock');

        expect(report.summary.rows).toHaveLength(PREVIEW_ROWS);
        expect(report.summary.totalRows).toBe(57);
        expect(report.pageSize).toBe(PREVIEW_ROWS);
    });

    it('walks the full set page by page without gaps or repeats', async () => {
        withManyProducts(25);

        const seen = [];
        for (let page = 1; page <= 3; page += 1) {
            const result = await getEsfReportRows(USER, 'US', 'NA', 'inventory-restock', { page, limit: 10 });
            expect(result.totalRows).toBe(25);
            expect(result.totalPages).toBe(3);
            seen.push(...result.rows.map((row) => row.sku));
        }

        expect(seen).toHaveLength(25);
        expect(new Set(seen).size).toBe(25);   // every row exactly once
    });

    it('page 1 of the paged endpoint matches what the card already showed', async () => {
        withManyProducts(30);
        const card = byKey(await getEsfReports(USER, 'US', 'NA'), 'inventory-restock');
        const paged = await getEsfReportRows(USER, 'US', 'NA', 'inventory-restock', { page: 1, limit: PREVIEW_ROWS });

        expect(paged.rows).toEqual(card.summary.rows);
    });

    it('clamps a page beyond the end instead of returning nothing', async () => {
        withManyProducts(12);
        const result = await getEsfReportRows(USER, 'US', 'NA', 'inventory-restock', { page: 999, limit: 10 });

        expect(result.page).toBe(2);
        expect(result.rows).toHaveLength(2);
    });

    it('clamps a hostile limit so one request cannot dump the catalogue', async () => {
        withManyProducts(500);
        const result = await getEsfReportRows(USER, 'US', 'NA', 'inventory-restock', { page: 1, limit: 100000 });

        expect(result.pageSize).toBe(MAX_PAGE_ROWS);
        expect(result.rows).toHaveLength(MAX_PAGE_ROWS);
    });

    it('survives junk page and limit values', async () => {
        withManyProducts(15);
        const result = await getEsfReportRows(USER, 'US', 'NA', 'inventory-restock', { page: 'abc', limit: -5 });

        expect(result.page).toBe(1);
        expect(result.rows.length).toBeGreaterThan(0);
    });

    it('returns null for a report key that does not exist', async () => {
        expect(await getEsfReportRows(USER, 'US', 'NA', 'not-a-report', {})).toBeNull();
    });

    it('reports unavailability rather than an empty page when the report has no data', async () => {
        const result = await getEsfReportRows(USER, 'US', 'NA', 'inventory-restock', { page: 1 });

        expect(result.available).toBe(false);
        expect(result.rows).toEqual([]);
        expect(result.reason).toEqual(expect.any(String));
    });
});

/**
 * Highlights are the bullets on the document preview. They are prose built from
 * real figures, so the risk is a sentence that contradicts the table beside it.
 */
describe('document highlights', () => {
    it('states the good outcome when no ASIN is losing the Buy Box', async () => {
        BuyBoxData.find.mockReturnValue({
            sort: () => ({
                limit: () => ({
                    lean: () => Promise.resolve([{
                        createdAt: new Date('2026-01-30'),
                        date: '2026-01-30',
                        totalProducts: 4,
                        productsWithBuyBox: 4,
                        productsWithLowBuyBox: 0,
                        asinBuyBoxData: [{ childAsin: 'B1', buyBoxPercentage: 100, sessions: 1 }],
                    }]),
                }),
            }),
        });

        const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
        const texts = report.highlights.map((h) => h.text).join(' ');

        expect(texts).toMatch(/All 4 tracked ASINs held the Buy Box/);
        // A healthy report must not carry a red flag bullet.
        expect(report.highlights.some((h) => h.tone === 'watch')).toBe(false);
    });

    /**
     * The inverse of what this once asserted, and the reason it changed.
     *
     * Seven reports used to end on a blue "fill" bullet - "[Account manager
     * commentary for this cycle]", "[Purchase orders raised this cycle]" - and
     * nothing in the portal ever let anyone write that copy. The brackets reached
     * clients verbatim in an emailed PDF, under a legend explaining how to fill
     * them in. Every render site now drops the tone, but a template that is only
     * ever suppressed is one forgotten filter away from going out again.
     *
     * So: no builder emits one. Asserted across EVERY report rather than the one
     * that happened to be checked before, because the next placeholder will be
     * added to whichever report is being worked on that day.
     */
    it('emits no fill-in placeholder, in any report', async () => {
        Restock.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-04-25T00:00:00Z'),
            Products: [{ asin: 'B1', merchantSku: 'S1', price: '10', recommendedReplenishmentQty: '4', available: '2' }],
        }));

        const { reports } = await getEsfReports(USER, 'US', 'NA');
        const offenders = reports
            .filter((r) => (r.highlights || []).some((h) => h.tone === 'fill'))
            .map((r) => r.key);

        expect(offenders).toEqual([]);
    });

    it('leaves no bracketed template text in any highlight', () => {
        // The tone is one way to spot a placeholder; the brackets are the other,
        // and they survive a copy-paste that forgets the tone.
        const source = require('fs').readFileSync(
            require('path').join(__dirname, '../../../Services/Calculations/EsfReportsService.js'),
            'utf8',
        );
        const emitted = source.match(/highlight\(\s*'\[[A-Z][^']*\]'/g) || [];

        expect(emitted).toEqual([]);
    });
});

/**
 * Report history.
 *
 * An "edition" is a captured snapshot, not a published document — nothing
 * stores publications. The risks pinned here: claiming editions exist when the
 * collection is empty, and the buy box losing-streak counter, which must count
 * a CONSECUTIVE run and reset the moment an ASIN wins the box back.
 */
describe('getEsfReportHistory', () => {
    const buyBoxSnapshots = (perSnapshotLosingAsins) => BuyBoxData.find.mockReturnValue({
        sort: () => ({
            limit: () => ({
                lean: () => Promise.resolve(perSnapshotLosingAsins.map((losing, i) => ({
                    createdAt: new Date(Date.UTC(2026, 0, 30 - i)),
                    date: `2026-01-${String(30 - i).padStart(2, '0')}`,
                    totalProducts: 3,
                    asinBuyBoxData: ['A', 'B', 'C'].map((asin) => ({
                        childAsin: asin,
                        buyBoxPercentage: losing.includes(asin) ? 0 : 100,
                        sessions: 1,
                    })),
                }))),
            }),
        }),
    });

    it('groups monthly performance by month from live finance, falling back per month', async () => {
        DailySkuFinance.aggregate.mockResolvedValue([
            { _id: '2026-09', sales: 900, units: 30, days: 30 },
            { _id: '2026-08', sales: 1000, units: 40, days: 31 },
        ]);
        // July has no finance rows; August's SalesOnlyMetrics row must lose to live.
        SalesOnlyMetrics.aggregate.mockResolvedValue([
            { _id: '2026-08', sales: 5, units: 0, days: 31 },
            { _id: '2026-07', sales: 800, units: 0, days: 31 },
        ]);

        const history = await getEsfReportHistory(USER, 'US', 'NA', 'monthly-performance');

        const pipeline = DailySkuFinance.aggregate.mock.calls[0][0];
        expect(pipeline[1].$group._id).toEqual({ $substr: ['$date', 0, 7] });
        expect(pipeline[1].$group.sales).toEqual({ $sum: { $ifNull: ['$productSales', 0] } });
        expect(pipeline).toContainEqual({ $limit: 40 });
        expect(history.available).toBe(true);
        expect(history.editions.map((e) => e.iso)).toEqual(['2026-09-01', '2026-08-01', '2026-07-01']);
        expect(history.editions[0].summary).toBe('September 2026: 900 sales over 30 days, down 10%');
        expect(history.editions[1].summary).toBe('August 2026: 1000 sales over 31 days, up 25%');
        expect(history.stats).toEqual([
            { label: 'Latest month sales', value: 900, format: 'currency' },
            { label: 'Units', value: 30 },
            { label: 'Months on file', value: 3 },
        ]);
    });

    it('returns null for a key that is not one of our reports', async () => {
        expect(await getEsfReportHistory(USER, 'US', 'NA', 'not-a-report')).toBeNull();
    });

    it('reports no editions rather than inventing them', async () => {
        const history = await getEsfReportHistory(USER, 'US', 'NA', 'buybox');

        expect(history.available).toBe(false);
        expect(history.editions).toEqual([]);
        expect(history.totalEditions).toBe(0);
        expect(history.reason).toMatch(/no editions/i);
    });

    it('turns each snapshot into an edition, newest first', async () => {
        buyBoxSnapshots([['A'], [], ['A', 'B']]);

        const history = await getEsfReportHistory(USER, 'US', 'NA', 'buybox');

        expect(history.available).toBe(true);
        expect(history.name).toBe('Weekly Buybox Report');
        expect(history.totalEditions).toBe(3);
        expect(history.editions[0].summary).toBe('1 of 3 ASINs losing buy box');
        expect(history.editions[1].summary).toBe('0 of 3 ASINs losing buy box');
        expect(history.editions[1].tone).toBe('good');
        expect(history.editions[2].tone).toBe('watch');
        // Newest first, so the dates descend.
        expect(history.editions[0].iso > history.editions[2].iso).toBe(true);
    });

    it('counts the longest CONSECUTIVE losing run, not the total', async () => {
        // A loses in the newest three, wins in the fourth, loses again in the
        // fifth. A naive total would say 4; the run is 3.
        buyBoxSnapshots([['A'], ['A'], ['A'], [], ['A']]);

        const history = await getEsfReportHistory(USER, 'US', 'NA', 'buybox');
        const streak = history.stats.find((s) => s.label === 'Longest losing run');

        expect(streak.value).toBe(3);
    });

    it('says an edition is a capture, not a publication', async () => {
        buyBoxSnapshots([[]]);
        const history = await getEsfReportHistory(USER, 'US', 'NA', 'buybox');

        expect(history.capturedNote).toMatch(/capture of your account data/i);
        expect(history.editions[0].capturedAt).toEqual(expect.any(String));
    });

    it('builds account overview editions from the weekly history array', async () => {
        AccountHistory.findOne.mockReturnValue(mockFindOne({
            accountHistory: [
                { Date: new Date('2026-08-01'), HealthScore: '70', TotalProducts: 10, ProductsWithIssues: 4, TotalNumberOfIssues: 9 },
                { Date: new Date('2026-08-08'), HealthScore: '80', TotalProducts: 10, ProductsWithIssues: 2, TotalNumberOfIssues: 5 },
            ],
        }));

        const history = await getEsfReportHistory(USER, 'US', 'NA', 'account-overview');

        expect(history.totalEditions).toBe(2);
        // Newest first, and the delta compares it against the week before.
        expect(history.editions[0].date).toBe('8 Aug 2026');
        expect(history.stats.find((s) => s.label === 'Health score').delta).toBe(10);
        expect(history.stats.find((s) => s.label === 'Open issues').delta).toBe(-4);
    });

    it('degrades to unavailable when a history builder throws', async () => {
        BuyBoxData.find.mockImplementation(() => { throw new Error('collection exploded'); });

        const history = await getEsfReportHistory(USER, 'US', 'NA', 'buybox');
        expect(history.available).toBe(false);
    });
});

/* -------------------------------------------------------------------------
 * The spec items added from the API feasibility check. Each source below can
 * be absent (never fetched), present-but-unusable, or read — and the reports
 * must say which, because "0" means something different in each case.
 * ---------------------------------------------------------------------- */
describe('feasibility-check additions', () => {
    const catalogue = (products, country = 'US', region = 'NA') => Seller.findOne.mockReturnValue(mockFindOne({
        sellerAccount: [{ country, region, products }],
    }));
    const healthRow = (report, prefix) => report.summary.secondaryTable?.rows.find((row) => row.metric.startsWith(prefix));
    const statOf = (report, label) => report.summary.stats.find((item) => item.label === label);

    describe('account health from the V2 report', () => {
        const extended = {
            ahrScore: 250,
            orderWithDefectsStatus: 'GOOD',
            CancellationRate: 'GOOD',
            validTrackingRateStatus: 'AT RISK',
            lateShipmentRateStatus: 'GOOD',
            listingPolicyViolations: 'GOOD',
            orderDefectRatePct: 0.24,
            cancellationRatePct: 1.1,
            validTrackingRatePct: 93.5,
            lateShipmentRatePct: 2,
            unitOnTimeDeliveryRateStatus: 'GOOD',
            unitOnTimeDeliveryRatePct: 97.2,
            chargebackCount: 2,
            odrWindowFrom: '2026-07-01',
            odrWindowTo: '2026-09-28',
            trackedShipmentCount: 200,
            validTrackingCount: 187,
            policyMetrics: [
                { key: 'listingPolicyViolations', status: 'GOOD', count: 0 },
                { key: 'receivedIntellectualPropertyComplaints', status: 'GOOD', count: 0 },
                { key: 'suspectedIntellectualPropertyViolations', status: 'GOOD', count: 0 },
                { key: 'productAuthenticityCustomerComplaints', status: 'AT RISK', count: 1 },
                { key: 'productConditionCustomerComplaints', status: 'GOOD', count: 0 },
                { key: 'productSafetyCustomerComplaints', status: 'GOOD', count: 0 },
                { key: 'documentRequests', status: 'GOOD', count: 0 },
                { key: 'someFutureViolations', status: 'GOOD', count: 3 },
            ],
        };

        it('carries the rate beside the status, and Amazon\'s verdict decides the action', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active', quantity: 1 }]);
            V2Perf.findOne.mockReturnValue(mockFindOne(extended));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'account-overview');

            expect(healthRow(report, 'Order Defect Rate')).toMatchObject({ status: 'Good (0.24%)', target: 'Under 1%', action: 'None' });
            expect(healthRow(report, 'Valid Tracking Rate')).toMatchObject({ status: 'At risk (93.5%)', action: 'Review in Seller Central' });
            // Unit-based OTDR wins where Amazon publishes it.
            expect(healthRow(report, 'On-Time Delivery Rate (units)')).toMatchObject({ status: 'Good (97.2%)', target: 'Over 90%' });
        });

        it('reports chargebacks over their window, and missing tracking as a count of shipments', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active', quantity: 1 }]);
            V2Perf.findOne.mockReturnValue(mockFindOne(extended));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'account-overview');

            expect(healthRow(report, 'Chargebacks')).toMatchObject({ status: '2', action: 'Review in Seller Central' });
            expect(healthRow(report, 'Chargebacks').metric).toMatch(/1 Jul 2026 to 28 Sept 2026/);
            // 200 - 187, and flagged because Amazon flags the rate itself.
            expect(healthRow(report, 'Shipments without valid tracking')).toMatchObject({ status: '13 of 200', action: 'Add tracking in Seller Central' });
        });

        it('always shows IP and customer complaints, and the rest only when they carry something', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active', quantity: 1 }]);
            V2Perf.findOne.mockReturnValue(mockFindOne(extended));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'account-overview');

            expect(healthRow(report, 'IP complaints received')).toMatchObject({ status: 'Good (0)', action: 'None' });
            expect(healthRow(report, 'Suspected IP violations')).toBeDefined();
            expect(healthRow(report, 'Product authenticity complaints')).toMatchObject({ status: 'At risk (1)', action: 'Review in Seller Central' });
            expect(healthRow(report, 'Product condition complaints')).toBeDefined();
            expect(healthRow(report, 'Product safety complaints')).toBeDefined();
            // A zero on a metric outside the named five is not worth a row...
            expect(healthRow(report, 'Document requests')).toBeUndefined();
            // ...but a metric we have no label for still arrives when it counts.
            expect(healthRow(report, 'Some future violations')).toMatchObject({ status: 'Good (3)' });
            // Listing policy keeps a single row, now with its count.
            expect(report.summary.secondaryTable.rows.filter((row) => row.metric === 'Listing policy violations')).toHaveLength(1);
        });

        it('says an older snapshot has statuses only, rather than showing blank figures', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active', quantity: 1 }]);
            V2Perf.findOne.mockReturnValue(mockFindOne({ orderWithDefectsStatus: 'GOOD', lateShipmentRateStatus: 'GOOD' }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'account-overview');

            expect(healthRow(report, 'Order Defect Rate').status).toBe('Good');
            expect(healthRow(report, 'Chargebacks')).toBeUndefined();
            expect(report.caveats.join(' ')).toMatch(/status only in this edition/);
        });

        it('says when Amazon published no On-Time Delivery Rate for the marketplace', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active', quantity: 1 }], 'UK', 'EU');
            V2Perf.findOne.mockReturnValue(mockFindOne({ ...extended, unitOnTimeDeliveryRateStatus: '', unitOnTimeDeliveryRatePct: null }));

            const report = byKey(await getEsfReports(USER, 'UK', 'EU'), 'account-overview');

            expect(healthRow(report, 'On-Time Delivery')).toBeUndefined();
            expect(report.caveats.join(' ')).toMatch(/US only/);
        });

        it('names the items that have no Amazon API at all', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active', quantity: 1 }]);
            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'account-overview');
            expect(report.caveats.join(' ')).toMatch(/Fair Pricing violations, Voice of Customer, open cases, pending buyer messages and Seller Central case IDs have no Amazon API/);
        });
    });

    describe('product compliance (EU GPSR)', () => {
        const gpsrIssue = { code: '99300', attributeNames: ['gpsr_manufacturer_reference'], categories: ['MISSING_ATTRIBUTE'], enforcementActions: [], isSuppression: false };
        const otherIssue = { code: '8541', attributeNames: ['item_name'], categories: ['INVALID_ATTRIBUTE'], enforcementActions: [], isSuppression: false };

        it('counts listings carrying a GPSR issue in an EU marketplace', async () => {
            catalogue([
                { asin: 'B1', sku: 'S1', status: 'Active', listingIssues: [gpsrIssue] },
                { asin: 'B2', sku: 'S2', status: 'Active', listingIssues: [otherIssue] },
                { asin: 'B3', sku: 'S3', status: 'Active', listingIssues: [] },
            ], 'DE', 'EU');

            const report = byKey(await getEsfReports(USER, 'DE', 'EU'), 'account-overview');

            expect(healthRow(report, 'Product compliance')).toMatchObject({ status: '1 of 3 listings', action: 'Supply the missing product safety details' });
            expect(report.highlights.some((h) => /GPSR/.test(h.text))).toBe(true);
        });

        it('gives no all-clear before any listing issue has been captured', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active' }], 'DE', 'EU');
            const report = byKey(await getEsfReports(USER, 'DE', 'EU'), 'account-overview');

            expect(healthRow(report, 'Product compliance')).toBeUndefined();
            expect(report.caveats.join(' ')).toMatch(/GPSR\) is read from the listing issues/);
        });

        it('does not apply GPSR outside the EU', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active', listingIssues: [gpsrIssue] }]);
            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'account-overview');
            expect(healthRow(report, 'Product compliance')).toBeUndefined();
        });
    });

    describe('suppressed listings', () => {
        const buyBoxSnapshot = () => BuyBoxData.find.mockReturnValue({
            sort: () => ({
                limit: () => ({
                    lean: () => Promise.resolve([{
                        createdAt: new Date('2026-09-20T00:00:00Z'),
                        date: '2026-09-20',
                        totalProducts: 1,
                        productsWithBuyBox: 1,
                        asinBuyBoxData: [{ childAsin: 'B1', buyBoxPercentage: 100, sessions: 1 }],
                    }]),
                }),
            }),
        });
        const report = (items, extra = {}) => SuppressedListings.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-09-27T00:00:00Z'),
            items,
            suppressedCount: items.filter((item) => !item.isAtRisk).length,
            atRiskCount: items.filter((item) => item.isAtRisk).length,
            unreadable: false,
            ...extra,
        }));

        it('shows no Suppressed tile before either source has reported', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active' }]);
            buyBoxSnapshot();
            const payload = await getEsfReports(USER, 'US', 'NA');

            expect(statOf(byKey(payload, 'account-overview'), 'Suppressed')).toBeUndefined();
            expect(statOf(byKey(payload, 'buybox'), 'Suppressed listings')).toBeUndefined();
        });

        it('counts the same listings on both reports, with the at-risk ones kept out', async () => {
            catalogue([
                { asin: 'B1', sku: 'S1', status: 'Active', itemName: 'One', listingIssues: [{ message: 'Missing image', enforcementActions: ['SEARCH_SUPPRESSED'], isSuppression: true, exemptionStatus: '' }] },
                { asin: 'B2', sku: 'S2', status: 'Active', itemName: 'Two' },
            ]);
            buyBoxSnapshot();
            report([
                // Also suppressed per its listing issues: counted once, with the richer row.
                { sku: 'S1', asin: 'B1', status: 'Search Suppressed', reason: 'Missing image', isAtRisk: false },
                { sku: 'S2', asin: 'B2', status: 'Blocked', reason: 'Price alert', isAtRisk: false },
                { sku: 'S3', asin: 'B3', status: 'At Risk', reason: 'Low quality', isAtRisk: true },
            ]);

            const payload = await getEsfReports(USER, 'US', 'NA');
            const overview = byKey(payload, 'account-overview');
            const buybox = byKey(payload, 'buybox');

            expect(statOf(overview, 'Suppressed').value).toBe(2);
            expect(statOf(buybox, 'Suppressed listings').value).toBe(2);
            const rows = buybox.summary.secondaryTable.rows;
            expect(rows.find((row) => row.sku === 'S1').enforcement).toBe('SEARCH_SUPPRESSED');
            // The report has no exemption status: unknown, never "No".
            expect(rows.find((row) => row.sku === 'S2')).toMatchObject({ enforcement: 'Blocked', exempt: '-', productName: 'Two' });
            expect(buybox.highlights.some((h) => /at risk of suppression/.test(h.text))).toBe(true);
            expect(buybox.caveats.join(' ')).toMatch(/Suppressed Listings Report, read on 27 Sept 2026/);
        });

        it('treats an empty report as a real all-clear', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active' }]);
            buyBoxSnapshot();
            report([]);

            const overview = byKey(await getEsfReports(USER, 'US', 'NA'), 'account-overview');
            expect(statOf(overview, 'Suppressed')).toMatchObject({ value: 0, tone: 'good' });
        });

        it('never reads an unreadable report as zero suppressed', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active' }]);
            buyBoxSnapshot();
            report([], { unreadable: true });

            const payload = await getEsfReports(USER, 'US', 'NA');
            expect(statOf(byKey(payload, 'account-overview'), 'Suppressed')).toBeUndefined();
            expect(byKey(payload, 'buybox').caveats.join(' ')).toMatch(/could not be read/);
        });

        it('counts rows past the storage cap in the total', async () => {
            catalogue([{ asin: 'B1', sku: 'S1', status: 'Active' }]);
            buyBoxSnapshot();
            report([{ sku: 'S9', asin: 'B9', status: 'Blocked', isAtRisk: false }], { suppressedCount: 6000 });

            const buybox = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
            expect(statOf(buybox, 'Suppressed listings').value).toBe(6000);
            expect(buybox.summary.secondaryTable.totalRows).toBe(6000);
        });

        it('says Case IDs have no API', async () => {
            buyBoxSnapshot();
            const buybox = byKey(await getEsfReports(USER, 'US', 'NA'), 'buybox');
            expect(buybox.caveats.join(' ')).toMatch(/Case IDs .* no case API/);
        });
    });

    describe('pending removals', () => {
        const planning = () => Planning.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-09-01T00:00:00Z'),
            data: [{ asin: 'B1', quantity_to_be_charged_ais_365_plus_days: '40' }],
        }));

        it('shows open removal orders as their own table', async () => {
            planning();
            RemovalOrders.findOne.mockReturnValue(mockFindOne({
                createdAt: new Date('2026-09-27T00:00:00Z'),
                windowStart: new Date('2026-04-01T00:00:00Z'),
                windowEnd: new Date('2026-09-27T00:00:00Z'),
                pendingOrderCount: 1,
                pendingUnits: 15,
                lines: [
                    { orderId: 'R1', sku: 'S1', orderType: 'Return', orderStatus: 'Pending', requestedQuantity: 20, pendingQuantity: 15, isPending: true, requestDate: '2026-09-10T00:00:00Z' },
                    { orderId: 'R0', sku: 'S2', orderType: 'Disposal', orderStatus: 'Completed', requestedQuantity: 5, pendingQuantity: 0, isPending: false },
                ],
            }));

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'fba-aged-inventory');

            expect(statOf(report, 'Pending removal orders').value).toBe(1);
            expect(statOf(report, 'Units pending removal').value).toBe(15);
            expect(report.summary.secondaryTable.rows).toHaveLength(1);
            expect(report.summary.secondaryTable.rows[0]).toMatchObject({ orderId: 'R1', pendingQuantity: 15, requestDate: '10 Sept 2026' });
            expect(report.highlights.some((h) => /already on their way out/.test(h.text))).toBe(true);
        });

        it('says "next sync" before the first fetch rather than showing 0 pending', async () => {
            planning();
            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'fba-aged-inventory');

            expect(statOf(report, 'Pending removal orders')).toBeUndefined();
            expect(report.caveats.join(' ')).toMatch(/removal order report from the next sync/);
        });

        it('leaves the recommended action to the account manager', async () => {
            planning();
            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'fba-aged-inventory');
            expect(report.caveats.join(' ')).toMatch(/outlet, coupon or liquidation/);
        });
    });

    describe('regular vs B2B split', () => {
        it('splits units from the same daily source, and compares like with like', async () => {
            latestMetricDays({ sales: '2026-08-31' });
            SalesOnlyMetrics.aggregate
                .mockResolvedValueOnce([{ totalSales: 1000, b2bCapturedDays: 31, b2bReportedDays: 31, b2bUnits: 20, b2bOrderItems: 8, splitTotalUnits: 100 }])
                .mockResolvedValueOnce([{ totalSales: 800, b2bCapturedDays: 31, b2bReportedDays: 31, b2bUnits: 10, b2bOrderItems: 4, splitTotalUnits: 90 }]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(statOf(report, 'B2B units')).toMatchObject({ value: 20, delta: 100 });
            expect(statOf(report, 'Regular units')).toMatchObject({ value: 80, delta: 0 });
            expect(statOf(report, 'B2B share of units').value).toBe(20);
            expect(report.summary.rows.find((row) => row.metric === 'B2B order items')).toMatchObject({ current: 8, previous: 4 });
        });

        it('keeps "not captured yet" and "not in Amazon Business" apart', async () => {
            latestMetricDays({ sales: '2026-08-31' });
            SalesOnlyMetrics.aggregate.mockResolvedValue([{ totalSales: 1000 }]);
            let report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');
            expect(statOf(report, 'B2B units')).toBeUndefined();
            expect(report.caveats.join(' ')).toMatch(/from the next sales sync onwards/);

            SalesOnlyMetrics.aggregate.mockResolvedValue([{ totalSales: 1000, b2bCapturedDays: 31, b2bReportedDays: 0 }]);
            report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');
            expect(statOf(report, 'B2B units')).toBeUndefined();
            expect(report.caveats.join(' ')).toMatch(/enrolled in Amazon Business/);
        });

        it('names partial coverage and gives no change against an uncaptured month', async () => {
            latestMetricDays({ sales: '2026-08-31' });
            SalesOnlyMetrics.aggregate
                .mockResolvedValueOnce([{ totalSales: 1000, b2bCapturedDays: 5, b2bReportedDays: 5, b2bUnits: 3, splitTotalUnits: 30 }])
                .mockResolvedValueOnce([{ totalSales: 800 }]);

            const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'monthly-performance');

            expect(statOf(report, 'B2B units').delta).toBeNull();
            expect(report.caveats.join(' ')).toMatch(/covers 5 of the 31 days/);
        });
    });
});

describe('account health against live V2 shapes', () => {
    const healthRow = (report, prefix) => report.summary.secondaryTable?.rows.find((row) => row.metric.startsWith(prefix));

    it("uses Amazon's own target for the marketplace, and says when nothing was measured", async () => {
        Seller.findOne.mockReturnValue(mockFindOne({ sellerAccount: [{ country: 'IN', region: 'EU', products: [{ asin: 'B1', sku: 'S1', status: 'Active' }] }] }));
        V2Perf.findOne.mockReturnValue(mockFindOne({
            lateShipmentRateStatus: 'BAD',
            lateShipmentRatePct: 3.3333,
            validTrackingRateStatus: 'GOOD',
            validTrackingRatePct: null,
            policyMetrics: [],
            rateDetails: {
                lateShipmentRate: { status: 'BAD', pct: 3.3333, targetPct: 2, condition: 'LESS_THAN', basis: 30 },
                validTrackingRate: { status: 'GOOD', pct: null, targetPct: 95, condition: 'GREATER_THAN', basis: 0 },
            },
        }));

        const report = byKey(await getEsfReports(USER, 'IN', 'EU'), 'account-overview');

        // India's 2%, not the US 4%.
        expect(healthRow(report, 'Late Shipment Rate')).toMatchObject({ status: 'Bad (3.33%)', target: 'Under 2%', action: 'Review in Seller Central' });
        // Never "Good (0%)" for a rate over zero shipments.
        expect(healthRow(report, 'Valid Tracking Rate').status).toBe('Good (no shipments in the window)');
        expect(healthRow(report, 'Shipments without valid tracking')).toBeUndefined();
    });
});

describe('the reference report layout: data both renderers draw', () => {
    it('gives Monthly its two charts, drawn once as SVG, and a "vs" label for every change line', async () => {
        latestMetricDays({ sales: '2026-08-31', ppc: '2026-08-31' });
        SalesOnlyMetrics.aggregate
            .mockResolvedValueOnce([{ totalSales: 150 }])
            .mockResolvedValueOnce([{ totalSales: 100 }]);
        PPCMetrics.aggregate
            .mockResolvedValueOnce([{ adSales: 100, adSpend: 40 }])
            .mockResolvedValueOnce([{ adSales: 80, adSpend: 50 }]);

        const report = byKey(await getEsfReports(USER, 'UK', 'EU'), 'monthly-performance');

        expect(report.tableTitle).toBe('Month on month');
        expect(report.summary.comparisonLabel).toBe('vs Jul 2026');
        expect(report.summary.charts.map((chart) => chart.title)).toEqual(['UK Sales Breakdown', 'UK ACOS vs TACOS']);
        expect(report.summary.charts[0].svg).toMatch(/^<svg /);
        // The marketplace's own currency, inside the chart too.
        expect(report.summary.charts[0].svg).toContain('£150');
        expect(report.summary.charts[0].svg).toContain('July');
    });

    it('builds the Key Takeaway from the highlights, lead line first', async () => {
        Restock.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-01-01T00:00:00Z'),
            Products: [{ asin: 'B1', merchantSku: 'S', price: '10', recommendedReplenishmentQty: '3', available: '0', alert: 'Urgent - Out of Stock', unfulfillable: '1' }],
        }));
        const report = byKey(await getEsfReports(USER, 'US', 'NA'), 'inventory-restock');
        // The lead line, then the first OTHER line that needs attention.
        const flagged = report.highlights.find((h, i) => i > 0 && h.tone === 'watch');
        expect(report.summary.takeaway).toBe(`${report.highlights[0].text} ${flagged.text}`);
        // Never the account manager's placeholder.
        expect(report.summary.takeaway).not.toMatch(/\[/);
    });

    it('writes money in sentences in the marketplace currency, and agrees verbs with counts', async () => {
        Restock.findOne.mockReturnValue(mockFindOne({
            createdAt: new Date('2026-01-01T00:00:00Z'),
            Products: [{ asin: 'B1', merchantSku: 'S', price: '10', recommendedReplenishmentQty: '3', available: '5', unfulfillable: '1' }],
        }));
        const report = byKey(await getEsfReports(USER, 'IN', 'EU'), 'inventory-restock');
        const text = report.highlights.map((h) => h.text).join(' ');
        expect(text).toContain('about ₹30 at current prices');
        expect(text).toContain('1 unit is unfulfillable');
    });

    it('reports no change against a negative baseline rather than a meaningless percentage', () => {
        // Organic sales of -17 (ad sales above total) once gave "-7733%".
        expect(pctChange(1297, -17)).toBeNull();
    });
});
