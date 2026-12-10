import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import BrandSplash, { splashPhaseMs, SPLASH_CYCLE_MS } from '../../Components/Loader/BrandSplash.jsx';

const delayOf = (container) => container.querySelector('svg').style.getPropertyValue('--bb-splash-delay');

describe('BrandSplash', () => {
  beforeEach(() => { delete window.__splashT0; });

  it('draws the eStore Factory logo and announces it', () => {
    const { container, getByRole } = render(<BrandSplash />);
    expect(getByRole('status')).toHaveAttribute('aria-label', 'eStore Factory is loading');
    expect(container.querySelectorAll('svg path').length).toBeGreaterThan(0);
    expect(container.textContent).not.toMatch(/SellerQI/);
  });

  it('measures how far into its drawing the first splash is, wrapping every full cycle', () => {
    window.__splashT0 = 1000;
    expect(splashPhaseMs(1000)).toBe(0);
    expect(splashPhaseMs(1000 + 1800)).toBe(1800);
    expect(splashPhaseMs(1000 + SPLASH_CYCLE_MS + 700)).toBe(700);
  });

  it('starts the clock at the first splash when index.html has not', () => {
    expect(window.__splashT0).toBeUndefined();
    expect(splashPhaseMs(5000)).toBe(0);
    expect(window.__splashT0).toBe(5000);
    expect(splashPhaseMs(5400)).toBe(400);
  });

  it('a splash that appears later carries on from the earlier one instead of starting over', () => {
    window.__splashT0 = performance.now() - 1200;
    const { container } = render(<BrandSplash />);
    const ms = Number(delayOf(container).replace('ms', ''));
    expect(ms).toBeLessThanOrEqual(-1200);
    expect(ms).toBeGreaterThan(-1500);
  });

  it('keeps its position when it re-renders (the delay is fixed on first mount)', () => {
    window.__splashT0 = performance.now() - 900;
    const { container, rerender } = render(<BrandSplash />);
    const first = delayOf(container);
    rerender(<BrandSplash done />);
    expect(delayOf(container)).toBe(first);
  });
});
