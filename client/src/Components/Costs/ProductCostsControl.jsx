import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Tags } from 'lucide-react';
import { COLORS } from '../Shared/index.js';
import CostsModal from './CostsModal.jsx';
import { fetchCostProducts } from '../../redux/slices/productCostsSlice.js';
import { summarizeCosts, firstMarketplaceWithMissing, marketplaceKey } from '../../utils/costProgress.js';
import { OPEN_COSTS_EVENT } from '../../utils/costsModal.js';

const NONE = [];

// Opened by itself once per time the APP is opened (a fresh load of the page: opening the app,
// a new tab, a reload) — not on every trip back to the Dashboard, which would be a nuisance.
// A module variable lives exactly that long: it survives in-app navigation and resets on a load.
let promptedThisAppOpen = false;
/** For tests: behave as if the app had just been opened. */
export const resetCostsPromptForTests = () => { promptedThisAppOpen = false; };

/**
 * The "Product costs" button and its popup, for the Dashboard.
 *
 * It loads the seller's products whenever the Dashboard is shown and, the first time the Dashboard
 * is shown after the app is opened, opens the popup on its own while any ACTIVE product still has
 * no cost. Closing it keeps it closed until the app is opened again (coming back to the Dashboard
 * does not reopen it); it keeps coming back on each app open until the costs are in. Not opened by
 * itself for staff / member sessions, who must not be prompted to edit the owner's data. The
 * button opens it any time, for editing.
 *
 * @param {boolean} props.autoOpen  false on pages that only offer the button (the Profitability page).
 * @param {boolean} props.isAll  the All-marketplaces view: one tab per marketplace; otherwise
 *                               only the marketplace the page is on, no tabs.
 */
export default function ProductCostsControl({ isAll = false, autoOpen = true }) {
  const dispatch = useDispatch();
  const user = useSelector((s) => s.Auth?.user);
  const selected = useSelector((s) => s.marketplace?.selected);
  const all = useSelector((s) => s.productCosts?.marketplaces) || NONE;
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const autoChecked = useRef(false);

  useEffect(() => {
    let cancelled = false;
    dispatch(fetchCostProducts()).finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [dispatch]);

  const visible = useMemo(
    () => (isAll ? all : all.filter((m) => m.country === selected?.country && m.region === selected?.region)),
    [isAll, all, selected?.country, selected?.region],
  );
  const summary = useMemo(() => summarizeCosts(visible), [visible]);
  const initialKey = useMemo(() => {
    const m = firstMarketplaceWithMissing(visible) || visible[0];
    return m ? marketplaceKey(m) : null;
  }, [visible]);

  const prompted = !(user?.isSuperAdminSession === true || user?.accessType === 'superAdmin' || user?.isMemberSession === true);

  // Once per app open, as soon as this visit's products are in.
  useEffect(() => {
    if (!loaded || autoChecked.current) return;
    autoChecked.current = true;
    if (autoOpen && prompted && !promptedThisAppOpen && summary.missing > 0) {
      promptedThisAppOpen = true;
      setOpen(true);
    }
  }, [loaded, autoOpen, prompted, summary.missing]);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_COSTS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_COSTS_EVENT, onOpen);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-[13px] font-medium transition-colors"
        style={{ background: COLORS.surface, borderColor: COLORS.border, color: COLORS.textPrimary }}
      >
        <Tags size={14} />
        Product costs
        {loaded && summary.required > 0 && (
          <span
            className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full"
            style={{ background: summary.missing > 0 ? 'rgba(247, 144, 9,.15)' : 'rgba(18, 183, 106,.15)', color: summary.missing > 0 ? COLORS.watch : COLORS.good }}
            data-testid="costs-badge"
          >
            {summary.missing > 0 ? `${summary.missing} missing` : 'Complete'}
          </span>
        )}
      </button>
      <CostsModal open={open} onClose={() => setOpen(false)} marketplaces={visible} initialKey={initialKey} />
    </>
  );
}
