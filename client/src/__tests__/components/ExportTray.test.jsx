import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

const mockGet = vi.fn();
const mockDownload = vi.fn();
vi.mock('../../config/axios.config.js', () => ({ default: { get: (...a) => mockGet(...a), post: vi.fn() } }));
vi.mock('../../utils/downloadFile.js', () => ({ default: (...a) => mockDownload(...a) }));

const { default: exportsReducer } = await import('../../redux/slices/exportsSlice.js');
const { default: notificationsReducer } = await import('../../redux/slices/notificationsSlice.js');
const { default: ExportTray } = await import('../../Components/Exports/ExportTray.jsx');

const renderTray = (exportsList, enabled = true) => {
  mockGet.mockResolvedValue({ data: { data: { enabled, exports: exportsList } } });
  const store = configureStore({ reducer: { exports: exportsReducer, notifications: notificationsReducer } });
  render(<Provider store={store}><ExportTray /></Provider>);
  return store;
};

const base = { id: 'e1', kind: 'your-products', fileName: 'Your_Products_Report_US_2026-12-10.csv', progress: { stage: '', rowsDone: 0 } };

beforeEach(() => { mockGet.mockReset(); mockDownload.mockReset(); });

describe('ExportTray', () => {
  it('shows nothing when the feature is off', async () => {
    renderTray([], false);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(screen.queryByTestId('export-tray')).toBeNull();
  });

  it('shows progress while a report is being built, and says the seller can leave', async () => {
    renderTray([{ ...base, status: 'running', progress: { stage: 'Optimization', rowsDone: 12000 } }]);
    expect(await screen.findByTestId('export-running')).toBeTruthy();
    expect(screen.getByText(/Optimization/)).toBeTruthy();
    expect(screen.getByText(/12,000 rows/)).toBeTruthy();
    expect(screen.getByText(/close the browser/)).toBeTruthy();
  });

  it('a ready report shows until when it is available and downloads from the server', async () => {
    renderTray([{ ...base, status: 'ready', expiresAt: new Date(Date.now() + 3600000).toISOString() }]);
    const button = await screen.findByRole('button', { name: /Download/ });
    expect(screen.getByText(/Available until/)).toBeTruthy();
    mockDownload.mockResolvedValue();
    fireEvent.click(button);
    await waitFor(() => expect(mockDownload).toHaveBeenCalledWith('/api/exports/e1/download', 'Your_Products_Report_US_2026-12-10.csv'));
  });

  it('an expired download says so instead of failing silently', async () => {
    renderTray([{ ...base, status: 'ready', expiresAt: new Date(Date.now() + 3600000).toISOString() }]);
    mockDownload.mockRejectedValue({ response: { status: 410 } });
    fireEvent.click(await screen.findByRole('button', { name: /Download/ }));
    expect(await screen.findByText(/has expired/)).toBeTruthy();
  });

  it('a failed report shows the reason and can be dismissed', async () => {
    renderTray([{ ...base, status: 'failed', error: 'Please narrow it down.' }]);
    expect(await screen.findByText('Please narrow it down.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByTestId('export-tray')).toBeNull());
  });

  it('adds a bell notification once when a running report becomes ready', async () => {
    const store = renderTray([{ ...base, status: 'running' }]);
    await screen.findByTestId('export-running');
    mockGet.mockResolvedValue({ data: { data: { enabled: true, exports: [{ ...base, status: 'ready', expiresAt: new Date(Date.now() + 3600000).toISOString() }] } } });
    const { fetchExports } = await import('../../redux/slices/exportsSlice.js');
    await store.dispatch(fetchExports());
    await waitFor(() => expect(store.getState().notifications.notifications.filter((n) => n.type === 'export')).toHaveLength(1));
    await store.dispatch(fetchExports());
    expect(store.getState().notifications.notifications.filter((n) => n.type === 'export')).toHaveLength(1);
  });

  it('a report that was already ready when the app opened does not ring the bell', async () => {
    const store = renderTray([{ ...base, status: 'ready', expiresAt: new Date(Date.now() + 3600000).toISOString() }]);
    await screen.findByTestId('export-ready');
    expect(store.getState().notifications.notifications.filter((n) => n.type === 'export')).toHaveLength(0);
  });
});
