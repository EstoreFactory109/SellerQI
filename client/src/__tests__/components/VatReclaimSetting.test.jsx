import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockPut = vi.fn();
vi.mock('../../config/axios.config', () => ({ default: { put: (...a) => mockPut(...a) } }));
import VatReclaimSetting from '../../Components/settings/AccountIntegrations/VatReclaimSetting.jsx';

beforeEach(() => { mockPut.mockReset(); mockPut.mockImplementation(async () => ({ data: {} })); });

describe('VAT/GST setting', () => {
  it('a member is told only the owner can change it', async () => {
    mockPut.mockImplementation(async () => { const e = new Error('Forbidden'); e.response = { status: 403 }; throw e; });
    render(<VatReclaimSetting account={{ country: 'UK', region: 'EU', reclaimsVat: null, defaultReclaimsVat: true }} />);
    fireEvent.click(screen.getByRole('button', { name: "No, it's a cost" }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Only the account owner/);
  });
  it('shows the country default until the seller chooses', () => {
    render(<VatReclaimSetting account={{ country: 'UK', region: 'EU', reclaimsVat: null, defaultReclaimsVat: true }} />);
    expect(screen.getByText(/Using the default for UK: reclaimed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Yes, I get it back' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('saves the choice for that marketplace', async () => {
    mockPut.mockResolvedValue({ data: {} });
    render(<VatReclaimSetting account={{ country: 'UK', region: 'EU', reclaimsVat: null, defaultReclaimsVat: true }} />);
    fireEvent.click(screen.getByRole('button', { name: "No, it's a cost" }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith('/app/token/tax-reclaim', { country: 'UK', region: 'EU', reclaimsVat: false }));
    await waitFor(() => expect(screen.getByRole('button', { name: "No, it's a cost" })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByText(/Your choice/)).toBeInTheDocument();
  });

  it('can go back to the default', async () => {
    mockPut.mockResolvedValue({ data: {} });
    render(<VatReclaimSetting account={{ country: 'US', region: 'NA', reclaimsVat: true, defaultReclaimsVat: false }} />);
    fireEvent.click(screen.getByRole('button', { name: /Use the default for US/ }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith('/app/token/tax-reclaim', { country: 'US', region: 'NA', reclaimsVat: null }));
    await waitFor(() => expect(screen.getByText(/Using the default for US: a cost/)).toBeInTheDocument());
  });

});
