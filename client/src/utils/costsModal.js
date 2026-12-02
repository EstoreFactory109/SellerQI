/** Anything on a page can ask the product-costs popup (ProductCostsControl) to open. */
export const OPEN_COSTS_EVENT = 'sqi:open-costs';

export const openCostsModal = (detail = {}) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(OPEN_COSTS_EVENT, { detail }));
};
