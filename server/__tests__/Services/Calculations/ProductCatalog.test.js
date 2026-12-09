/**
 * The light product list that replaced dashboard phase 3's full product array: only the fields
 * name lookups and the Profitability CSV use, never the issues, and for a lookup only the ASINs
 * asked for (one row each).
 */
const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const ProductWiseFBADataItem = require('../../../models/inventory/ProductWiseFBADataItemModel.js');
const { getProductCatalog, MAX_LOOKUP_ASINS } = require('../../../Services/Calculations/ProductCatalogService.js');

const USER = '6a40e42712ce56d674f734a0';

// The FBA items the name lookup falls back on: findOne -> latest batch, find -> that batch's rows.
function mockFba(rows, batchId = 'batch-1') {
    const chain = (value) => ({ sort: () => chain(value), select: () => chain(value), lean: async () => value });
    jest.spyOn(ProductWiseFBADataItem, 'findOne').mockReturnValue(chain(rows.length ? { batchId } : null));
    jest.spyOn(ProductWiseFBADataItem, 'find').mockReturnValue(chain(rows));
}

function stageWithMap(pipeline) {
    return pipeline.find((st) => st.$project?.products?.$map);
}

describe('getProductCatalog', () => {
    beforeEach(() => {
        jest.spyOn(Seller, 'aggregate').mockResolvedValue([{ products: [] }]);
        mockFba([]);
    });

    it('projects only light fields inside MongoDB (issues never leave the database)', async () => {
        await getProductCatalog(USER, 'US', 'NA');
        const pipeline = Seller.aggregate.mock.calls[0][0];
        const fields = Object.keys(stageWithMap(pipeline).$project.products.$map.in);
        expect(fields.sort()).toEqual(['asin', 'brand', 'itemName', 'price', 'quantity', 'sku', 'status']);
        expect(JSON.stringify(pipeline)).not.toMatch(/issues|listingIssues/);
        // The marketplace is chosen inside the pipeline.
        expect(JSON.stringify(pipeline)).toContain('"US"');
        expect(JSON.stringify(pipeline)).toContain('"NA"');
    });

    it('shapes rows: title mirrors itemName, price becomes a number', async () => {
        Seller.aggregate.mockResolvedValue([{ products: [
            { asin: 'A1', sku: 'S1', itemName: 'Blue mug', status: 'Active', brand: 'B', price: '12.99', quantity: 3 },
            { asin: 'A2', sku: 'S2', itemName: 'Red mug', status: 'Inactive', price: 'n/a' },
        ] }]);
        const rows = await getProductCatalog(USER, 'US', 'NA');
        expect(rows).toEqual([
            { asin: 'A1', sku: 'S1', itemName: 'Blue mug', title: 'Blue mug', status: 'Active', brand: 'B', price: 12.99, quantity: 3 },
            { asin: 'A2', sku: 'S2', itemName: 'Red mug', title: 'Red mug', status: 'Inactive', brand: null, price: 0, quantity: 0 },
        ]);
    });

    it('a lookup filters to the ASINs asked for, one row per ASIN', async () => {
        Seller.aggregate.mockResolvedValue([{ products: [
            { asin: 'A1', sku: 'S1', itemName: 'Blue mug' },
            { asin: 'A1', sku: 'S1-B', itemName: 'Blue mug (bundle)' },
            { asin: 'A3', sku: 'S3', itemName: 'Green mug' },
        ] }]);
        const rows = await getProductCatalog(USER, 'US', 'NA', { asins: ['A1', 'A3', 'A1', '', null] });
        expect(rows.map((r) => [r.asin, r.sku])).toEqual([['A1', 'S1'], ['A3', 'S3']]);
        const input = stageWithMap(Seller.aggregate.mock.calls[0][0]).$project.products.$map.input;
        expect(input.$filter.cond.$in[1]).toEqual(['A1', 'A3']);
    });

    it('a lookup is capped, and an empty one does not touch the database', async () => {
        expect(await getProductCatalog(USER, 'US', 'NA', { asins: [] })).toEqual([]);
        expect(Seller.aggregate).not.toHaveBeenCalled();
        const many = Array.from({ length: MAX_LOOKUP_ASINS + 50 }, (_, i) => `A${i}`);
        await getProductCatalog(USER, 'US', 'NA', { asins: many });
        const input = stageWithMap(Seller.aggregate.mock.calls[0][0]).$project.products.$map.input;
        expect(input.$filter.cond.$in[1]).toHaveLength(MAX_LOOKUP_ASINS);
    });

    it('no seller document -> empty list', async () => {
        Seller.aggregate.mockResolvedValue([]);
        expect(await getProductCatalog(USER, 'US', 'NA')).toEqual([]);
    });

    describe('ASINs no longer in the product list get their FBA title', () => {
        it('names an ASIN that is not in the product list from the FBA report', async () => {
            Seller.aggregate.mockResolvedValue([{ products: [{ asin: 'A1', sku: 'S1', itemName: 'Blue mug' }] }]);
            mockFba([{ asin: 'B0DG2CXKNZ', sku: 'OLD-1', 'product-name': '  Christian Card Games Bundle  ', 'amazon-store': 'US' }]);
            const rows = await getProductCatalog(USER, 'US', 'NA', { asins: ['A1', 'B0DG2CXKNZ'] });
            expect(rows.find((r) => r.asin === 'B0DG2CXKNZ')).toMatchObject({
                itemName: 'Christian Card Games Bundle', title: 'Christian Card Games Bundle', sku: 'OLD-1', status: null,
            });
            // Only the ASIN the product list did not have is asked of the FBA rows.
            expect(ProductWiseFBADataItem.find.mock.calls[0][0]).toEqual({ batchId: 'batch-1', asin: { $in: ['B0DG2CXKNZ'] } });
        });

        it('the product list wins: no FBA read when every ASIN is listed', async () => {
            Seller.aggregate.mockResolvedValue([{ products: [{ asin: 'A1', itemName: 'Blue mug' }] }]);
            mockFba([{ asin: 'A1', 'product-name': 'FBA name' }]);
            const rows = await getProductCatalog(USER, 'US', 'NA', { asins: ['A1'] });
            expect(rows.map((r) => r.itemName)).toEqual(['Blue mug']);
            expect(ProductWiseFBADataItem.findOne).not.toHaveBeenCalled();
        });

        it('a full catalog (no asins) never reads the FBA rows', async () => {
            await getProductCatalog(USER, 'US', 'NA');
            expect(ProductWiseFBADataItem.findOne).not.toHaveBeenCalled();
        });

        it('an ASIN with no title anywhere is simply absent, and a blank title is ignored', async () => {
            mockFba([{ asin: 'B0DKJPZQ5K', 'product-name': '   ' }]);
            expect(await getProductCatalog(USER, 'US', 'NA', { asins: ['B0DKJPZQ5K', 'B0NOTHING1'] })).toEqual([]);
        });

        it('another store\'s row is not used for this account', async () => {
            mockFba([
                { asin: 'B0DG2CXKNZ', 'product-name': 'Mexican title', 'amazon-store': 'MX' },
                { asin: 'B0DG2CXKNZ', 'product-name': 'US title', 'amazon-store': 'US' },
            ]);
            const rows = await getProductCatalog(USER, 'US', 'NA', { asins: ['B0DG2CXKNZ'] });
            expect(rows[0].itemName).toBe('US title');
        });

        it('a failed FBA read leaves the product-list names intact', async () => {
            Seller.aggregate.mockResolvedValue([{ products: [{ asin: 'A1', itemName: 'Blue mug' }] }]);
            ProductWiseFBADataItem.findOne.mockImplementation(() => { throw new Error('db down'); });
            const rows = await getProductCatalog(USER, 'US', 'NA', { asins: ['A1', 'B0DG2CXKNZ'] });
            expect(rows.map((r) => r.asin)).toEqual(['A1']);
        });
    });
});
