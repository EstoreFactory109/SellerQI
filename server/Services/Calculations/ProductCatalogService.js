/**
 * The account's products as a light list, for looking up a name/SKU by ASIN.
 *
 * Pages used to read this from dashboard phase 3, which sent every product with all of its
 * issues (5-31 MB on big accounts) to every Dashboard visit. This sends only the fields the
 * lookups and the Profitability CSV use, and does the trimming inside MongoDB so the issues
 * never leave the database.
 */
const mongoose = require('mongoose');
const Seller = require('../../models/user-auth/sellerCentralModel.js');

function toObjectId(userId) {
    if (userId instanceof mongoose.Types.ObjectId) return userId;
    return mongoose.Types.ObjectId.isValid(String(userId))
        ? new mongoose.Types.ObjectId(String(userId))
        : userId;
}

function toNumber(value) {
    const n = typeof value === 'number' ? value : parseFloat(String(value ?? '').replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
}

const MAX_LOOKUP_ASINS = 1000;

/**
 * @param {Object} [options]
 * @param {string[]} [options.asins] - only these ASINs (a page's name lookup); omit for every product
 * @returns {Promise<Array<{asin, sku, itemName, title, status, brand, price, quantity}>>}
 */
async function getProductCatalog(userId, country, region, { asins } = {}) {
    const onlyAsins = Array.isArray(asins)
        ? [...new Set(asins.filter((a) => typeof a === 'string' && a))].slice(0, MAX_LOOKUP_ASINS)
        : null;
    if (onlyAsins && onlyAsins.length === 0) return [];
    const productsInput = { $ifNull: ['$account.products', []] };
    const input = onlyAsins
        ? { $filter: { input: productsInput, as: 'q', cond: { $in: ['$$q.asin', onlyAsins] } } }
        : productsInput;

    const rows = await Seller.aggregate([
        { $match: { User: toObjectId(userId) } },
        {
            $project: {
                _id: 0,
                account: {
                    $arrayElemAt: [{
                        $filter: {
                            input: '$sellerAccount',
                            as: 'a',
                            cond: { $and: [{ $eq: ['$$a.country', country] }, { $eq: ['$$a.region', region] }] },
                        },
                    }, 0],
                },
            },
        },
        {
            $project: {
                products: {
                    $map: {
                        input,
                        as: 'p',
                        in: {
                            asin: '$$p.asin',
                            sku: '$$p.sku',
                            itemName: '$$p.itemName',
                            status: '$$p.status',
                            brand: '$$p.brand',
                            price: '$$p.price',
                            quantity: '$$p.quantity',
                        },
                    },
                },
            },
        },
    ]);

    let products = rows?.[0]?.products || [];
    if (onlyAsins) {
        // A name lookup needs one row per ASIN (an ASIN listed under several SKUs repeats).
        const seen = new Set();
        products = products.filter((p) => (seen.has(p.asin) ? false : (seen.add(p.asin), true)));
    }
    return products.map((p) => ({
        asin: p.asin || null,
        sku: p.sku || null,
        itemName: p.itemName || null,
        // The Profitability CSV reads `title`; products store the name as itemName.
        title: p.itemName || null,
        status: p.status || null,
        brand: p.brand || null,
        // Stored as a string; the CSV formats it as a number.
        price: toNumber(p.price),
        quantity: Number(p.quantity) || 0,
    }));
}

module.exports = { getProductCatalog, MAX_LOOKUP_ASINS };
