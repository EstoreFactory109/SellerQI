/**
 * Review Requests page numbers: new ratings between two weekly snapshots.
 */
const { newRatingsBetween } = require('../../../controllers/review/RecentOrdersController.js');

const snap = (pairs) => ({ Products: pairs.map(([asin, n]) => ({ asin, product_num_ratings: n })) });

describe('newRatingsBetween', () => {
    it('counts a rating count shared by variations once', () => {
        // Three variations of one listing, 180 -> 193: 13 new ratings, not 39.
        expect(newRatingsBetween(snap([['A', 180], ['B', 180], ['C', 180], ['D', 50]]), snap([['A', 193], ['B', 193], ['C', 193], ['D', 52]]))).toBe(15);
    });

    it('skips products missing from a snapshot, at 0 before, or with an impossible jump', () => {
        expect(newRatingsBetween(snap([['A', 0], ['B', 214]]), snap([['A', 40], ['B', 32887], ['C', 9]]))).toBe(0);
    });

    it('ignores counts that went down', () => {
        expect(newRatingsBetween(snap([['A', 100]]), snap([['A', 90]]))).toBe(0);
    });
});

describe('reviewIneligibleReason', () => {
    const { reviewIneligibleReason: why } = require('../../../controllers/review/RecentOrdersController.js');
    const now = new Date('2026-10-27T12:00:00Z');
    const daysAgo = (d) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);
    const base = { reviewRequestStatus: 'not_requested', canRequestReview: null, purchaseDate: daysAgo(10) };

    it('is null when a request can be sent', () => {
        expect(why({ ...base, canRequestReview: true }, { now })).toBeNull();
    });

    it('says when it was already sent, or why sending failed', () => {
        expect(why({ ...base, reviewRequestStatus: 'sent', reviewRequestLastSentAt: '2026-10-20T08:00:00Z' }, { now })).toBe('Already requested on 2026-10-20');
        expect(why({ ...base, reviewRequestStatus: 'failed', reviewRequestError: 'QuotaExceeded' }, { now })).toBe('Sending failed: QuotaExceeded');
    });

    it('uses Amazon\'s own error when there is one (live messages)', () => {
        expect(why({ ...base, eligibilityResponse: { errors: [{ message: 'Attempted to access a multi-channel fulfillment order' }] } }, { now })).toContain('Multi-channel');
        expect(why({ ...base, eligibilityResponse: { errors: [{ message: 'Access to requested resource is denied.' }] } }, { now })).toBe('Amazon refused access for this account');
    });

    it('explains by age, then by whether Amazon was asked', () => {
        expect(why({ ...base, purchaseDate: daysAgo(2) }, { now })).toContain('Too early');
        expect(why({ ...base, purchaseDate: daysAgo(40) }, { now })).not.toContain('Past the');
        expect(why({ ...base, purchaseDate: daysAgo(50) }, { now })).toContain('Past the request window');
        expect(why({ ...base, eligibilityLastCheckedAt: daysAgo(1) }, { now })).toContain('Amazon allows no request');
        expect(why(base, { now, autoSend: false })).toContain('Turn on Auto review requests');
        expect(why(base, { now, autoSend: true })).toBe("Waiting for SellerQI's next check with Amazon");
    });
});

describe('reviewEligibilityState', () => {
    const { reviewEligibilityState: state } = require('../../../controllers/review/RecentOrdersController.js');

    it('tells "Amazon said no" apart from "never asked"', () => {
        expect(state({ canRequestReview: true })).toBe('eligible');
        expect(state({ canRequestReview: false, eligibilityLastCheckedAt: '2026-10-26T01:00:00Z' })).toBe('ineligible');
        expect(state({ canRequestReview: null })).toBe('unchecked');
        expect(state({})).toBe('unchecked');
    });
});

describe('reviewItemCount', () => {
    const { reviewItemCount } = require('../../../controllers/review/RecentOrdersController.js');

    it('is null while items were never loaded (0 + no fetch time), not a made-up 0', () => {
        expect(reviewItemCount({ itemCount: 0, itemsFetchedAt: null })).toBeNull();
        expect(reviewItemCount({})).toBeNull();
    });
    it('keeps a positive count even without a fetch time (older ingestion path)', () => {
        expect(reviewItemCount({ itemCount: 2, itemsFetchedAt: null })).toBe(2);
    });
    it('is 0 only when items were fetched and there are none', () => {
        expect(reviewItemCount({ itemCount: 0, itemsFetchedAt: new Date() })).toBe(0);
    });
});

