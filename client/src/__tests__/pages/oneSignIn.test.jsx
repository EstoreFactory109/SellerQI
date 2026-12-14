/**
 * One sign-in page for everyone: once the eStore Factory pages are on (VITE_ESF_URL), the dashboard's own admin and staff
 * login screens send people to its sign-in page instead of showing a form.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

describe('admin and staff login screens', () => {
  let replace;
  beforeEach(() => {
    vi.resetModules();
    replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  for (const [name, path] of [['admin login', '../../Pages/Auth/AdminLogin.jsx'], ['staff portal login', '../../Pages/ESF/EsfLogin.jsx']]) {
    it(`${name} goes to the eStore Factory sign-in page when it is on`, async () => {
      vi.stubEnv('VITE_ESF_URL', 'https://www.example.com/');
      const { default: Screen } = await import(path);
      const { container } = render(<MemoryRouter><Screen /></MemoryRouter>);
      expect(replace).toHaveBeenCalledWith('https://www.example.com/sign-in/');
      expect(container.querySelector('form')).toBeNull();
    });

    it(`${name} shows its own form without the eStore Factory pages`, async () => {
      vi.stubEnv('VITE_ESF_URL', '');
      const { default: Screen } = await import(path);
      const { container } = render(<MemoryRouter><Screen /></MemoryRouter>);
      expect(replace).not.toHaveBeenCalled();
      expect(container.querySelector('form')).not.toBeNull();
    });
  }
});
