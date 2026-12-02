/** Which marketplace a legacy cost document belongs to. */
jest.mock('mongoose', () => ({ connect: jest.fn(), disconnect: jest.fn() }));
jest.mock('../../models/finance/CogsModel.js', () => ({}));
jest.mock('../../models/user-auth/sellerCentralModel.js', () => ({}));
jest.mock('../../config/config.js', () => ({ dbUri: 'x', dbName: 'y' }));
const { resolveMarketplace } = require('../../scripts/migrateCogsToMarketplace.js');

const US = { country: 'US', region: 'NA' };
const UK = { country: 'UK', region: 'EU' };
const DE = { country: 'DE', region: 'EU' };
const FR = { country: 'FR', region: 'EU' };

describe('resolveMarketplace', () => {
  it('a document that already names an owned marketplace keeps it', () => {
    expect(resolveMarketplace({ country: 'UK', region: 'EU', countryCode: 'GBP' }, [US, UK])).toEqual(UK);
    expect(resolveMarketplace({ country: 'JP', region: 'FE' }, [US, UK])).toBeNull();
  });
  it('a country-style key goes to that marketplace', () => {
    expect(resolveMarketplace({ countryCode: 'UK' }, [US, UK])).toEqual(UK);
  });
  it('a currency key goes to the first account when its currency matches (the old controller used the first account)', () => {
    expect(resolveMarketplace({ countryCode: 'USD' }, [US, UK])).toEqual(US);
    expect(resolveMarketplace({ countryCode: 'EUR' }, [DE, FR])).toEqual(DE);
  });
  it('a currency key owned by exactly one marketplace goes there; an ambiguous one is left alone', () => {
    expect(resolveMarketplace({ countryCode: 'GBP' }, [US, UK])).toEqual(UK);
    expect(resolveMarketplace({ countryCode: 'EUR' }, [US, DE, FR])).toBeNull();
  });
  it('no accounts, or a currency nobody owns, is left alone', () => {
    expect(resolveMarketplace({ countryCode: 'USD' }, [])).toBeNull();
    expect(resolveMarketplace({ countryCode: 'AUD' }, [US, UK])).toBeNull();
  });
});
