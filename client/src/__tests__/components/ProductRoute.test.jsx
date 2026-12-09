/**
 * /seller-central-checker/<anything> used to open an empty product page. Only a real ASIN opens the product
 * page now; any other address says "Page not found" with a way back to the Dashboard.
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect } from 'vitest';
import ProductRoute from '../../Pages/Products/ProductRoute.jsx';

const renderAt = (url, dashboardPath) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path='/seller-central-checker/:asin' element={<ProductRoute dashboardPath={dashboardPath}><div>PRODUCT PAGE</div></ProductRoute>} />
      </Routes>
    </MemoryRouter>
  );

describe('ProductRoute', () => {
  it('a wrong address shows Page not found with a link to the Dashboard', () => {
    renderAt('/seller-central-checker/reimbursement');
    expect(screen.getByText('Page not found')).toBeInTheDocument();
    expect(screen.getByText('/seller-central-checker/reimbursement')).toBeInTheDocument();
    expect(screen.queryByText('PRODUCT PAGE')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Go to the Dashboard/ })).toHaveAttribute('href', '/seller-central-checker/dashboard');
  });

  it('a real ASIN opens the product page', () => {
    renderAt('/seller-central-checker/B0DG2CXKNZ');
    expect(screen.getByText('PRODUCT PAGE')).toBeInTheDocument();
    expect(screen.queryByText('Page not found')).not.toBeInTheDocument();
  });

  it('the demo links back to the demo Dashboard', () => {
    renderAt('/seller-central-checker/nonsense', '/seller-central-checker-demo/dashboard');
    expect(screen.getByRole('link', { name: /Go to the Dashboard/ })).toHaveAttribute('href', '/seller-central-checker-demo/dashboard');
  });
});
