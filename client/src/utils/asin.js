/**
 * An Amazon ASIN is 10 letters or digits (B0DG2CXKNZ). The product page lives at
 * /seller-central-checker/<asin>, so anything that is not an ASIN in that position is a wrong address.
 */
const ASIN_PATTERN = /^[A-Z0-9]{10}$/i;

export const isAsin = (value) => typeof value === 'string' && ASIN_PATTERN.test(value.trim());
