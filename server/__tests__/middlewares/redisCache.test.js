/**
 * The page cache: clearing finds every cached page of a marketplace by SCAN (never KEYS, which
 * blocks Redis), whatever the page type, admin or page/range suffix; very large responses are not
 * cached; and a hit is served as stored, without parsing and re-serialising it.
 */
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const store = new Map();
// Plain functions: jest.config resets jest.fn implementations before every test.
let keysCalls = 0;
const mockClient = {
    get: async (k) => store.get(k) ?? null,
    setEx: async (k, ttl, v) => { store.set(k, v); },
    del: async (keys) => { for (const k of [].concat(keys)) store.delete(k); },
    keys: () => { keysCalls += 1; throw new Error('KEYS must not be used'); },
    scanIterator: ({ MATCH }) => {
        const re = new RegExp('^' + MATCH.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
        const hits = [...store.keys()].filter((k) => re.test(k));
        return (async function* () { yield hits; })();
    },
};
jest.mock('../../config/redisConn', () => ({ getRedisClient: () => mockClient }));

const { analyseDataCache, clearAnalyseCache, clearTaskViewCaches, MAX_CACHED_RESPONSE_BYTES } = require('../../middlewares/redisCache.js');

const U = 'u1';
beforeEach(() => { store.clear(); keysCalls = 0; });

describe('clearAnalyseCache', () => {
    it('clears every cached page of the marketplace, any admin, any suffix; nothing of other marketplaces', async () => {
        const mine = [
            `analyse_data:dashboard-phase1:${U}:US:NA:null`,
            `analyse_data:top-opportunities:${U}:US:NA:admin7`,
            `analyse_data:product-catalog:${U}:US:NA:null`,
            `analyse_data:your-products-v3-active:${U}:US:NA:null:page1:limit20:v3`,
            `analyse_data:${U}:US:NA:null`,
            `analyse_data:dashboard-marketplaces:${U}:USD:UK:EU,US:NA:default`,
            `dash_snapshot:${U}:US:NA:default:v2`,
            `profitability-table-full:${U}:US:NA`,
        ];
        const others = [
            `analyse_data:dashboard-phase1:${U}:UK:EU:null`,
            `analyse_data:dashboard-phase1:u2:US:NA:null`,
            `dash_snapshot:${U}:UK:EU:default:v2`,
        ];
        for (const k of [...mine, ...others]) store.set(k, '{}');
        await clearAnalyseCache(U, 'US', 'NA');
        expect([...store.keys()].sort()).toEqual(others.sort());
        expect(keysCalls).toBe(0);
    });
});

describe('analyseDataCache', () => {
    const run = (mw, req) => new Promise((resolve) => {
        const res = {
            statusCode: 200,
            status(c) { this.statusCode = c; return this; },
            type() { return this; },
            send(body) { resolve({ sent: body }); return this; },
            json(body) { resolve({ json: body }); return this; },
        };
        mw(req, res, () => resolve({ next: true, res }));
    });
    const req = { userId: U, country: 'US', region: 'NA' };

    it('a hit is served as stored, in the same envelope as before', async () => {
        store.set(`analyse_data:navbar:${U}:US:NA:null`, '{"a":1}');
        const out = await run(analyseDataCache(300, 'navbar'), req);
        expect(JSON.parse(out.sent)).toEqual({ statusCode: 200, data: { a: 1 }, message: 'Data is fetched successfully (from cache)', success: true });
    });

    it('stores a normal response, skips one over the size limit', async () => {
        let out = await run(analyseDataCache(300, 'navbar'), req);
        out.res.json({ statusCode: 200, data: { small: true } });
        await new Promise((r) => setImmediate(r));
        expect(store.get(`analyse_data:navbar:${U}:US:NA:null`)).toBe('{"small":true}');

        out = await run(analyseDataCache(300, 'dashboard-phase3'), req);
        out.res.json({ statusCode: 200, data: { big: 'x'.repeat(MAX_CACHED_RESPONSE_BYTES + 10) } });
        await new Promise((r) => setImmediate(r));
        expect(store.has(`analyse_data:dashboard-phase3:${U}:US:NA:null`)).toBe(false);
    });

    it('the reimbursement summary keeps a separate slot per limit / page / category / summaryOnly', async () => {
        const slot = async (query) => {
            const out = await run(analyseDataCache(3600, 'reimbursement-summary'), { ...req, query });
            out.res.json({ statusCode: 200, data: { q: JSON.stringify(query) } });
            await new Promise((r) => setImmediate(r));
        };
        const base = `analyse_data:reimbursement-summary:${U}:US:NA:null`;
        await slot({});
        await slot({ limit: 'all' });
        await slot({ page: '2', limit: '100', category: 'shipment' });
        await slot({ summaryOnly: 'true' });
        expect([...store.keys()].sort()).toEqual([
            base,
            `${base}:limitall`,
            `${base}:limit100:page2:categoryshipment`,
            `${base}:summaryOnlytrue`,
        ].sort());
        // an older cached 20-row answer under the plain key is not served to a limit=all request
        store.set(base, '{"old":20}');
        const hit = await run(analyseDataCache(3600, 'reimbursement-summary'), { ...req, query: { limit: 'all' } });
        expect(JSON.parse(store.get(`${base}:limitall`))).toEqual({ q: '{"limit":"all"}' });
        expect(hit.sent).toContain('"q"');
    });

    it('does not keep a stand-in answer that a background rebuild will replace', async () => {
        const out = await run(analyseDataCache(3600, 'top-opportunities'), req);
        out.res.json({ statusCode: 200, data: { opportunities: [], preparing: true, awaitingRefresh: true } });
        await new Promise((r) => setImmediate(r));
        expect(store.has(`analyse_data:top-opportunities:${U}:US:NA:null`)).toBe(false);
    });
});

describe('clearTaskViewCaches', () => {
    it('a task change drops the pages built from tasks, not the sales/ads/finance pages', async () => {
        const gone = [
            `analyse_data:top-opportunities:${U}:US:NA:null`,
            `analyse_data:top-products:${U}:US:NA:admin7`,
            `analyse_data:issues-account:${U}:US:NA:null`,
            `analyse_data:dashboard-marketplaces:${U}:USD:US:NA:default`,
            `dash_snapshot:${U}:US:NA:default:v2`,
        ];
        const kept = [
            `analyse_data:dashboard-phase2:${U}:US:NA:null`,
            `analyse_data:ppc-summary:${U}:US:NA:null`,
            `analyse_data:top-opportunities:${U}:UK:EU:null`,
        ];
        for (const k of [...gone, ...kept]) store.set(k, '{}');
        await clearTaskViewCaches(U, 'US', 'NA');
        expect([...store.keys()].sort()).toEqual(kept.sort());
    });
});
