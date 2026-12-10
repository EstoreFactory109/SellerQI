import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import NavSearch, { getMatches } from '../../Components/Navigation/NavSearch.jsx';
import { SEARCHABLE_PAGES } from '../../Components/Navigation/searchablePages.js';

const top = (q) => getMatches(q)[0];

describe('sidebar search: finds pages, tabs, sections and settings', () => {
  it('"sellable products" opens the Sellable listings tab of Your Products', () => {
    expect(top('sellable products').path).toBe('/seller-central-checker/your-products?tab=active');
    expect(top('sellable').label).toBe('Sellable listings');
    expect(top('active listings').path).toContain('tab=active');
  });

  it('finds each Your Products tab by what is in it', () => {
    expect(top('non sellable').path).toContain('tab=nonSellable');
    expect(top('suppressed').path).toContain('tab=nonSellable');
    expect(top('a+ content').path).toContain('tab=withoutAPlus');
    expect(top('not advertised').path).toContain('tab=notTargetedInAds');
    expect(top('growth opportunities').path).toContain('tab=optimization');
  });

  it('finds sections inside a page and sends you to that page', () => {
    expect(top('shipment discrepancy')).toMatchObject({ label: 'Shipment Discrepancy', path: '/seller-central-checker/reimbursement-dashboard' });
    expect(top('lost inventory').path).toBe('/seller-central-checker/reimbursement-dashboard');
    expect(top('export report').path).toBe('/seller-central-checker/dashboard');
    expect(top('cogs').path).toBe('/seller-central-checker/dashboard');
  });

  it('finds settings and help by what they do', () => {
    expect(top('invite').path).toBe('/seller-central-checker/settings?tab=members');
    expect(top('profile photo').path).toBe('/seller-central-checker/settings?tab=profile');
    expect(top('connect amazon').path).toBe('/seller-central-checker/settings?tab=account-integration');
    expect(top('talk to someone').path).toBe('/seller-central-checker/consultation');
  });

  it('opens Tasks on the right view', () => {
    expect(top('completed tasks').path).toBe('/seller-central-checker/tasks?status=completed');
    expect(top('tasks').path).toBe('/seller-central-checker/tasks');
  });

  it('still finds the pages themselves, and a typo still finds them', () => {
    expect(top('dashboard').label).toBe('Dashboard');
    expect(top('reimbursement').label).toBe('Reimbursement');
    expect(top('reimbursment').label).toBe('Reimbursement');
    expect(top('your products').label).toBe('Your Products');
  });

  it('returns nothing for an empty or unrelated query', () => {
    expect(getMatches('')).toEqual([]);
    expect(getMatches('zzzqqqxxx')).toEqual([]);
  });

  it('has no duplicate entries and every tab link points at a real tab', () => {
    const keys = SEARCHABLE_PAGES.map((e) => `${e.label}|${e.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    const productTabs = ['topProductsToFix', 'active', 'optimization', 'withoutAPlus', 'notTargetedInAds', 'nonSellable'];
    SEARCHABLE_PAGES.filter((e) => e.path.includes('/your-products?tab=')).forEach((e) => {
      expect(productTabs).toContain(new URLSearchParams(e.path.split('?')[1]).get('tab'));
    });
    SEARCHABLE_PAGES.forEach((e) => { expect(e.hint).toBeTruthy(); expect(e.keywords.length).toBeGreaterThan(0); });
  });
});

describe('<NavSearch />', () => {
  const Where = () => { const l = useLocation(); return <div data-testid='where'>{l.pathname + l.search}</div>; };

  it('shows where each result lives and opens it on the right tab', async () => {
    render(<MemoryRouter><NavSearch /><Where /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText(/Search pages, tabs, settings/), { target: { value: 'sellable products' } });
    const row = await screen.findByText('Sellable listings', {}, { timeout: 2000 });
    expect(screen.getByText(/· Your Products tab/)).toBeInTheDocument();
    fireEvent.click(row);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/seller-central-checker\/your-products\?tab=active&searchArrival=1$/));
  });

  it('Enter opens the first result', async () => {
    render(<MemoryRouter><NavSearch /><Where /></MemoryRouter>);
    const input = screen.getByPlaceholderText(/Search pages, tabs, settings/);
    fireEvent.change(input, { target: { value: 'shipment discrepancy' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('/reimbursement-dashboard'));
  });
});
