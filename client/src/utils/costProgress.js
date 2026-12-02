/**
 * Progress of entering product costs. "Required" = ACTIVE products (inactive and incomplete
 * listings are shown but optional); a product is costed when its cost is above zero.
 */
export const marketplaceKey = (m) => `${m?.country}:${m?.region}`;

/** { required, costed, missing } over the given marketplaces' products. */
export function summarizeCosts(marketplaces) {
  let required = 0;
  let costed = 0;
  for (const m of marketplaces || []) {
    for (const p of m.products || []) {
      if (!p.active) continue;
      required += 1;
      if (Number(p.cogs) > 0) costed += 1;
    }
  }
  return { required, costed, missing: required - costed };
}

/** The first marketplace (in the given order) that still has an active product without a cost. */
export function firstMarketplaceWithMissing(marketplaces) {
  return (marketplaces || []).find((m) => summarizeCosts([m]).missing > 0) || null;
}
