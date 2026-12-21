import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Landmark, Truck, PackageX, PackageMinus, Trash2, SearchX, Scale } from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { COLORS } from '../Shared/index.js';
import { REFUNZO_CATEGORIES, REIMBURSEMENT_PROMPTS, AMAZON_CONNECTION_PATH, refunzoDaysTotal, refunzoTwelveMonths } from '../../utils/reimbursementWindow.js';
import { openRefunzo, REFUNZO_PITCH } from '../../utils/refunzoLink.js';
import { formatDateDisplay } from '../../utils/dateUtils.js';

/**
 * The Reimbursement page in Refunzo mode (ESF_REFUNZO_REIMBURSEMENTS): a short summary of the money Amazon may owe,
 * and a way to Refunzo, which shows every claim and files them. No claim tables, no CSV, no "file it yourself" steps.
 *
 * - The big number: the estimate for the dates on screen (same window as every other card), and the last 12 months.
 * - Six small boxes: each kind of claim, money and count.
 * - The three biggest claims for the dates on screen (GET /app/reimbursements/top), as proof.
 * - When Refunzo has nothing to show (no connection, access refused, still checking): why, instead of numbers.
 */
const ICONS = { shipment: Truck, lost: PackageX, damaged: PackageMinus, disposed: Trash2, missing: SearchX, underpaid: Scale };
const TITLES = {
  shipment: 'Shipments', lost: 'Lost', damaged: 'Damaged', disposed: 'Disposed', missing: 'Missing', underpaid: 'Underpaid',
};
const PLACE = 'reimbursement_page';

const claimsLabel = (n) => `${Number(n || 0).toLocaleString('en-US')} claim${Number(n) === 1 ? '' : 's'}`;

