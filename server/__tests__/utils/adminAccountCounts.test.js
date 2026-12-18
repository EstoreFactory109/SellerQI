// Admin > Accounts: one user total, and a country per account that does not change between loads (Basecamp).
const { LISTED_ACCOUNTS_MATCH, normalizeCountry, pickCountry, mapLimit } = require('../../utils/adminAccountCounts.js');

describe('admin account counts', () => {
    it('counts the accounts the default list shows: no ESF staff, agencies or agency clients', () => {
        expect(LISTED_ACCOUNTS_MATCH).toEqual({
            accessType: { $ne: 'esfUser' },
            packageType: { $ne: 'AGENCY' },
            isAgencyClient: { $ne: true },
        });
    });

    it('puts UK and GB under one country', () => {
        expect(normalizeCountry('UK')).toBe('GB');
        expect(normalizeCountry(' gb ')).toBe('GB');
        expect(normalizeCountry('us')).toBe('US');
        expect(normalizeCountry('')).toBeNull();
        expect(normalizeCountry(null)).toBeNull();
    });

    it('picks the same country every time: newest Stripe card, then Razorpay, then the Amazon marketplace', () => {
        const cards = { cus_new: 'ca', cus_old: 'US', cus_none: null };
        const card = (sub) => cards[sub.stripeCustomerId];
        const stripe = (id) => ({ paymentGateway: 'stripe', stripeCustomerId: id });
        const razorpay = { paymentGateway: 'RAZORPAY' };

        expect(pickCountry([stripe('cus_new'), stripe('cus_old')], card, 'UK')).toBe('CA');
        expect(pickCountry([stripe('cus_none'), stripe('cus_old')], card, 'UK')).toBe('US');
        expect(pickCountry([razorpay, stripe('cus_old')], card, 'UK')).toBe('US');
        expect(pickCountry([razorpay, stripe('cus_none')], card, 'UK')).toBe('IN');
        expect(pickCountry([stripe('cus_none')], card, 'UK')).toBe('GB');
        expect(pickCountry([], card, null)).toBeNull();
    });

    it('runs a few calls at a time and keeps the order', async () => {
        let running = 0;
        let most = 0;
        const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
            running += 1;
            most = Math.max(most, running);
            await new Promise((resolve) => setTimeout(resolve, 5));
            running -= 1;
            return n * 2;
        });
        expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
        expect(most).toBe(3);
        expect(await mapLimit([], 3, async () => 1)).toEqual([]);
    });
});
