import { useEffect, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { fetchProductNames, missingProductNameAsins } from '../redux/slices/PageDataSlice.js';

const EMPTY = [];

/**
 * Product details (asin, sku, itemName, title, status, brand, price) for the given ASINs, for
 * showing names. Only ASINs not asked for before are requested, so the list grows as a page
 * shows more rows. Returns the known products for those ASINs (an ASIN Amazon no longer lists
 * is simply absent).
 *
 * @param {string[]} asins - the ASINs the page shows; pass a memoized array
 */
export default function useProductNames(asins) {
    const dispatch = useDispatch();
    const byAsin = useSelector((state) => state.pageData?.productNames?.byAsin);
    const requested = useSelector((state) => state.pageData?.productNames?.requested);

    useEffect(() => {
        const missing = missingProductNameAsins(asins, requested);
        if (missing.length > 0) dispatch(fetchProductNames({ asins: missing }));
    }, [asins, requested, dispatch]);

    const products = useMemo(() => {
        if (!byAsin || !Array.isArray(asins) || asins.length === 0) return EMPTY;
        const out = [];
        for (const asin of new Set(asins)) if (byAsin[asin]) out.push(byAsin[asin]);
        return out;
    }, [asins, byAsin]);

    return { products };
}
