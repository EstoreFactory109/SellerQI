// Money in server-written text: "$" for US dollars like the rest of the app, the ISO code where "$" is ambiguous.
const { formatMoneyForProse } = require('../../utils/marketplaceCurrency.js');

describe('formatMoneyForProse', () => {
    it('writes US dollars the way the app shows them', () => {
        expect(formatMoneyForProse(498.09, 'US')).toBe('$498.09');
        expect(formatMoneyForProse(12345.6, 'US')).toBe('$12,345.60');
        expect(formatMoneyForProse(-5, 'US')).toBe('-$5.00');
        expect(formatMoneyForProse(undefined, 'US')).toBe('$0.00');
    });

    it('keeps the currency code where several marketplaces share "$"', () => {
        expect(formatMoneyForProse(572.57, 'AU')).toBe('AUD 572.57');
        expect(formatMoneyForProse(10, 'CA')).toBe('CAD 10.00');
    });
});
