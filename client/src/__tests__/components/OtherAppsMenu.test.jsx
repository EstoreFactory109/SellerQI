/**
 * The app menu in the top bar: the other tools, named as on the services page, all lead to the services page
 * (same tab) once the eStore Factory sign-in is on; never to the tools' old sign-in sites.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const load = async () => (await import('../../Components/Navigation/OtherAppsMenu.jsx')).default;

describe('OtherAppsMenu', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

  it('sends every tool and "See all tools" to the services page, in the same tab', async () => {
    vi.stubEnv('VITE_ESF_URL', 'https://access.example.com/');
    const Menu = await load();
    render(<Menu />);
    fireEvent.click(screen.getByRole('button', { name: 'Our other tools' }));
    const items = screen.getAllByRole('menuitem');
    expect(items.map((a) => a.textContent)).toEqual(['Amazon Ads Automation Tool', 'Amazon FBA Refunds Tool']);
    for (const a of [...items, screen.getByText('See all tools')]) {
      expect(a.getAttribute('href')).toBe('https://access.example.com/service-selection/');
      expect(a.getAttribute('target')).toBeNull();
    }
    expect(document.body.innerHTML).not.toMatch(/members\.(bidbison|refunzo)\.com/);
  });

  it('without the eStore Factory sign-in: the tools\' own sites, no "See all tools"', async () => {
    vi.stubEnv('VITE_ESF_URL', '');
    const Menu = await load();
    render(<Menu />);
    fireEvent.click(screen.getByRole('button', { name: 'Our other tools' }));
    expect(screen.getAllByRole('menuitem').map((a) => a.getAttribute('href'))).toEqual(['https://bidbison.com/', 'https://www.refunzo.com/']);
    expect(screen.queryByText('See all tools')).toBeNull();
  });
});
