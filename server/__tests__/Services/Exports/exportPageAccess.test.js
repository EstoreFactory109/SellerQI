/** Starting an export needs the page it is built from; the guards read the request path. */
const { pageKeyForApiPath } = require('../../../Services/User/esfPages.js');

describe('export routes and page access', () => {
    test('starting a Your Products or Tasks export is gated by that page', () => {
        expect(pageKeyForApiPath('/api/exports/your-products')).toBe('your-products');
        expect(pageKeyForApiPath('/api/exports/tasks')).toBe('tasks');
    });
    test('listing, reading and downloading an export are ungated (the seller\'s own)', () => {
        expect(pageKeyForApiPath('/api/exports')).toBeNull();
        expect(pageKeyForApiPath('/api/exports/64b7f0f0f0f0f0f0f0f0f0f0')).toBeNull();
        expect(pageKeyForApiPath('/api/exports/64b7f0f0f0f0f0f0f0f0f0f0/download')).toBeNull();
    });
});
