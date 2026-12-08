/**
 * TopProducts Model
 *
 * Stores the AI-narrated "top products to fix" ranking for an account, so no
 * request ever waits on (or pays for) an LLM call.
 *
 * Sibling of TopOpportunitiesModel: that one answers "which PROBLEM is biggest",
 * this one answers "which PRODUCT should I fix". Both are built from the same
 * TaskItem source (see TaskOpportunityGroupsService) so they cannot disagree.
 *
 * Written by TopProductsService.calculateAndStoreTopProducts.
 */

const mongoose = require('mongoose');

const productSchema = new mongoose.Schema({
    asin: { type: String, required: true },
    rank: { type: Number, required: true },
    productName: { type: String, default: '' },

    // Money carried over from our own rollup — never recomputed by the LLM.
    // CAPPED: a product's profit gap already contains its wasted ad spend, so this
    // is max(gap, adWaste), never their sum. See capProfitOpportunity.
    profitImpact: { type: Number, default: 0 },
    // The two inputs, kept for display: "of which ~$X is wasted ad spend" reads as
    // a component of profitImpact rather than an addition to it.
    profitGap: { type: Number, default: 0 },
    adWasteComponent: { type: Number, default: 0 },
    // Capital locked in unsellable stock. NOT profit — reported alongside, never added.
    capitalTiedUp: { type: Number, default: 0 },
    amountIsEstimated: { type: Boolean, default: false },

    // Issues sitting directly on this ASIN, and ad issues attributed to it. Kept
    // apart because one ad issue can be attributed to several products.
    taskCount: { type: Number, default: 0 },
    adsTaskCount: { type: Number, default: 0 },
    categories: { type: [String], default: [] },

    // Advertised but missing from the seller's catalogue — a finding in itself.
    notInCatalogue: { type: Boolean, default: false },

    // Not profit, so kept beside profitImpact: sales the product is not making, and claims
    // Amazon owes back once.
    lostSales: { type: Number, default: 0 },
    oneTimeRecoverable: { type: Number, default: 0 },

    // What this product actually suffers from, by issue type, biggest money first. The
    // wording above is written from these.
    issues: {
        type: [new mongoose.Schema({
            errorCategory: String,
            errorType: String,
            kind: String,
            count: { type: Number, default: 0 },
            amount: { type: Number, default: 0 },
            title: String,
            action: String
        }, { _id: false })],
        default: []
    },

    // LLM-authored fields.
    why: { type: String, default: '' },
    action: { type: String, default: '' }
}, { _id: false });

const topProductsSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
        index: true
    },
    country: { type: String, required: true, index: true },
    region: {
        type: String,
        required: true,
        enum: ['NA', 'EU', 'FE'],
        index: true
    },

    // ISO 4217 code for every amount here — Amazon reports marketplace-local money.
    currencyCode: { type: String, default: 'USD' },

    products: { type: [productSchema], default: [] },

    // Inbound shipments Amazon checked in short: claims, not products, so they are kept
    // apart from `products` and never enter a profit figure.
    shipments: {
        type: [new mongoose.Schema({
            shipmentId: String,
            shipmentName: String,
            unitsShort: { type: Number, default: null },
            unitsSent: { type: Number, default: null },
            unitsReceived: { type: Number, default: null },
            claimValue: { type: Number, default: 0 },
            estimated: { type: Boolean, default: false }
        }, { _id: false })],
        default: []
    },

    // Format of the saved copy. 1 = before shipments and issue-based wording (AI prose);
    // 2 = built by the daily job from the live rollup with deterministic wording. The page
    // serves a record only when it is current; older ones are rebuilt by the next run.
    copyVersion: { type: Number, default: 1 },

    // When a task of this marketplace last changed outside the daily job (the seller ticked one
    // done, an Amazon fix went through, the team closed it). A copy generated before this is out
    // of date and is rebuilt in the background (TaskViewsFreshness).
    tasksChangedAt: { type: Date, default: null },

    productsConsidered: { type: Number, default: 0 },
    tasksConsidered: { type: Number, default: 0 },

    // Sum across only the products SHOWN. A subset by definition — never a headline.
    totalRecoverableAmount: { type: Number, default: 0 },

    // The account's whole POTENTIAL PROFIT IMPACT: de-duplicated per ASIN, across
    // products above and below the display cut. This is what a headline must use.
    // Deliberately not called "recoverable" — it blends measured cash savings with
    // margin-based estimates.
    potentialProfitImpact: { type: Number, default: 0 },

    // Revenue not being made (out of stock, suppressed, lost Buy Box): sales, not
    // profit, so never part of potentialProfitImpact. See TaskMoneyKind.
    lostSalesAtRisk: { type: Number, default: 0 },

    // Claims Amazon owes back once (inbound shortage, lost/damaged, refund not
    // returned): not monthly, so never part of potentialProfitImpact.
    oneTimeRecoverable: { type: Number, default: 0 },

    // Capital locked in unsellable stock, account-wide. A different quantity from
    // profit: freeing it returns working capital, it never lands as profit.
    capitalTiedUp: { type: Number, default: 0 },

    // Money that reached no product (ad waste whose campaign couldn't be matched),
    // stored so the UI can be honest that the product view isn't the whole picture.
    unattributedAmount: { type: Number, default: 0 },

    generatedAt: { type: Date, default: Date.now },
    source: {
        type: String,
        enum: ['schedule', 'integration', 'manual', 'api_fallback'],
        default: 'schedule'
    },

    model: { type: String, default: '' },
    tokensUsed: {
        promptTokens: { type: Number, default: 0 },
        completionTokens: { type: Number, default: 0 },
        totalTokens: { type: Number, default: 0 }
    },
    usedFallback: { type: Boolean, default: false },
    fallbackReason: { type: String, default: '' }
}, { timestamps: true });

topProductsSchema.index({ userId: 1, country: 1, region: 1 }, { unique: true });

topProductsSchema.statics.upsertForAccount = async function (userId, country, region, payload = {}) {
    const userObjectId = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;

    return this.findOneAndUpdate(
        { userId: userObjectId, country, region },
        {
            $set: {
                currencyCode: payload.currencyCode || 'USD',
                products: payload.products || [],
                shipments: payload.shipments || [],
                copyVersion: payload.copyVersion || 1,
                productsConsidered: payload.productsConsidered || 0,
                tasksConsidered: payload.tasksConsidered || 0,
                totalRecoverableAmount: payload.totalRecoverableAmount || 0,
                potentialProfitImpact: payload.potentialProfitImpact || 0,
                lostSalesAtRisk: payload.lostSalesAtRisk || 0,
                oneTimeRecoverable: payload.oneTimeRecoverable || 0,
                capitalTiedUp: payload.capitalTiedUp || 0,
                unattributedAmount: payload.unattributedAmount || 0,
                // When the build STARTED (callers pass it): a task changed while it ran still
                // marks this copy as out of date.
                generatedAt: payload.generatedAt || new Date(),
                source: payload.source || 'schedule',
                model: payload.model || '',
                tokensUsed: payload.tokensUsed || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                usedFallback: !!payload.usedFallback,
                fallbackReason: payload.fallbackReason || ''
            }
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
};

topProductsSchema.statics.getForAccount = async function (userId, country, region) {
    const userObjectId = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;
    return this.findOne({ userId: userObjectId, country, region }).lean();
};

module.exports = mongoose.model('TopProducts', topProductsSchema);
