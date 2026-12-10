import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DownloadReport from '../../Components/DownloadReport/DownloadReport.jsx';

const open = (label) => {
  fireEvent.click(screen.getByRole('button', { name: /Export/ }));
  fireEvent.click(screen.getByText(label));
};

describe('Export menu with a background export', () => {
  it('a small report is built in the browser as before (no prompt)', async () => {
    const start = vi.fn();
    const prepare = vi.fn(async () => null); // null = the page already said why; nothing is downloaded
    render(<DownloadReport buttonText="Export" prepareDataFunc={prepare} backgroundExport={{ estimatedRows: 100, threshold: 5000, start }} />);
    open('Download as CSV');
    await waitFor(() => expect(prepare).toHaveBeenCalled());
    expect(screen.queryByTestId('background-export-dialog')).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it('a large report asks first and never builds in the browser', async () => {
    const start = vi.fn(async () => ({ ok: true }));
    const prepare = vi.fn();
    render(<DownloadReport buttonText="Export" prepareDataFunc={prepare} backgroundExport={{ estimatedRows: 26000, threshold: 5000, start }} />);
    open('Download as CSV');
    const dialog = screen.getByTestId('background-export-dialog');
    expect(dialog.textContent).toContain('26,000');
    expect(dialog.textContent).toContain('close the browser');
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Prepare CSV report/ }));
    await waitFor(() => expect(start).toHaveBeenCalledWith('csv'));
    await waitFor(() => expect(screen.queryByTestId('background-export-dialog')).toBeNull());
  });

  it('Excel is passed through as xlsx, with a CSV hint for very large files', async () => {
    const start = vi.fn(async () => ({ ok: true }));
    render(<DownloadReport buttonText="Export" prepareDataFunc={vi.fn()} backgroundExport={{ estimatedRows: 150000, threshold: 5000, start }} />);
    open('Download as Excel');
    expect(screen.getByText(/CSV is recommended/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Prepare Excel report/ }));
    await waitFor(() => expect(start).toHaveBeenCalledWith('xlsx'));
  });

  it('a refused start keeps the dialog open with the reason', async () => {
    const start = vi.fn(async () => ({ ok: false, error: 'You can prepare up to 3 reports an hour.' }));
    render(<DownloadReport buttonText="Export" prepareDataFunc={vi.fn()} backgroundExport={{ estimatedRows: 9000, threshold: 5000, start }} />);
    open('Download as CSV');
    fireEvent.click(screen.getByRole('button', { name: /Prepare CSV report/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('3 reports an hour');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('background-export-dialog')).toBeNull();
  });

  it('with no background export (feature off) it behaves exactly as before', async () => {
    const prepare = vi.fn(async () => null);
    render(<DownloadReport buttonText="Export" prepareDataFunc={prepare} backgroundExport={null} />);
    open('Download as CSV');
    await waitFor(() => expect(prepare).toHaveBeenCalled());
  });
});
