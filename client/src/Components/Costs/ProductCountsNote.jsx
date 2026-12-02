import React from 'react';
import { COLORS, InfoTooltip } from '../Shared/index.js';

const plural = (n, one, many) => `${Number(n).toLocaleString()} ${Number(n) === 1 ? one : many}`;

/**
 * "36 products in this marketplace · 29 sold in this period" — said plainly, because the two
 * numbers differ and sellers kept asking which is which. Products are counted once each (ASIN),
 * not per listing/SKU. `sold` is hidden until it is known (finance data still loading / none).
 */
export default function ProductCountsNote({ total: totalProp, sold, listings, showMarketplace = true }) {
  const hasSold = Number.isFinite(Number(sold)) && sold != null;
  let total = Number.isFinite(Number(totalProp)) && totalProp != null ? Number(totalProp) : null;
  // Products that sold are products in the marketplace, so the total can never be below them. A "0
  // products" next to products that sold only means the product list has not been loaded for this
  // marketplace yet: say nothing about the total rather than something impossible.
  if (total != null && hasSold && Number(sold) > 0) {
    if (total === 0) total = null;
    else if (total < Number(sold)) total = Number(sold);
  }
  const hasTotal = total != null;
  if (!hasTotal && !hasSold) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: COLORS.textSecondary }} data-testid="product-counts-note">
      <span>
        {hasTotal && (
          <>
            <strong style={{ color: COLORS.textPrimary }}>{plural(total, 'product', 'products')}</strong>
            {/* The Your Products page counts listings (one per SKU); say so when that is a different number. */}
            {Number(listings) > total ? ` (${plural(listings, 'listing', 'listings')})` : ''}
            {showMarketplace ? ' in this marketplace' : ''}
          </>
        )}
        {hasTotal && hasSold && ' · '}
        {hasSold && (
          <>
            <strong style={{ color: COLORS.textPrimary }}>{Number(sold).toLocaleString()}</strong>
            {' sold in this period'}
          </>
        )}
      </span>
      <InfoTooltip text="Products are counted once each, however many listings (SKUs) they have. The products that sold in the selected dates are the ones that change your profit, so those are the costs that matter first." position="left" />
    </span>
  );
}
