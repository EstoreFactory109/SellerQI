/** The Amazon error page reads what the backend's /auth/callback puts in the address. */
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import AuthError from '../../Pages/Auth/AuthError.jsx';

const renderAt = (entry) => render(
  <MemoryRouter initialEntries={[entry]}>
    <Routes><Route path="/auth-error" element={<AuthError />} /></Routes>
  </MemoryRouter>
);

describe('AuthError', () => {
  it('shows the reason and code from the address, and no retry for an account connected elsewhere', () => {
    renderAt('/auth-error?error=This%20seller%20account%20is%20already%20connected&code=409&retry=false');
    expect(screen.getByText('This seller account is already connected')).toBeInTheDocument();
    expect(screen.getByText(/Error code: 409/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try connecting again/i })).not.toBeInTheDocument();
  });

  it('falls back to a general message and offers a retry', () => {
    renderAt('/auth-error');
    expect(screen.getByText(/Something went wrong while connecting to Amazon/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try connecting again/i })).toBeInTheDocument();
  });
});
