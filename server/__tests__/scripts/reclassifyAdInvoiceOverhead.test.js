/** Re-reading no-product charges: only days the re-read rows account for EXACTLY are rewritten. */
const { planOverheadRelabel } = require('../../scripts/reclassifyAdInvoiceOverhead.js');

const old = (date, category, amount) => ({ date, category, amount });
const re = (date, legacyKind, category, amount) => ({ date, legacyKind, category, amount, count: 1 });

describe('planOverheadRelabel', () => {
  it('an ad-invoice day: Base and Tax are explained to the cent and renamed', () => {
    const plan = planOverheadRelabel(
      [old('2026-11-02', 'Base', -494.61), old('2026-11-02', 'Tax', -52.18)],
      [re('2026-11-02', 'Base', 'Advertising / PPC', -494.61), re('2026-11-02', 'Tax', 'Advertising Tax', -52.18)],
    );
    expect(plan.skipped).toEqual([]);
    expect(plan.replace[0].remove.map((r) => r.category).sort()).toEqual(['Base', 'Tax']);
    expect(plan.replace[0].insert.map((r) => [r.category, r.amount]).sort()).toEqual([['Advertising / PPC', -494.61], ['Advertising Tax', -52.18]]);
  });

  it('a day of other fees filed as "Base": each fee is named after itself, amounts merged per name', () => {
    const plan = planOverheadRelabel(
      [old('2026-11-05', 'Base', -29.71)],
      [re('2026-11-05', 'Base', 'AWD Mcd Transportation Fee', -26.1), re('2026-11-05', 'Base', 'Amazon Upstream Processing Fee', -2.8), re('2026-11-05', 'Base', 'Amazon Upstream Storage Transportation Fee', -0.81)],
    );
    expect(plan.replace).toHaveLength(1);
    expect(plan.replace[0].insert.map((r) => r.category).sort()).toEqual(['AWD Mcd Transportation Fee', 'Amazon Upstream Processing Fee', 'Amazon Upstream Storage Transportation Fee']);
  });

  it('an ad invoice and small fees on the same day: all accounted for together', () => {
    const plan = planOverheadRelabel(
      [old('2026-11-04', 'Base', -502.33), old('2026-11-04', 'Tax', -52.76)],
      [re('2026-11-04', 'Base', 'Advertising / PPC', -500.12), re('2026-11-04', 'Base', 'Amazon Upstream Processing Fee', -2.21), re('2026-11-04', 'Tax', 'Advertising Tax', -52.76)],
    );
    expect(plan.replace).toHaveLength(1);
    expect(plan.replace[0].insert).toHaveLength(3);
  });

  it('leaves a day alone when the re-read rows do not account for the stored ones', () => {
    const plan = planOverheadRelabel([old('2026-11-06', 'Base', -155.98)], [re('2026-11-06', 'Base', 'STAR Storage Fee', -100)]);
    expect(plan.replace).toEqual([]);
    expect(plan.skipped[0]).toMatchObject({ date: '2026-11-06', stored: { Base: -155.98 }, reread: { Base: -100 } });
  });

  it('leaves a day alone when Amazon returns nothing for it', () => {
    const plan = planOverheadRelabel([old('2026-11-07', 'Base', -5)], []);
    expect(plan.skipped[0].reason).toMatch(/returned nothing/);
  });

  it('leaves a day alone when it already has rows under the new names (never two rows for one name)', () => {
    const plan = planOverheadRelabel(
      [old('2026-11-08', 'Base', -10), old('2026-11-08', 'Advertising / PPC', -3)],
      [re('2026-11-08', 'Base', 'Advertising / PPC', -10)],
    );
    expect(plan.replace).toEqual([]);
    expect(plan.skipped[0].reason).toMatch(/already has rows under the new names/);
  });

  it('only the legacy bare names are ever removed; other rows and already-named days are untouched', () => {
    const plan = planOverheadRelabel([
      old('2026-11-09', 'FBA Storage Fee', -290.97), old('2026-11-09', 'Advertising / PPC', -500),
      old('2026-11-10', 'Base', -4), old('2026-11-10', 'FBA Storage Fee', -10),
    ], [re('2026-11-10', 'Base', 'Amazon Upstream Processing Fee', -4)]);
    expect(plan.replace.map((r) => r.date)).toEqual(['2026-11-10']);
    expect(plan.replace[0].remove).toEqual([old('2026-11-10', 'Base', -4)]);
  });
});
