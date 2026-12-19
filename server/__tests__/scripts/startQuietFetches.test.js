const { planFor, parseArgs } = require('../../scripts/migrations/startQuietFetches.js');

describe('startQuietFetches', () => {
    const user = { movedFrom: 'bidbison' };

    it('starts a moved customer whose copied connection is waiting', () => {
        expect(planFor({ user, moved: { status: 'offered' }, hasOwn: false })).toEqual({ action: 'start' });
    });

    it('leaves alone anyone who already has SellerQI or cannot be started', () => {
        expect(planFor({ user: null })).toMatchObject({ action: 'skip', reason: 'no such user' });
        expect(planFor({ user, moved: { status: 'accepted' }, hasOwn: true })).toMatchObject({ action: 'skip', reason: 'dashboard already on' });
        expect(planFor({ user, moved: { status: 'offered' }, hasOwn: true })).toMatchObject({ action: 'skip', reason: 'already connected to SellerQI' });
        expect(planFor({ user, moved: null, hasOwn: false })).toMatchObject({ action: 'skip', reason: 'no copied connection' });
        expect(planFor({ user, moved: { status: 'activating' }, hasOwn: false })).toMatchObject({ action: 'skip' });
        expect(planFor({ user, moved: { status: 'unusable' }, hasOwn: false })).toMatchObject({ action: 'skip', reason: 'copied connection is unusable' });
    });

    it('reads ids from the command line and a file, once each, and options', () => {
        const a = 'aaaaaaaaaaaaaaaaaaaaaaaa'; const b = 'bbbbbbbbbbbbbbbbbbbbbbbb';
        const opts = parseArgs(['--apply', '--batch', '5', '--pause-min', '10', a, 'nope', '--file', 'x.txt'], `${b}\n${a}\n`);
        expect(opts).toMatchObject({ apply: true, batch: 5, pauseMin: 10, ids: [a, b], bad: ['nope'] });
        expect(parseArgs([a])).toMatchObject({ apply: false, batch: 25, pauseMin: 30 });
    });
});