describe('reviewWindowClosed', () => {
    const { reviewWindowClosed } = require('../../../controllers/review/RecentOrdersController.js');
    const now = new Date('2026-12-10T12:00:00Z');
    const daysAgo = (d) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);

    it('is true for an old order nothing was sent for', () => {
        expect(reviewWindowClosed({ purchaseDate: daysAgo(53), reviewRequestStatus: 'not_requested' }, { now })).toBe(true);
    });
    it('is false inside the window, or when a request was sent or can be sent', () => {
        expect(reviewWindowClosed({ purchaseDate: daysAgo(10) }, { now })).toBe(false);
        expect(reviewWindowClosed({ purchaseDate: daysAgo(53), reviewRequestStatus: 'sent' }, { now })).toBe(false);
        expect(reviewWindowClosed({ purchaseDate: daysAgo(53), canRequestReview: true }, { now })).toBe(false);
        expect(reviewWindowClosed({}, { now })).toBe(false);
    });
});

describe('eligibleNowCriteria', () => {
    const { eligibleNowCriteria } = require('../../../controllers/review/RecentOrdersController.js');

    it('is the one rule: Amazon said yes recently, nothing sent, order not too old', () => {
        const now = new Date('2026-12-10T12:00:00Z');
        const c = eligibleNowCriteria(now);
        expect(c.canRequestReview).toBe(true);
        expect(c.reviewRequestStatus).toEqual({ $in: ['not_requested', 'queued', 'failed'] });
        expect(c.purchaseDate.$gte.toISOString()).toBe('2026-10-26T12:00:00.000Z');
        expect(c.eligibilityLastCheckedAt.$gte.toISOString()).toBe('2026-12-07T12:00:00.000Z');
    });
});

describe('getRecentOrders', () => {
    const ReviewOrder = require('../../../models/review/ReviewOrderModel.js');
    const User = require('../../../models/user-auth/userModel.js');
    const { getRecentOrders } = require('../../../controllers/review/RecentOrdersController.js');

    const run = async (query, docs = []) => {
        const chain = { sort: jest.fn().mockReturnThis(), skip: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), select: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue(docs) };
        const find = jest.spyOn(ReviewOrder, 'find').mockReturnValue(chain);
        const count = jest.spyOn(ReviewOrder, 'countDocuments').mockResolvedValue(docs.length);
        jest.spyOn(User, 'findById').mockReturnValue({ select: () => ({ lean: () => Promise.resolve({}) }) });
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        await getRecentOrders({ userId: 'u1', country: 'US', region: 'NA', query }, res);
        return { res, chain, find, count };
    };
    afterEach(() => jest.restoreAllMocks());

    it('default: every order, newest first', async () => {
        const { chain, find } = await run({});
        expect(chain.sort).toHaveBeenCalledWith({ purchaseDate: -1 });
        expect(find.mock.calls[0][0].canRequestReview).toBeUndefined();
    });

    it('filter=eligible: only sendable orders, oldest first (window closing soonest)', async () => {
        const { chain, find, count } = await run({ filter: 'eligible' });
        expect(chain.sort).toHaveBeenCalledWith({ purchaseDate: 1 });
        expect(find.mock.calls[0][0].canRequestReview).toBe(true);
        expect(count.mock.calls[0][0].canRequestReview).toBe(true);
    });

    it('sends the item count as null when not loaded, and flags closed windows', async () => {
        const old = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
        const { res } = await run({}, [
            { amazonOrderId: 'A', purchaseDate: new Date(), itemCount: 0, itemsFetchedAt: null },
            { amazonOrderId: 'B', purchaseDate: old, itemCount: 2, itemsFetchedAt: new Date(), eligibilityLastCheckedAt: old },
        ]);
        const { orders } = res.json.mock.calls[0][0];
        expect(orders[0].itemCount).toBeNull();
        expect(orders[0].windowClosed).toBe(false);
        expect(orders[1].itemCount).toBe(2);
        expect(orders[1].windowClosed).toBe(true);
        expect(orders[1]).not.toHaveProperty('itemsFetchedAt');
    });
});
