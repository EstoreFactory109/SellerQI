/** QMate's account data uses the shared products/listings definition. */
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../../Services/AI/QMateAccountService.js'), 'utf8');

test('QMate account product counts come from summarizeProducts, not raw row counts', () => {
    expect(src).toMatch(/require\('\.\.\/\.\.\/shared\/productCounts\.js'\)/);
    expect(src).not.toMatch(/products\?\.filter\(p => p\.status === 'Active'\)/);
    expect(src).not.toMatch(/totalProducts: account\??\.products\?\.length/);
});
