import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { X, Download, Upload, Check, ImageOff, Search, Loader2, AlertCircle, CheckCircle2 } from 'lucide-react';
import { COLORS } from '../Shared/index.js';
import { marketplaceMeta } from '../Marketplace/MarketplaceLabel.jsx';
import { amazonMarketplaceCurrencies } from '../../utils/amazonAllowedCountries.js';
import { saveProductCost, uploadCostRows } from '../../redux/slices/productCostsSlice.js';
import { summarizeCosts, marketplaceKey } from '../../utils/costProgress.js';
import { readCostFile, downloadCostTemplate } from '../../utils/costTemplate.js';

const PAGE = 100;

const omit = (obj, key) => Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));

/** The seller's marketplaces' products (the template always covers all of them). */
const NONE = [];
const NO_SAVING = {};
const useAllMarketplaces = () => useSelector((s) => s.productCosts?.marketplaces) || NONE;

const Thumb = ({ src }) => {
  const [failed, setFailed] = useState(false);
  return (
    <div className="w-11 h-11 rounded-md shrink-0 overflow-hidden flex items-center justify-center" style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.border}` }}>
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" className="w-full h-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <ImageOff size={15} style={{ color: COLORS.textMuted }} />
      )}
    </div>
  );
};

const Row = ({ market, product, symbol, draft, onDraft, onSave, saving, error }) => {
  const value = draft ?? (product.cogs != null ? String(product.cogs) : '');
  const dirty = draft !== undefined && Number(draft || 0) !== Number(product.cogs || 0);
  const costed = Number(product.cogs) > 0;
  return (
    <div className="flex items-center gap-3 px-4 py-3 border-b" style={{ borderColor: COLORS.border }} data-testid={`cost-row-${market.country}-${product.asin}`}>
      <Thumb src={product.image} />
      <div className="min-w-0 flex-1">
        <div className="text-[0.8125rem] line-clamp-2 break-words" style={{ color: COLORS.textPrimary }} title={product.title}>{product.title}</div>
        <div className="mt-0.5 text-xs flex flex-wrap gap-x-3 gap-y-0.5" style={{ color: COLORS.textMuted }}>
          <span>ASIN <span style={{ color: COLORS.textSecondary }}>{product.asin}</span></span>
          <span>SKU <span style={{ color: COLORS.textSecondary }}>{(product.skus || []).join(', ') || '—'}</span></span>
        </div>
      </div>
      <span className="hidden sm:inline-block text-[0.6875rem] font-semibold px-2 py-0.5 rounded-full border shrink-0" style={{ color: product.active ? COLORS.good : COLORS.textMuted, borderColor: COLORS.border }}>
        {product.active ? 'Active' : `${product.status || 'Inactive'} · optional`}
      </span>
      <div className="shrink-0 w-28 sm:w-36">
        <div className="flex items-center rounded-lg border overflow-hidden" style={{ borderColor: error ? COLORS.fix : (!costed && product.active ? COLORS.watch : COLORS.border), background: COLORS.bgBase }}>
          <span className="pl-2.5 pr-1 text-xs" style={{ color: COLORS.textMuted }}>{symbol}</span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            aria-label={`Cost per unit for ${product.asin} in ${market.country}`}
            value={value}
            placeholder="0.00"
            onChange={(e) => onDraft(e.target.value)}
            onBlur={() => dirty && onSave()}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            className="w-full bg-transparent px-1.5 py-2 text-sm outline-none tabular-nums"
            style={{ color: COLORS.textPrimary }}
          />
          <span className="w-7 flex items-center justify-center">
            {saving ? <Loader2 size={14} className="animate-spin" style={{ color: COLORS.textMuted }} />
              : costed && !dirty ? <Check size={14} style={{ color: COLORS.good }} aria-label="Saved" /> : null}
          </span>
        </div>
        {error && <div className="mt-1 text-[0.6875rem]" style={{ color: COLORS.fix }}>{error}</div>}
      </div>
    </div>
  );
};

/**
 * Add and edit product costs (COGS), per marketplace.
 *
 * @param {boolean} props.open
 * @param {() => void} props.onClose
 * @param {Array} props.marketplaces  the marketplaces to list (one = no tabs, several = one tab each)
 * @param {string|null} props.initialKey  tab to open on ('US:NA')
 */
export default function CostsModal({ open, onClose, marketplaces, initialKey = null }) {
  const dispatch = useDispatch();
  const all = useAllMarketplaces();
  const saving = useSelector((s) => s.productCosts?.saving) || NO_SAVING;
  // The tab the seller picked; until then (and on every fresh open) the one that needs costs first.
  const [pickedKey, setActiveKey] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [errors, setErrors] = useState({});
  const [search, setSearch] = useState('');
  const [missingOnly, setMissingOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null); // { kind: 'ok'|'error', text, skipped? }
  const fileRef = useRef(null);

  const list = useMemo(() => marketplaces || [], [marketplaces]);
  const keys = list.map(marketplaceKey);
  const activeKey = pickedKey && keys.includes(pickedKey)
    ? pickedKey
    : (initialKey && keys.includes(initialKey) ? initialKey : keys[0] || null);
  const current = list.find((m) => marketplaceKey(m) === activeKey) || null;

  useEffect(() => { if (!open) setActiveKey(null); }, [open]);
  useEffect(() => { setLimit(PAGE); }, [activeKey, search, missingOnly]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const overall = useMemo(() => summarizeCosts(list), [list]);
  const symbolOf = (m) => amazonMarketplaceCurrencies[m.country] || m.currency || '$';

  const visible = useMemo(() => {
    if (!current) return [];
    const q = search.trim().toLowerCase();
    return current.products.filter((p) => {
      if (missingOnly && !(p.active && !(Number(p.cogs) > 0))) return false;
      if (!q) return true;
      return p.title.toLowerCase().includes(q) || p.asin.toLowerCase().includes(q) || (p.skus || []).some((s) => String(s).toLowerCase().includes(q));
    });
  }, [current, search, missingOnly]);

  if (!open) return null;

  const draftKey = (m, p) => `${marketplaceKey(m)}:${p.asin}`;
  const save = async (m, p) => {
    const k = draftKey(m, p);
    const raw = drafts[k];
    const n = Number(raw === '' || raw == null ? 0 : raw);
    if (!Number.isFinite(n) || n < 0) { setErrors((e) => ({ ...e, [k]: 'Enter a number, 0 or more' })); return; }
    setErrors((e) => omit(e, k));
    const result = await dispatch(saveProductCost({ country: m.country, region: m.region, asin: p.asin, sku: (p.skus || [])[0], cogs: n }));
    if (saveProductCost.rejected.match(result)) {
      setErrors((e) => ({ ...e, [k]: result.payload || 'Could not save' }));
    } else {
      setDrafts((d) => omit(d, k));
    }
  };

  const pending = Object.keys(drafts).filter((k) => {
    const [country, region, ...rest] = k.split(':');
    const m = list.find((x) => x.country === country && x.region === region);
    const p = m?.products.find((x) => x.asin === rest.join(':'));
    return p && Number(drafts[k] || 0) !== Number(p.cogs || 0);
  });
  const saveAll = async () => {
    for (const k of pending) {
      const [country, region, ...rest] = k.split(':');
      const m = list.find((x) => x.country === country && x.region === region);
      const p = m?.products.find((x) => x.asin === rest.join(':'));
      if (m && p) await save(m, p);
    }
  };

  const onDownload = async (format) => {
    setBusy('download');
    try { await downloadCostTemplate(all.length ? all : list, format); } finally { setBusy(''); }
  };

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy('upload');
    setNotice(null);
    const parsed = await readCostFile(file);
    if (parsed.error) { setNotice({ kind: 'error', text: parsed.error }); setBusy(''); return; }
    const result = await dispatch(uploadCostRows(parsed.rows));
    if (uploadCostRows.rejected.match(result)) {
      setNotice({ kind: 'error', text: result.payload?.message || 'Could not update the costs' });
    } else {
      const { updated, unchanged, skipped } = result.payload;
      setNotice({
        kind: skipped.length && !updated ? 'error' : 'ok',
        text: `${updated.toLocaleString()} cost${updated === 1 ? '' : 's'} updated${unchanged ? `, ${unchanged.toLocaleString()} left as they were` : ''}${skipped.length ? `, ${skipped.length.toLocaleString()} row${skipped.length === 1 ? '' : 's'} skipped` : ''}.`,
        skipped,
      });
      setDrafts({});
    }
    setBusy('');
  };

  const pct = overall.required > 0 ? Math.round((overall.costed / overall.required) * 100) : 100;

  return (
    <div className="fixed inset-0 z-[1200] flex items-stretch sm:items-center justify-center p-0 sm:p-4 bg-black/60" role="dialog" aria-modal="true" aria-labelledby="costs-modal-title" onClick={onClose}>
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18 }}
        className="w-full max-w-5xl h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[90vh] flex flex-col rounded-none sm:rounded-2xl border overflow-hidden"
        style={{ background: COLORS.surface, borderColor: COLORS.border }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-4 sm:px-6 pt-4 sm:pt-5 pb-4 border-b" style={{ borderColor: COLORS.border }}>
          <div className="flex items-start gap-4">
            <div className="flex-1 min-w-0">
              <h2 id="costs-modal-title" className="m-0 text-xl font-semibold" style={{ color: COLORS.textPrimary }}>Product costs</h2>
              <p className="m-0 mt-1 text-sm" style={{ color: COLORS.textSecondary }}>
                Add what you pay for one unit (your COGS). Costs are set per product and per marketplace, and make your profit exact.
              </p>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg" style={{ color: COLORS.textSecondary }}><X size={18} /></button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-3 flex-1 min-w-[216px]">
              <div className="flex-1 rounded-full overflow-hidden" style={{ height: 6, background: COLORS.border, maxWidth: 288 }}>
                <div className="h-full rounded-full" style={{ width: `${Math.max(overall.costed > 0 ? 2 : 0, pct)}%`, background: overall.missing === 0 ? COLORS.good : COLORS.accent }} />
              </div>
              <span className="text-xs" style={{ color: COLORS.textSecondary }} data-testid="costs-progress">
                {overall.missing === 0 ? 'All active products have costs' : `${overall.costed} of ${overall.required} active products have costs`}
              </span>
            </div>
            <button type="button" disabled={busy !== ''} onClick={() => onDownload('xlsx')} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold" style={{ borderColor: COLORS.border, color: COLORS.textPrimary }}>
              <Download size={14} /> Template (Excel)
            </button>
            <button type="button" disabled={busy !== ''} onClick={() => onDownload('csv')} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold" style={{ borderColor: COLORS.border, color: COLORS.textPrimary }}>
              <Download size={14} /> Template (CSV)
            </button>
            <button type="button" disabled={busy !== ''} onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold" style={{ background: COLORS.accent, color: '#fff' }}>
              {busy === 'upload' ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} Upload costs
            </button>
            <input ref={fileRef} type="file" accept=".xlsx,.csv" className="hidden" data-testid="costs-file-input" onChange={onFile} />
          </div>
          {notice && (
            <div role="status" className="mt-3 rounded-lg border px-3 py-2 text-xs" style={{ borderColor: notice.kind === 'ok' ? 'rgba(18, 183, 106,.4)' : 'rgba(229, 72, 77,.4)', background: notice.kind === 'ok' ? 'rgba(18, 183, 106,.08)' : 'rgba(229, 72, 77,.08)', color: COLORS.textPrimary }}>
              <div className="flex items-center gap-2">
                {notice.kind === 'ok' ? <CheckCircle2 size={14} style={{ color: COLORS.good }} /> : <AlertCircle size={14} style={{ color: COLORS.fix }} />}
                <span>{notice.text}</span>
              </div>
              {notice.skipped?.length > 0 && (
                <ul className="m-0 mt-2 pl-5 max-h-24 overflow-y-auto" style={{ color: COLORS.textSecondary }}>
                  {notice.skipped.slice(0, 20).map((s, i) => <li key={`${s.row}-${i}`}>Row {s.row}: {s.reason}</li>)}
                  {notice.skipped.length > 20 && <li>…and {notice.skipped.length - 20} more</li>}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Tabs: one per marketplace, only when there are several. They never shrink (a long product
            list below must not squeeze them away) and wrap onto more rows instead of scrolling out
            of sight; phones show the flag and country code, wider screens the full store name. */}
        {list.length > 1 && (
          <div role="tablist" aria-label="Marketplaces" className="shrink-0 flex flex-wrap gap-2 px-3 sm:px-6 py-3 border-b" style={{ borderColor: COLORS.border, background: COLORS.bgBase }}>
            {list.map((m) => {
              const k = marketplaceKey(m);
              const s = summarizeCosts([m]);
              const active = current && marketplaceKey(current) === k;
              const meta = marketplaceMeta[m.country];
              return (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveKey(k)}
                  title={meta?.domain || m.country}
                  className="inline-flex items-center gap-2 px-3 py-2 min-h-[36px] text-sm font-medium rounded-lg border whitespace-nowrap"
                  style={{
                    color: active ? COLORS.textPrimary : COLORS.textSecondary,
                    borderColor: active ? COLORS.accent : COLORS.border,
                    background: active ? 'rgba(229, 72, 77,.14)' : COLORS.surface,
                  }}
                >
                  <span aria-hidden="true">{meta?.flag}</span>
                  <span className="sm:hidden">{m.country}</span>
                  <span className="hidden sm:inline">{meta?.domain || m.country}</span>
                  <span className="text-[0.6875rem] px-1.5 py-0.5 rounded-full" style={{ background: s.missing === 0 ? 'rgba(18, 183, 106,.15)' : 'rgba(247, 144, 9,.15)', color: s.missing === 0 ? COLORS.good : COLORS.watch }}>
                    {s.missing === 0 ? '✓' : `${s.costed}/${s.required}`}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Toolbar */}
        <div className="shrink-0 flex flex-wrap items-center gap-3 px-4 sm:px-6 py-3 border-b" style={{ borderColor: COLORS.border }}>
          <div className="relative flex-1 min-w-[180px] max-w-sm">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: COLORS.textMuted }} />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, ASIN or SKU"
              aria-label="Search products"
              className="w-full rounded-lg border pl-8 pr-3 py-2 text-sm outline-none"
              style={{ background: COLORS.bgBase, borderColor: COLORS.border, color: COLORS.textPrimary }}
            />
          </div>
          <label className="inline-flex items-center gap-2 text-sm cursor-pointer" style={{ color: COLORS.textSecondary }}>
            <input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} />
            Only products missing a cost
          </label>
          <div className="flex-1" />
          {pending.length > 0 && (
            <button type="button" onClick={saveAll} className="rounded-lg px-3 py-2 text-xs font-semibold" style={{ background: COLORS.accent, color: '#fff' }}>
              Save {pending.length} change{pending.length === 1 ? '' : 's'}
            </button>
          )}
        </div>

        {/* Products */}
        <div className="flex-1 min-h-0 overflow-y-auto" data-testid="costs-list">
          {!current ? (
            <div className="p-10 text-center text-sm" style={{ color: COLORS.textMuted }}>No products found yet.</div>
          ) : visible.length === 0 ? (
            <div className="p-10 text-center text-sm" style={{ color: COLORS.textMuted }}>{missingOnly ? 'Every product here has a cost.' : 'No products match your search.'}</div>
          ) : (
            <>
              {visible.slice(0, limit).map((p) => {
                const k = draftKey(current, p);
                return (
                  <Row
                    key={k}
                    market={current}
                    product={p}
                    symbol={symbolOf(current)}
                    draft={drafts[k]}
                    onDraft={(v) => setDrafts((d) => ({ ...d, [k]: v }))}
                    onSave={() => save(current, p)}
                    saving={Boolean(saving[k])}
                    error={errors[k]}
                  />
                );
              })}
              {visible.length > limit && (
                <div className="p-4 text-center">
                  <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="rounded-lg border px-4 py-2 text-sm" style={{ borderColor: COLORS.border, color: COLORS.textPrimary }}>
                    Show more ({visible.length - limit} left)
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <div className="shrink-0 px-4 sm:px-6 py-3 border-t text-xs flex flex-wrap items-center justify-between gap-3" style={{ borderColor: COLORS.border, color: COLORS.textMuted }}>
          <span>Costs are saved when you leave a field or press Enter. Inactive and incomplete listings are optional.</span>
          <button type="button" onClick={onClose} className="rounded-lg border px-4 py-2 text-sm font-semibold" style={{ borderColor: COLORS.border, color: COLORS.textPrimary }}>Close</button>
        </div>
      </motion.div>
    </div>
  );
}
