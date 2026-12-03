/**
 * The Your Products pages (summary boxes and every product list) read the seller's products of ONE
 * marketplace. They filtered by region only, so two marketplaces in the same region (US and CA are
 * both NA) showed the SAME combined numbers whichever was selected, and did not match the Dashboard.
 * Every product query must also match the country.
 */
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '../../controllers/analytics/PageWiseDataController.js'), 'utf8');

test("no product query filters sellerAccount by region alone", () => {
  const regionOnly = source.match(/\{\s*\$match:\s*\{\s*'sellerAccount\.region':\s*Region\s*\}\s*\}/g) || [];
  expect(regionOnly).toEqual([]);
});

test('the Your Products queries match both region and country', () => {
  const both = source.match(/'sellerAccount\.region':\s*Region,\s*'sellerAccount\.country':\s*Country/g) || [];
  expect(both.length).toBeGreaterThanOrEqual(9);
});

test('the V1 account lookup and the optimization service also match the country', () => {
  expect(source).toMatch(/acc\.region === Region && acc\.country === Country/);
  const opt = fs.readFileSync(path.join(__dirname, '../../Services/Calculations/OptimizationService.js'), 'utf8');
  expect(opt).toMatch(/'sellerAccount\.region':\s*region,\s*'sellerAccount\.country':\s*country/);
});

test('the V3 summary (the one the page uses) returns both products and listings', () => {
  const i = source.indexOf('[v3-summary] Completed in');
  const block = source.slice(i, i + 1500);
  expect(block).toMatch(/products:\s*counts\.products/);
  expect(block).toMatch(/listings:\s*counts\.listings/);
});

test('every product pipeline keeps ONE account per marketplace (some sellers hold a duplicate entry)', () => {
  const matches = source.match(/'sellerAccount\.country':\s*Country \} \},\s*\n\s*\{ \$limit: 1 \}/g) || [];
  expect(matches.length).toBeGreaterThanOrEqual(9);
});

test('the V3 summary also returns the sold-products count for the data window', () => {
  const i = source.indexOf('[v3-summary] Completed in');
  const block = source.slice(i - 1400, i + 700);
  expect(block).toMatch(/soldProducts/);
  expect(block).toMatch(/soldNotInListings/);
  expect(block).toMatch(/soldWindow/);
  expect(source).toMatch(/resolveDefaultDataWindow\(userId, Country, Region\)/);
});
