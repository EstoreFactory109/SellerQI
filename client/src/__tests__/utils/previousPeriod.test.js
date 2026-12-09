import { describe, it, expect } from 'vitest';
import { previousWindow, pctChange, changeTone, formatChange, ppcMetricsOf } from '../../utils/previousPeriod.js';

describe('previousWindow', () => {
  it('is the same number of days, ending the day before the start', () => {
    expect(previousWindow('2026-11-09', '2026-12-08')).toEqual({ startDate: '2026-10-10', endDate: '2026-11-08', days: 30 });
    expect(previousWindow('2026-12-02', '2026-12-08')).toEqual({ startDate: '2026-11-25', endDate: '2026-12-01', days: 7 });
  });
  it('crosses a year end and a single day', () => {
    expect(previousWindow('2027-01-01', '2027-01-07')).toEqual({ startDate: '2026-12-25', endDate: '2026-12-31', days: 7 });
    expect(previousWindow('2026-12-08', '2026-12-08')).toEqual({ startDate: '2026-12-07', endDate: '2026-12-07', days: 1 });
  });
  it('null without usable dates', () => {
    expect(previousWindow(null, '2026-12-08')).toBeNull();
    expect(previousWindow('2026-12-09', '2026-12-08')).toBeNull();
  });
});

describe('pctChange / changeTone', () => {
  it('percent change, null when there is nothing to compare with', () => {
    expect(pctChange(120, 100)).toBeCloseTo(20);
    expect(pctChange(80, 100)).toBeCloseTo(-20);
    expect(pctChange(5, 0)).toBeNull();
    expect(pctChange(null, 10)).toBeNull();
    expect(pctChange(10, undefined)).toBeNull();
  });
  it('good / bad depends on which way is good news', () => {
    expect(changeTone(10, 'up')).toBe('good');
    expect(changeTone(-10, 'up')).toBe('bad');
    expect(changeTone(10, 'down')).toBe('bad');   // ACoS up
    expect(changeTone(-10, 'down')).toBe('good'); // ACoS down
    expect(changeTone(0, 'up')).toBe('flat');
    expect(changeTone(null, 'up')).toBeNull();
  });
  it('formats the size without a sign', () => {
    expect(formatChange(-12.34)).toBe('12.3%');
    expect(formatChange(250.4)).toBe('250%');
    expect(formatChange(2500)).toBe('2.5k%');
  });
});

describe('ppcMetricsOf', () => {
  it('works out ACoS, CTR, CPC and ROAS like the Ads cards do', () => {
    const m = ppcMetricsOf({ spend: 100, sales: 400, impressions: 10000, clicks: 200, unitsSold: 30, orders: 25, totalSales: 2000 });
    expect(m.acos).toBeCloseTo(25);
    expect(m.ctr).toBeCloseTo(2);
    expect(m.cpc).toBeCloseTo(0.5);
    expect(m.roas).toBeCloseTo(4);
    expect(m.tacos).toBeCloseTo(5);
    expect(m.orders).toBe(25);
  });
  it('no total sales = no TACoS, never 0% or Infinity', () => {
    expect(ppcMetricsOf({ spend: 100, sales: 400 }).tacos).toBeNull();
  });
  it('null for no summary', () => {
    expect(ppcMetricsOf(null)).toBeNull();
  });
});
