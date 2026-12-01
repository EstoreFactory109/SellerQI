/**
 * The ads re-read windows live in one place so the nightly window and the weekly deep pass are
 * contiguous. ADS_RESYNC_DAYS is read when the module loads (so each case loads a fresh copy);
 * PRODUCTWISE_RETENTION_DAYS is read at call time.
 */
const ENV = { ...process.env };
afterEach(() => { process.env = { ...ENV }; jest.resetModules(); });

const load = (env = {}) => {
    jest.resetModules();
    Object.assign(process.env, env);
    return require('../../utils/adsResyncConfig.js');
};

describe('ADS_RESYNC_DAYS', () => {
    test('defaults to 30', () => {
        delete process.env.ADS_RESYNC_DAYS;
        expect(load().ADS_RESYNC_DAYS).toBe(30);
    });
    test('can be set back to the old 15, up to one report\'s 31 days', () => {
        expect(load({ ADS_RESYNC_DAYS: '15' }).ADS_RESYNC_DAYS).toBe(15);
        expect(load({ ADS_RESYNC_DAYS: '31' }).ADS_RESYNC_DAYS).toBe(31);
    });
    test('junk or an impossible value falls back to 30', () => {
        for (const v of ['lots', '0', '-3', '45', '']) expect(load({ ADS_RESYNC_DAYS: v }).ADS_RESYNC_DAYS).toBe(30);
    });
});

describe('adsDeepResyncRange', () => {
    const NOW = new Date('2026-12-01T20:00:00Z');   // settled day = 30 Nov

    test('days 31–59 back, right beside the nightly window (1–30 Nov)', () => {
        expect(load().adsDeepResyncRange('US', NOW)).toEqual({ startDate: '2026-10-03', endDate: '2026-10-31' });
    });

    test('never longer than one Ads report allows, even when the nightly window is shorter', () => {
        const { adsDeepResyncRange } = load();
        const r = adsDeepResyncRange('US', NOW, 15);            // nightly 15 -> gap would be 44 days
        expect((Date.parse(r.endDate) - Date.parse(r.startDate)) / 86400000 + 1).toBe(31);
        expect(r.endDate).toBe('2026-11-15');
    });

    test('null when the nightly window already reaches 59 days', () => {
        expect(load().adsDeepResyncRange('US', NOW, 59)).toBeNull();
    });

    test('follows the marketplace day and the settle rule', () => {
        const { adsDeepResyncRange } = load();
        // 00:30 PST Dec 1: settled day is Nov 29, so the range shifts a day earlier.
        expect(adsDeepResyncRange('US', new Date('2026-12-01T08:30:00Z'))).toEqual({ startDate: '2026-10-02', endDate: '2026-10-30' });
    });
});

describe('productWiseRetentionDays', () => {
    test('30 by default, tunable, 0 = off, junk = 30', () => {
        const { productWiseRetentionDays } = load();
        delete process.env.PRODUCTWISE_RETENTION_DAYS;
        expect(productWiseRetentionDays()).toBe(30);
        process.env.PRODUCTWISE_RETENTION_DAYS = '14';
        expect(productWiseRetentionDays()).toBe(14);
        process.env.PRODUCTWISE_RETENTION_DAYS = '0';
        expect(productWiseRetentionDays()).toBe(0);
        for (const v of ['lots', '-1', '500']) { process.env.PRODUCTWISE_RETENTION_DAYS = v; expect(productWiseRetentionDays()).toBe(30); }
    });
});
