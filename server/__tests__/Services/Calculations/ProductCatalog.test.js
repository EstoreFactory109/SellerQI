/**
 * The light product list that replaced dashboard phase 3's full product array: only the fields
 * name lookups and the Profitability CSV use, never the issues, and for a lookup only the ASINs
 * asked for (one row each).
 */
const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const { getProductCatalog, MAX_LOOKUP_ASINS } = require('../../../Services/Calculations/ProductCatalogService.js');

const USER = '6a40e42712ce56d674f734a0';

function stageWithMap(pipeline) {
    return pipeline.find((st) => st.$project?.products?.$map);
}

describe('getProductCatalog', () => {
    beforeEach(() => {
        jest.spyOn(Seller, 'aggregate').mockResolvedValue([{ products: [] }]);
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
});