export default function RefunzoReimbursementSummary({ summary, startDate, endDate, windowLabel, currency = '$' }) {
  const navigate = useNavigate();
  const status = summary?.refunzo?.status || 'ok';
  const usesRefunzo = Boolean(summary?.refunzo?.usesRefunzo);
  const prompt = status === 'ok' ? null : REIMBURSEMENT_PROMPTS[status] || REIMBURSEMENT_PROMPTS.unavailable;

  const money = (v) => `${currency}${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const parts = useMemo(() => REFUNZO_CATEGORIES.map((c) => ({ ...c, ...refunzoDaysTotal(c.block(summary), startDate, endDate) })), [summary, startDate, endDate]);
  const total = useMemo(() => Math.round(parts.reduce((s, p) => s + p.amount, 0) * 100) / 100, [parts]);
  const twelveMonths = useMemo(() => refunzoTwelveMonths(summary), [summary]);

  const [top, setTop] = useState({ loading: true, claims: [] });
  useEffect(() => {
    if (prompt || !startDate || !endDate) { setTop({ loading: false, claims: [] }); return undefined; }
    let cancelled = false;
    setTop((t) => ({ ...t, loading: true }));
    axiosInstance.get('/app/reimbursements/top', { params: { startDate, endDate } })
      .then((res) => { if (!cancelled) setTop({ loading: false, claims: res?.data?.data?.claims || [] }); })
      .catch(() => { if (!cancelled) setTop({ loading: false, claims: [] }); });
    return () => { cancelled = true; };
  }, [summary, startDate, endDate, prompt]);

  const button = (place = PLACE) => (
    <button
      type="button"
      onClick={() => openRefunzo(place, usesRefunzo)}
      className="flex items-center gap-1.5 rounded-lg text-[0.875rem] font-semibold transition-opacity hover:opacity-90"
      style={{ background: COLORS.good, color: '#0B0F14', padding: '9px 16px' }}
      data-testid="refunzo-cta"
    >
      {usesRefunzo ? 'Open Refunzo' : 'Recover it with Refunzo'}
      <ArrowRight className="w-4 h-4" />
    </button>
  );

  if (prompt) {
    return (
      <div className="rounded-xl" style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}`, padding: '18px 20px' }} data-testid="refunzo-prompt">
        <div className="text-[1rem] font-semibold" style={{ color: COLORS.textPrimary, marginBottom: '6px' }}>{prompt.short}</div>
        <p className="text-[0.875rem]" style={{ color: COLORS.textSecondary, margin: 0, maxWidth: '80ch' }}>{prompt.long}</p>
        {prompt.action && (
          <button
            type="button"
            onClick={() => navigate(AMAZON_CONNECTION_PATH)}
            className="mt-3 rounded-lg text-[0.8125rem] font-semibold"
            style={{ background: COLORS.accent, color: '#fff', padding: '8px 14px' }}
          >
            {prompt.action}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col" style={{ gap: '10.8px' }}>
      {/* The big number and the way to Refunzo */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        className="relative overflow-hidden flex items-center justify-between flex-wrap rounded-xl"
        style={{ gap: '18px', background: `linear-gradient(140deg, rgba(18, 183, 106,.10), transparent 65%), ${COLORS.surface}`, border: '1px solid rgba(18, 183, 106,.35)', padding: '18px 22px' }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <Landmark className="w-4 h-4" style={{ color: COLORS.good }} />
            <span className="text-[0.75rem] font-semibold uppercase tracking-wide" style={{ color: COLORS.textSecondary }}>
              Estimated money Amazon may owe you · {windowLabel}
            </span>
          </div>
          <div className="font-bold text-[2.25rem] leading-tight" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }} data-testid="refunzo-total">
            {money(total)}
          </div>
          <div className="text-[0.8125rem]" style={{ color: COLORS.textSecondary, marginTop: '2px' }} data-testid="refunzo-12m">
            In the last 12 months: <span style={{ color: COLORS.textPrimary, fontWeight: 600 }}>{money(twelveMonths)}</span>
          </div>
        </div>
        <div className="flex flex-col items-start" style={{ gap: '6px', maxWidth: '44ch' }}>
          {button()}
          <span className="text-[0.75rem]" style={{ color: COLORS.textSecondary }}>{REFUNZO_PITCH}</span>
        </div>
      </motion.div>

      {/* One small box per kind of claim */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6" style={{ gap: '10.8px' }}>
        {parts.map((p) => {
          const Icon = ICONS[p.key];
          return (
            <div key={p.key} className="rounded-xl" style={{ background: COLORS.surface, border: '1px dashed #3A4352', padding: '9px 12.6px' }} data-testid={`refunzo-box-${p.key}`}>
              <div className="flex items-center gap-2 mb-1">
                <Icon className="w-4 h-4 flex-shrink-0" style={{ color: COLORS.textMuted }} />
                <div className="text-[0.6875rem] font-semibold uppercase tracking-wide" style={{ color: COLORS.textSecondary }}>{TITLES[p.key]}</div>
              </div>
              <div className="font-bold text-[1.1875rem] truncate" style={{ color: COLORS.textPrimary, fontVariantNumeric: 'tabular-nums' }}>{money(p.amount)}</div>
              <div className="text-xs mt-0.5" style={{ color: COLORS.textSecondary }}>{claimsLabel(p.count)}</div>
            </div>
          );
        })}
      </div>

      {/* The biggest claims, as proof */}
      <div className="rounded-xl" style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}`, padding: '14px 18px' }}>
        <div className="flex items-center justify-between flex-wrap gap-2" style={{ marginBottom: '8px' }}>
          <div className="text-[0.9375rem] font-semibold" style={{ color: COLORS.textPrimary }}>Biggest claims found</div>
          <button type="button" onClick={() => openRefunzo('reimbursement_page_claims', usesRefunzo)} className="text-[0.8125rem] font-semibold" style={{ color: COLORS.accent }}>
            See every claim in Refunzo →
          </button>
        </div>
        {top.loading ? (
          <div className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>Loading…</div>
        ) : top.claims.length === 0 ? (
          <div className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }} data-testid="refunzo-no-claims">No claims found for {windowLabel}.</div>
        ) : (
          <ul className="flex flex-col" style={{ gap: '2px', margin: 0, padding: 0, listStyle: 'none' }} data-testid="refunzo-top-claims">
            {top.claims.map((c, i) => (
              <li key={`${c.kind}-${c.title}-${i}`} className="flex items-center justify-between gap-4" style={{ padding: '8px 0', borderTop: i ? `1px solid ${COLORS.border}` : 'none' }}>
                <div className="min-w-0">
                  <div className="text-[0.875rem] font-medium truncate" style={{ color: COLORS.textPrimary }}>{c.title}</div>
                  <div className="text-[0.75rem]" style={{ color: COLORS.textSecondary }}>
                    {c.detail}{' · '}{c.date ? formatDateDisplay(c.date) : 'running balance'}
                  </div>
                </div>
                <div className="text-[0.9375rem] font-bold flex-shrink-0" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }}>~{money(c.amount)}</div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="text-[0.75rem]" style={{ color: COLORS.textMuted, margin: 0 }}>
        All amounts are estimates until Amazon confirms them. Each claim counts on the day it happened; lost inventory and shipments without a date are running balances, so they count in every date range.
      </p>
    </div>
  );
}
