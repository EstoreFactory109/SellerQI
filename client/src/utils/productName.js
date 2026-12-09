/**
 * The name to show for a product row. A product we have no title for used to read "Product B0DG2CXKNZ",
 * which looks like a name; it now says the title is missing.
 */
export const MISSING_TITLE_PREFIX = 'Title missing';

export const missingTitleLabel = (asin) => (asin ? `${MISSING_TITLE_PREFIX} (${asin})` : MISSING_TITLE_PREFIX);

/** True for a placeholder (the old "Product <ASIN>" fallback or "Title missing (...)"), not a real title. */
export const isPlaceholderName = (name) => {
  const s = typeof name === 'string' ? name.trim() : '';
  return !s || s.startsWith(MISSING_TITLE_PREFIX) || /^Product [A-Z0-9]{10}$/i.test(s);
};

/** The real name when there is one, otherwise "Title missing (ASIN)". */
export function displayProductName(name, asin) {
  const s = typeof name === 'string' ? name.trim() : '';
  return s || missingTitleLabel(asin);
}
