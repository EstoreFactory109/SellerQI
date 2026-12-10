/**
 * Account & Settings > Support: the form already knows who is signed in (name and email prefilled, still editable),
 * and the page says which of the three ways to get help to use.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../config/axios.config', () => ({ default: { post: vi.fn() } }));

import Support from '../../Components/settings/Support/Support.jsx';
import { supportPrefill, openChat } from '../../utils/supportPrefill.js';

const renderSupport = (user) => {
  const store = configureStore({ reducer: { Auth: () => ({ user, isAuthenticated: !!user }) } });
  return render(<Provider store={store}><MemoryRouter><Support /></MemoryRouter></Provider>);
};

describe('supportPrefill', () => {
  it('joins first and last name and trims the email', () => {
    expect(supportPrefill({ firstName: ' Kulture ', lastName: 'Games', email: ' a@b.co ' })).toEqual({ name: 'Kulture Games', email: 'a@b.co' });
  });
  it('handles a missing last name or no user at all', () => {
    expect(supportPrefill({ firstName: 'Ann', email: 'a@b.co' })).toEqual({ name: 'Ann', email: 'a@b.co' });
    expect(supportPrefill(null)).toEqual({ name: '', email: '' });
    expect(supportPrefill(undefined)).toEqual({ name: '', email: '' });
  });
});

describe('Support form', () => {
  afterEach(() => { delete window.Tawk_API; });

  it('is prefilled with the signed-in seller\'s name and email', () => {
    renderSupport({ firstName: 'Kulture', lastName: 'Games', email: 'owner@kulture.example' });
    expect(screen.getByDisplayValue('Kulture Games')).toBeTruthy();
    expect(screen.getByDisplayValue('owner@kulture.example')).toBeTruthy();
  });

  it('stays blank and editable when no user is known', () => {
    renderSupport(null);
    const name = document.querySelector('input[name="name"]');
    expect(name.value).toBe('');
  });

  it('the seller can still change the prefilled name', async () => {
    renderSupport({ firstName: 'Kulture', lastName: 'Games', email: 'owner@kulture.example' });
    const name = document.querySelector('input[name="name"]');
    fireEvent.change(name, { target: { value: 'Someone Else' } });
    expect(name.value).toBe('Someone Else');
  });

  it('says which way to get help to use, and the chat button opens the chat bubble', () => {
    const maximize = vi.fn();
    window.Tawk_API = { maximize };
    renderSupport({ firstName: 'A', email: 'a@b.co' });
    const box = screen.getByTestId('help-options');
    expect(box.textContent).toContain('Chat with us');
    expect(box.textContent).toContain('Send a message');
    expect(box.textContent).toContain('Book a call');
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(maximize).toHaveBeenCalled();
  });

  it('tells the seller when the chat could not open', () => {
    renderSupport({ firstName: 'A', email: 'a@b.co' });
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(screen.getByText(/chat could not open/i)).toBeTruthy();
    expect(openChat()).toBe(false);
  });
});
