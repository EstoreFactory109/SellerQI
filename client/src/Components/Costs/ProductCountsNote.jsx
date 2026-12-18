import React from 'react';
import { COLORS, InfoTooltip } from '../Shared/index.js';

const plural = (n, one, many) => `${Number(n).toLocaleString()} ${Number(n) === 1 ? one : many}`;

/**
 * "36 products in this marketplace · 29 sold in this period" — said plainly, because the two
 * numbers differ and sellers kept asking which is which. Products are counted once each (ASIN),
 * not per listing/SKU. `sold` is hidden until it is known (finance data still loading / none).
 */
export default function ProductCountsNote({ total: totalProp, sold, listings, showMarketplace = true, period = '', notListed = 0, fixedPeriod = false }) {
  const hasSold = Number.isFinite(Number(sold)) && sold != null;
  let total = Number.isFinite(Number(totalProp)) && totalProp != null ? Number(totalProp) : null;
  // A "0 products" next to products that sold only means the product list has not been loaded for
  // this marketplace yet: say nothing about the total rather than something impossible. A total below
  // the sold count is shown as it is (it used to be raised to the sold count, which hid a product list
  // that was missing products); the hint says why the two can differ.
  if (total === 0 && hasSold && Number(sold) > 0) total = null;
  const hasTotal = total != null;
  const soldBeyondList = hasTotal && hasSold && Number(sold) > total;
  if (!hasTotal && !hasSold) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: COLORS.textSecondary }} data-testid="product-counts-note">
      <span>
        {hasTotal && (
          <>
            <strong style={{ color: COLORS.textPrimary }}>{plural(total, 'product', 'products')}</strong>
            {/* The Your Products page counts listings (one per SKU); say so when that is a different number. */}
            {Number(listings) > total ? ` (${plural(listings, 'listing', 'listings')})` : ''}
            {showMarketplace ? (soldBeyondList ? ' in your listings' : ' in this marketplace') : ''}
          </>
        )}
        {hasTotal && hasSold && ' · '}
        {hasSold && (
          <>
            <strong style={{ color: COLORS.textPrimary }}>{Number(sold).toLocaleString()}</strong>
            {period ? ` sold in ${period}` : ' sold in this period'}
            {/* A page without a date picker (Your Products): its period is not the dates picked at the top. */}
            {fixedPeriod && period ? ' (default period, not the dates picked at the top)' : ''}
            {soldBeyondList && Number(notListed) > 0 ? ` (${Number(notListed).toLocaleString()} not in your listings)` : ''}
          </>
        )}
      </span>
      <InfoTooltip text={soldBeyondList
        ? 'More products sold than are in your listings: some products that sold are no longer listed (deleted) or have not been synced yet. Products are counted once each, however many listings (SKUs) they have.'
        : 'Products are counted once each, however many listings (SKUs) they have. The products that sold in the selected dates are the ones that change your profit, so those are the costs that matter first.'} position="left" />
    </span>
  );
}
