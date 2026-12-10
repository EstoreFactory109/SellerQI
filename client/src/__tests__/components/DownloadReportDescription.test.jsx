import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import DownloadReport from '../../Components/DownloadReport/DownloadReport.jsx';

describe('Export menu', () => {
  it('says what the file contains when the page gives a description', () => {
    render(<DownloadReport buttonText="Export report" data={[[1]]} description="The cards on this page, for Nov 6, 2026 - Dec 5, 2026." />);
    fireEvent.click(screen.getByRole('button', { name: /Export report/ }));
    expect(screen.getByTestId('export-description').textContent).toContain('Nov 6, 2026 - Dec 5, 2026');
    expect(screen.getByText('Download as CSV')).toBeTruthy();
    expect(screen.getByText('Download as Excel')).toBeTruthy();
  });

  it('keeps the plain menu when there is no description', () => {
    render(<DownloadReport buttonText="Export" data={[[1]]} />);
    fireEvent.click(screen.getByRole('button', { name: /Export/ }));
    expect(screen.queryByTestId('export-description')).toBeNull();
  });
});
