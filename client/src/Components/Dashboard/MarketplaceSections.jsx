import React, { useEffect, useMemo, useState } from 'react'
import { useSelector } from 'react-redux'
import { ArrowUpRight, Calendar, AlertTriangle, Lightbulb, ShoppingBag, TrendingUp, Landmark, DollarSign, Coins, Percent, Gauge, Ban, Package, Target, MousePointerClick } from 'lucide-react'
import axiosInstance from '../../config/axios.config.js'
import { COLORS, StatusPill, STATUS, StatCard, SectionBox, SectionHeading, CardHeading } from '../Shared/index.js'
import { TONES } from '../Shared/StatCard.jsx'
import ProductCountsNote from '../Costs/ProductCountsNote.jsx'
import GlobalDailyChart from './GlobalDailyChart.jsx'
import { marketplaceMeta } from '../Marketplace/MarketplaceLabel.jsx'
import { formatCurrencyWithLocale } from '../../utils/currencyUtils.js'
import { getCurrencySymbolForCode } from '../../utils/amazonAllowedCountries.js'
import { shouldUseCalendarDateRange } from '../../utils/totalSalesFilterUrl.js'
import DashboardLoadingStatus from './DashboardLoadingStatus.jsx'

/**
 * The Dashboard's "All marketplaces" view: one section per marketplace, each showing that
 * marketplace's own Performance and Ads figures in its OWN currency. Nothing is converted or added
 * up across marketplaces.
 *
 * Money figures carry a faint "≈ $1,234" so marketplaces can be compared by eye; that hint uses the
 * latest ECB rate and is never the figure itself. A value the server couldn't compute shows "—"
 * rather than a made-up zero.
 */

const HINT_CURRENCY = 'USD'
const ACOS_HEALTHY_MAX = 25
const ROAS_HEALTHY_MIN = 4

/* ------------------------------------------------------------------ pure helpers (tested) */

const present = (v) => v !== null && v !== undefined && !Number.isNaN(Number(v))

export const formatMoney = (value, currencyCode, digits = 2) =>
  present(value) ? formatCurrencyWithLocale(Number(value), getCurrencySymbolForCode(currencyCode), digits) : '—'

export const formatPct = (value, digits = 1) => (present(value) ? `${Number(value).toFixed(digits)}%` : '—')

/** "≈ $661" for a money figure in another currency; null when there is nothing honest to show. */
export const hintFor = (value, m) => {
  if (!present(value) || Number(value) === 0 || m.currencyCode === HINT_CURRENCY || !(m.hint?.rate > 0)) return null
  const usd = Number(value) * m.hint.rate
  // Whole dollars are fine for big amounts, but would turn a £0.80 click cost into "≈ $1".
  return `≈ ${formatCurrencyWithLocale(usd, getCurrencySymbolForCode(HINT_CURRENCY), Math.abs(usd) < 100 ? 2 : 0)}`
}

/** The all-marketplaces Wasted ad spend tile's note: never "none wasted" when nothing could be judged. */
export const wastedTileNote = (x, cur) => {
  if (x.wastedNoData) return 'No ad data for this period yet'
  if (!(x.wastedSpend > 0)) return 'Every campaign that spent got a purchase'
  if (x.wastedRecentSpend > 0) return `${formatMoney(x.wastedRecentSpend, cur)} from the last 7 days: purchases may still be credited`
  return undefined
}

/** Account health score → status. Bands follow Amazon's AHR mapping on the server (100/80 healthy, 50 at risk, 30 unhealthy). */
export const healthStatus = (pct) => {
  if (!present(pct)) return null
  if (pct >= 80) return STATUS.GOOD
  if (pct >= 50) return STATUS.WATCH
  return STATUS.FIX
}

export const marginStatus = (pct) => (!present(pct) ? null : pct >= 15 ? STATUS.GOOD : pct >= 0 ? STATUS.WATCH : STATUS.FIX)
export const acosStatus = (acos) => (!present(acos) ? null : acos > ACOS_HEALTHY_MAX ? STATUS.FIX : STATUS.GOOD)
export const roasStatus = (roas) => (!present(roas) ? null : roas >= ROAS_HEALTHY_MIN ? STATUS.GOOD : roas >= 1 ? STATUS.WATCH : STATUS.FIX)

const colorOf = (status) => ({ [STATUS.GOOD]: COLORS.good, [STATUS.WATCH]: COLORS.watch, [STATUS.FIX]: COLORS.fix }[status] || COLORS.textPrimary)

/** The marketplace to look at first: the lowest account-health score, when scores differ. */
export const needsAttentionFirst = (marketplaces) => {
  const scored = marketplaces.filter((m) => present(m.metrics?.healthPct))
  if (scored.length < 2) return null
  const lowest = scored.reduce((w, m) => (m.metrics.healthPct < w.metrics.healthPct ? m : w))
  return scored.every((m) => m.metrics.healthPct === lowest.metrics.healthPct) ? null : lowest
}

/** Honest caveat under Gross Profit: product costs only count where the seller has entered them. */
export const costsNote = (x) => {
  if (!present(x.grossProfit) || !(x.productsSold > 0)) return null
  if (x.productsCosted >= x.productsSold) return null
  return `Product costs entered for ${Number(x.productsCosted || 0).toLocaleString()} of ${Number(x.productsSold).toLocaleString()} products that sold in this period — profit excludes the rest`
}

const EXCLUDED_REASON = { fx_unavailable: 'no exchange rate', no_finance_data: 'no finance data yet', ad_spend_not_daily: 'its ad spend has no daily breakdown' }

/** "UK (no exchange rate), MX (no finance data yet)" — what the USD totals left out, and why. */
export const excludedNote = (excluded) =>
  (excluded || []).map((e) => `${e.country} (${EXCLUDED_REASON[e.reason] || e.reason})`).join(', ')

/**
 * How a USD total was built, so the sum can be checked by eye: "US $1,000.00 + UK £500.00 (≈ $660.00)".
 * `field` is 'sales' | 'profit' (finance rows) or 'ppcSales' | 'adSpend' (ads rows).
 */
export const usdBreakdown = (totals, field) => {
  const finance = field === 'sales' || field === 'profit'
  const rows = (finance ? totals?.included : totals?.ads) || []
  const key = { sales: ['salesLocal', 'salesUsd'], profit: ['profitLocal', 'profitUsd'], ppcSales: ['ppcSalesLocal', 'ppcSalesUsd'], adSpend: ['adSpendLocal', 'adSpendUsd'] }[field]
  if (!key) return ''
  return rows.map((m) => {
    const local = formatMoney(m[key[0]], m.currencyCode)
    return m.currencyCode === 'USD' ? `${m.country} ${local}` : `${m.country} ${local} (≈ ${formatMoney(m[key[1]], 'USD')})`
  }).join(' + ')
}

const formatWindow = (w) => {
  if (!w?.startDate || !w?.endDate) return null
  const f = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${f(w.startDate)} – ${f(w.endDate)}`
}

/* ------------------------------------------------------------------------------- export */

const EXPORT_ROWS = [
  ['Performance'],
  ['Total Sales', 'totalSales', 'money'],
  ['Gross Profit', 'grossProfit', 'money'],
  ['Margin', 'marginPct', 'pct'],
  ['Money Amazon owes you', 'moneyOwed', 'money'],
  ['Account Health', 'healthPct', 'pct0'],
  ['Open issues', 'totalIssues', 'count'],
  ['Ads'],
  ['PPC Sales', 'ppcSales', 'money'],
  ['Ad Spend', 'adSpend', 'money'],
  ['ACoS', 'acos', 'pct'],
  ['TACoS', 'tacos', 'pct'],
  ['ROAS', 'roas', 'ratio'],
  ['Wasted Ad Spend', 'wastedSpend', 'money'],
  ['Units from Ads', 'unitsFromAds', 'count'],
  ['CTR', 'ctr', 'pct'],
  ['CPC', 'cpc', 'money'],
  ['What to fix'],
  ['Profit in play', 'profitInPlay', 'money'],
]

const exportCell = (kind, value, m) => {
  if (!present(value)) return '—'
  if (kind === 'money') {
    const hint = hintFor(value, m)
    return hint ? `${formatMoney(value, m.currencyCode)} (${hint})` : formatMoney(value, m.currencyCode)
  }
  if (kind === 'pct') return formatPct(value)
  if (kind === 'pct0') return `${Math.round(value)}%`
  if (kind === 'ratio') return `${Number(value).toFixed(2)}x`
  return Number(value).toLocaleString()
}

/**
 * Rows for the page's Export button (CSV / Excel): the Global performance block first, exactly as
 * the page shows it, then one column per marketplace in its own currency.
 * The first row is styled as the header by DownloadReport, so it is the block's own title row.
 */
export const comparisonExportRows = (data) => {
  const mps = data?.marketplaces || []
  const t = data?.totals
  const rows = []

  if (t) {
    rows.push(['Global performance (USD)', 'Amount', 'Built from'])
    rows.push(['Total sales', formatMoney(t.totalSales, 'USD'), usdBreakdown(t, 'sales')])
    rows.push(['Gross profit', formatMoney(t.grossProfit, 'USD'), usdBreakdown(t, 'profit')])
    rows.push(['Margin', formatPct(t.marginPct), 'Combined gross profit over combined sales'])
    rows.push(['PPC sales', formatMoney(t.ppcSales, 'USD'), usdBreakdown(t, 'ppcSales')])
    rows.push(['Ad spend', formatMoney(t.adSpend, 'USD'), usdBreakdown(t, 'adSpend')])
    rows.push(['ACoS', formatPct(t.acos), 'Combined ad spend over combined PPC sales'])
    if (t.excluded?.length) rows.push(['Left out of sales & profit', excludedNote(t.excluded)])
    if (t.adsExcluded?.length) rows.push(['Left out of ad totals', excludedNote(t.adsExcluded)])
    if (t.costsIncompleteFor?.length) rows.push(['Profit excludes product costs not yet entered in', t.costsIncompleteFor.join(', ')])
    if (t.ratesAsOf) rows.push(['Exchange rate', `ECB reference rate of ${t.ratesAsOf}`])
    rows.push([])
  }

  rows.push(['Metric', ...mps.map((m) => `${m.country} (${m.currencyCode})`)])
  rows.push(['Data window', ...mps.map((m) => (m.window?.startDate && m.window?.endDate ? `${m.window.startDate} to ${m.window.endDate}` : 'Default (last 30 days)'))])
  for (const [label, key, kind] of EXPORT_ROWS) {
    if (!key) { rows.push([label]); continue }
    rows.push([label, ...mps.map((m) => exportCell(kind, m.metrics?.[key], m))])
  }
  rows.push(['Biggest fix', ...mps.map((m) => (m.metrics?.topFix ? `${m.metrics.topFix.title || 'Fix'} — ${formatMoney(m.metrics.topFix.amount, m.currencyCode)}` : '—'))])
  if (t?.daily?.length) {
    rows.push([])
    rows.push(['Daily, all marketplaces (USD)', 'Total sales', 'Gross profit', 'PPC sales', 'Ad spend'])
    for (const d of t.daily) rows.push([d.date, formatMoney(d.totalSales, 'USD'), formatMoney(d.grossProfit, 'USD'), formatMoney(d.ppcSales, 'USD'), formatMoney(d.adSpend, 'USD')])
  }
  rows.push([])
  rows.push(['Every figure above is in its marketplace\'s own currency; nothing is converted except the Global performance block.'])
  if (data?.ratesAsOf) rows.push([`≈ figures: approximate ${HINT_CURRENCY}, ECB reference rate of ${data.ratesAsOf}, for comparison only.`])
  return rows
}

/* ------------------------------------------------------------------------------- data */

function useMarketplaceSections() {
  const info = useSelector((s) => s.Dashboard?.DashBoardInfo)
  const range = shouldUseCalendarDateRange(info?.startDate, info?.endDate, info?.calendarMode)
    ? { startDate: info.startDate, endDate: info.endDate }
    : null
  const key = `${range?.startDate || ''}|${range?.endDate || ''}`
  const [state, setState] = useState({ data: null, loading: true, error: null })

  useEffect(() => {
    let cancelled = false
    setState((prev) => ({ data: prev.data, loading: true, error: null }))
    axiosInstance
      .get('/api/pagewise/dashboard-marketplaces', { params: { hintCurrency: HINT_CURRENCY, ...(range || {}) } })
      .then((res) => { if (!cancelled) setState({ data: res.data?.data || null, loading: false, error: null }) })
      .catch((error) => {
        if (!cancelled) setState({ data: null, loading: false, error: error?.response?.data?.message || 'Could not load your marketplaces' })
      })
    return () => { cancelled = true }
    // `key` captures the range.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return { ...state, range }
}

/* -------------------------------------------------------------------------------- UI */

// The page is built from the same cards as the single-marketplace Dashboard: SectionBox, SectionHeading,
// StatCard (dashed box, label + figure, icon, divider, footnote) and the slim dashed strip of small figures.

const toneOfColor = (color) => (color === COLORS.good ? 'good' : color === COLORS.watch ? 'watch' : color === COLORS.fix ? 'bad' : 'neutral')
const toneOfStatus = (status) => (status === STATUS.GOOD ? 'good' : status === STATUS.WATCH ? 'watch' : status === STATUS.FIX ? 'bad' : 'neutral')

/**
 * One figure as a Dashboard StatCard. `note` is the footnote under the divider and `hint` the faint "≈ $"
 * figure beside it; both are cut to one line on a fixed-height card (hover for the full text). `wrap`
 * lets the footnote run over several lines, for the taller boxes beside the chart.
 */
const Stat = ({ label, tooltip, icon, tone, value, valueColor, hint, note, wrap = false, className = '', dense = false }) => {
  const muted = value === '—'
  const full = [note, hint].filter(Boolean).join(' · ')
  return (
    <StatCard
      label={label}
      tooltip={tooltip}
      icon={icon}
      dense={dense}
      tone={tone || toneOfColor(valueColor)}
      className={className}
      value={<span style={{ color: muted ? COLORS.textMuted : valueColor || undefined }}>{value}</span>}
      footer={(note || hint) ? (
        <div className={`flex items-center justify-between gap-2 min-w-0 w-full text-xs ${wrap ? 'leading-snug' : ''}`} style={{ color: COLORS.textMuted }} title={full}>
          <span className={wrap ? 'break-words min-w-0' : 'truncate'}>{note}</span>
          {hint && <span className='flex-none tabular-nums'>{hint}</span>}
        </div>
      ) : <span />}
    />
  )
}

/** The slim dashed strip the Campaign Audit page uses for its small figures. */
const MiniStat = ({ label, value, tooltip, icon: Icon }) => (
  <div className='flex items-center justify-between gap-2 rounded-lg px-3 py-2.5' style={{ border: '1px dashed #3A4352', background: COLORS.surfaceElevated }} title={tooltip}>
    <span className='flex items-center gap-2 text-xs font-semibold' style={{ color: COLORS.textSecondary }}>
      {Icon && <Icon className='w-3.5 h-3.5' style={{ color: COLORS.textMuted }} aria-hidden='true' />}
      {label}
    </span>
    <span className='text-[1rem] font-bold tabular-nums' style={{ color: value === '—' ? COLORS.textMuted : COLORS.textPrimary }}>{value}</span>
  </div>
)

const CurrencyChip = ({ children }) => (
  <span className='px-2 py-0.5 rounded-md text-[0.6875rem] font-semibold' style={{ background: TONES.neutral.bg, color: COLORS.textSecondary }}>{children}</span>
)

/** The Dashboard's verdict-banner look: tinted gradient, a colour stripe on the left, 10px corners. */
const FixBanner = ({ color, children }) => (
  <div
    className='relative overflow-hidden rounded-[10px] flex items-center gap-3 flex-wrap px-4 py-3'
    style={{ border: `1px solid ${color}47`, background: `linear-gradient(90deg, ${color}1A, ${color}05 55%, transparent)` }}
  >
    <div className='absolute left-0 top-0 bottom-0 w-[2.7px]' style={{ background: color }} />
    <Lightbulb className='w-4 h-4 flex-none' style={{ color }} />
    {children}
  </div>
)

const MarketplaceSection = ({ m, onOpen }) => {
  const x = m.metrics || {}
  const cur = m.currencyCode
  const hs = healthStatus(x.healthPct)
  const window = formatWindow(m.window)
  const meta = marketplaceMeta[m.country]
  const partial = (m.failedSources || []).length > 0

  const marginStatusNow = marginStatus(x.marginPct)
  const marginNote = present(x.marginPct)
    ? (x.marginPct >= 0 ? `${x.marginPct.toFixed(1)}% kept · ${(100 - x.marginPct).toFixed(1)}% costs` : `${Math.abs(x.marginPct).toFixed(1)}% loss`)
    : null
  const profitNote = costsNote(x) || marginNote

  const wastedPct = present(x.wastedSpend) && x.adSpend > 0 ? (x.wastedSpend / x.adSpend) * 100 : null
  const wastedNote = wastedTileNote(x, cur) || (!x.wastedNoData && wastedPct !== null && x.wastedSpend > 0 ? `${Math.min(100, wastedPct).toFixed(0)}% of your ad spend` : undefined)

  return (
    <SectionBox id={`marketplace-${m.country}`} className='scroll-mt-6 flex flex-col gap-5'>
      {/* Header */}
      <div className='flex items-start justify-between gap-4 flex-wrap'>
        <div className='flex items-center gap-3 min-w-0 flex-1'>
          <span className='text-[1.75rem] leading-none' aria-hidden='true'>{meta?.flag || '🌐'}</span>
          <CardHeading
            title={<span className='inline-flex items-center gap-2 flex-wrap'>{meta?.domain || m.country}<CurrencyChip>{cur}</CurrencyChip></span>}
            subtitle={(window || partial) ? (
              <span className='inline-flex items-center gap-3 flex-wrap'>
                {window && <span className='inline-flex items-center gap-1'><Calendar className='w-3 h-3' />{window}</span>}
                {partial && <span className='inline-flex items-center gap-1' style={{ color: COLORS.watch }}><AlertTriangle className='w-3 h-3' />Some data unavailable ({m.failedSources.join(', ')})</span>}
              </span>
            ) : undefined}
          />
        </div>
        <div className='flex items-center gap-3 flex-wrap'>
          {hs && (
            <div className='flex items-center gap-2'>
              <span className='text-xs' style={{ color: COLORS.textMuted }}>Account health</span>
              <StatusPill status={hs} label={`${x.healthStatus || ''} ${Math.round(x.healthPct)}%`.trim()} compact />
            </div>
          )}
          <button
            type='button'
            onClick={() => onOpen?.(m)}
            className='inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[0.8125rem] font-medium border transition-colors hover:border-[#3A4352]'
            style={{ background: COLORS.surface, borderColor: COLORS.border, color: COLORS.textPrimary }}
          >
            Open full dashboard <ArrowUpRight className='w-3.5 h-3.5' />
          </button>
        </div>
      </div>

      {/* Performance */}
      <div>
        <div className='flex items-end justify-between gap-3 flex-wrap mb-3'>
          <SectionHeading size='sm' title='Performance' />
          <ProductCountsNote total={x.productsTotal} listings={x.listingsTotal} sold={x.productsSold} />
        </div>
        <div className='grid grid-cols-2 lg:grid-cols-4 gap-3'>
          <Stat label='Total Sales' icon={ShoppingBag} value={formatMoney(x.totalSales, cur)} hint={hintFor(x.totalSales, m)}
            note={present(x.totalSales) ? (present(x.adSalesSharePct) ? `${x.adSalesSharePct.toFixed(0)}% of sales came from ads` : 'Everything you sold this period') : 'No finance data for this period yet'} />
          <Stat label='Gross Profit' icon={TrendingUp} tooltip='Sales minus Amazon fees (referral, fulfilment, storage, aged inventory and low-inventory fees), ad spend, refunds, overhead and product cost where provided.'
            value={formatMoney(x.grossProfit, cur)} valueColor={colorOf(marginStatusNow)} tone={toneOfStatus(marginStatusNow)} hint={hintFor(x.grossProfit, m)} note={profitNote} />
          <Stat label='Money Amazon owes you' icon={Landmark} tooltip='Estimated amount Amazon may owe you for lost, damaged or over-charged items. Most claims must be filed within 60 days.'
            value={formatMoney(x.moneyOwed, cur)} tone={x.moneyOwed > 0 ? 'good' : 'neutral'} hint={hintFor(x.moneyOwed, m)}
            note={x.moneyOwed > 0 ? 'Ready to claim' : 'No unclaimed reimbursements found'} />
          <Stat label='Open issues' icon={AlertTriangle} value={present(x.totalIssues) ? Number(x.totalIssues).toLocaleString() : '—'}
            valueColor={x.totalIssues > 0 ? COLORS.watch : COLORS.good}
            note={x.totalIssues > 0 ? `Across ${Number(x.productsWithIssues || 0).toLocaleString()} product${x.productsWithIssues === 1 ? '' : 's'} and your account` : 'Nothing needs attention'} />
        </div>
      </div>

      {/* Ads */}
      <div>
        <SectionHeading size='sm' title='Ads' className='mb-3' />
        <div className='grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3'>
          <Stat label='PPC Sales' icon={DollarSign} value={formatMoney(x.ppcSales, cur)} hint={hintFor(x.ppcSales, m)}
            note={x.ppcSales > 0 ? 'Sales your ads brought in' : 'No ad sales this period'} />
          <Stat label='Ad Spend' icon={Coins} value={formatMoney(x.adSpend, cur)} hint={hintFor(x.adSpend, m)}
            note={x.adSpend > 0 ? `${formatMoney(x.ppcSales - x.adSpend, cur)} ${x.ppcSales - x.adSpend >= 0 ? 'left' : 'short'} after ad spend` : 'No ad spend this period'} />
          <Stat label='ACoS' icon={Percent} tooltip={`Ad cost as % of ad sales. Healthy: under ${ACOS_HEALTHY_MAX}%.`}
            value={formatPct(x.acos)} valueColor={colorOf(acosStatus(x.acos))} tone={toneOfStatus(acosStatus(x.acos))}
            note={present(x.acos) ? (x.acos > ACOS_HEALTHY_MAX ? `Above the ${ACOS_HEALTHY_MAX}% healthy mark` : `Within the ${ACOS_HEALTHY_MAX}% healthy mark`) : 'No ad sales to measure'} />
          <Stat label='ROAS' icon={Gauge} tooltip={`Ad sales per 1 of ad spend. Healthy: above ${ROAS_HEALTHY_MIN}x.`}
            value={present(x.roas) ? `${x.roas.toFixed(2)}x` : '—'} valueColor={colorOf(roasStatus(x.roas))} tone={toneOfStatus(roasStatus(x.roas))}
            note={present(x.roas) ? (x.roas >= ROAS_HEALTHY_MIN ? `Above the ${ROAS_HEALTHY_MIN}x healthy mark` : `Below the ${ROAS_HEALTHY_MIN}x healthy mark`) : 'No ad sales to measure'} />
          <Stat label='Wasted ad spend' icon={Ban} tooltip='Ad spend in campaigns (Sponsored Products, Brands, Display) that got no purchases in this period, as the Amazon Ads console shows it.'
            value={x.wastedNoData ? '—' : formatMoney(x.wastedSpend, cur)} valueColor={!x.wastedNoData && x.wastedSpend > 0 ? COLORS.fix : undefined} tone={!x.wastedNoData && x.wastedSpend > 0 ? 'bad' : undefined}
            hint={x.wastedNoData ? null : hintFor(x.wastedSpend, m)} note={wastedNote} />
        </div>
        <div className='grid grid-cols-2 min-[1000px]:grid-cols-4 gap-3 mt-3'>
          <MiniStat icon={Package} label='Units from ads' value={present(x.unitsFromAds) ? Number(x.unitsFromAds).toLocaleString() : '—'} />
          <MiniStat icon={Target} label='TACoS' tooltip='Ad spend as % of total sales.' value={formatPct(x.tacos)} />
          <MiniStat icon={MousePointerClick} label='CTR' tooltip='Clicks as % of impressions.' value={formatPct(x.ctr)} />
          <MiniStat icon={Coins} label='CPC' tooltip='Average cost per click.' value={formatMoney(x.cpc, cur)} />
        </div>
      </div>

      {/* What to fix */}
      <FixBanner color={x.topFix ? COLORS.watch : COLORS.good}>
        {x.topFix ? (
          <>
            <div className='flex-1 min-w-[198px]'>
              <div className='text-xs' style={{ color: COLORS.textMuted }}>Biggest fix here</div>
              <div className='text-[0.9375rem] leading-6 font-medium' style={{ color: COLORS.textPrimary }}>{x.topFix.title}</div>
            </div>
            <div className='text-right'>
              <div className='text-base font-bold tabular-nums' style={{ color: COLORS.good }}>{formatMoney(x.topFix.amount, cur)}</div>
              {hintFor(x.topFix.amount, m) && <div className='text-[0.6875rem] tabular-nums' style={{ color: COLORS.textMuted }}>{hintFor(x.topFix.amount, m)}</div>}
            </div>
          </>
        ) : (
          <span className='text-sm' style={{ color: COLORS.textSecondary }}>Nothing high-impact is outstanding here right now.</span>
        )}
        {present(x.profitInPlay) && x.profitInPlay > 0 && (
          <span className='text-xs' style={{ color: COLORS.textMuted }}>{formatMoney(x.profitInPlay, cur)} of profit in play across all fixes</span>
        )}
      </FixBanner>
    </SectionBox>
  )
}

const Skeleton = () => (
  <div className='flex flex-col gap-5'>
    {[0, 1].map((i) => (
      <SectionBox key={i} className='flex flex-col gap-4'>
        <div className='h-8 w-56 rounded animate-pulse' style={{ background: COLORS.border }} />
        <div className='grid grid-cols-2 lg:grid-cols-4 gap-3'>{[0, 1, 2, 3].map((j) => <StatCard key={j} loading />)}</div>
        <div className='grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3'>{[0, 1, 2, 3, 4].map((j) => <StatCard key={j} loading />)}</div>
      </SectionBox>
    ))}
  </div>
)

/** All marketplaces added together in USD: the daily chart, and four headline boxes beside it. */
const UsdTotals = ({ totals, windowsDiffer }) => {
  if (!totals) return null
  const hasFinance = present(totals.totalSales)
  const hasAds = present(totals.ppcSales)
  const note = { color: COLORS.textMuted }
  const warn = { color: COLORS.watch }
  // One line under the figure, like every other card; a long list of marketplaces is cut short and shown in full on hover.
  const breakdown = (field, show) => {
    const text = show ? usdBreakdown(totals, field) : ''
    return (
      <span className='text-xs truncate min-w-0' style={note} title={text || undefined}>{text || '\u00a0'}</span>
    )
  }

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-end justify-between gap-3 flex-wrap'>
        <SectionHeading title='Global performance' subtitle='Every marketplace added together' />
        <CurrencyChip>USD</CurrencyChip>
      </div>

      {/* The four headline boxes in one row, like the single Dashboard, then the daily chart across the full width. */}
      <div className='grid grid-cols-2 lg:grid-cols-4 gap-3'>
        <StatCard label='Total sales' icon={ShoppingBag} tone='neutral' value={formatMoney(totals.totalSales, 'USD')}
          footer={breakdown('sales', hasFinance)} />
        <StatCard label='Gross profit' icon={TrendingUp}
          tooltip='Sales minus Amazon fees (referral, fulfilment, storage, aged inventory and low-inventory fees), ad spend, refunds, overhead and product cost where provided, added across marketplaces in USD.'
          tone={toneOfStatus(marginStatus(totals.marginPct))}
          labelBadge={present(totals.marginPct) ? { text: `${totals.marginPct.toFixed(1)}% margin`, color: colorOf(marginStatus(totals.marginPct)) } : undefined}
          value={<span style={{ color: colorOf(marginStatus(totals.marginPct)) }}>{formatMoney(totals.grossProfit, 'USD')}</span>}
          footer={breakdown('profit', hasFinance)} />
        <StatCard label='PPC sales' icon={DollarSign} tone='neutral' value={formatMoney(totals.ppcSales, 'USD')}
          footer={breakdown('ppcSales', hasAds)} />
        <StatCard label='Ad spend' icon={Coins} tone={toneOfStatus(acosStatus(totals.acos))}
          labelBadge={present(totals.acos) ? { text: `${totals.acos.toFixed(1)}% ACoS`, color: colorOf(acosStatus(totals.acos)) } : undefined}
          value={formatMoney(totals.adSpend, 'USD')}
          footer={breakdown('adSpend', hasAds)} />
      </div>

      <GlobalDailyChart daily={totals.daily} ratesAsOf={totals.ratesAsOf} windowsDiffer={windowsDiffer} />

      {(!hasFinance || totals.excluded?.length > 0 || totals.adsExcluded?.length > 0 || totals.dailyExcluded?.length > 0 || totals.anyStaleRate || totals.costsIncompleteFor?.length > 0) && (
        <div className='flex flex-col gap-1 text-xs'>
          {!hasFinance && <span style={note}>No marketplace has finance data and an exchange rate yet, so sales and profit have nothing to add up.</span>}
          {totals.excluded?.length > 0 && <span style={warn}>Left out of sales &amp; profit: {excludedNote(totals.excluded)}.</span>}
          {totals.adsExcluded?.length > 0 && <span style={warn}>Left out of ad totals: {excludedNote(totals.adsExcluded)}.</span>}
          {totals.dailyExcluded?.length > 0 && <span style={warn}>Left out of the daily chart&apos;s sales and profit: {excludedNote(totals.dailyExcluded)}.</span>}
          {totals.anyStaleRate && <span style={warn}>Exchange rates are a few days old, so the converted amounts are approximate.</span>}
          {totals.costsIncompleteFor?.length > 0 && <span style={note}>Profit excludes product costs you haven&apos;t entered yet in: {totals.costsIncompleteFor.join(', ')}.</span>}
        </div>
      )}
    </div>
  )
}

const MarketplaceSections = ({ onOpenMarketplace, onData }) => {
  const { data, loading, error, range } = useMarketplaceSections()
  const marketplaces = useMemo(() => data?.marketplaces || [], [data])

  useEffect(() => { onData?.(data) }, [data, onData])

  // Says in words that the figures are on their way (first open, or a new date range over the
  // figures already shown), so the grey boxes never read as missing data. The error box below speaks
  // for a failure, so this line covers only loading.
  const status = (
    <DashboardLoadingStatus
      sections={[{ key: 'marketplaces', label: 'Marketplaces', ready: !loading }]}
      isUpdate={!!data}
      rangeLabel={range ? (formatWindow(range) || '') : 'the last 30 days'}
    />
  )

  if (error) {
    return <div className='rounded-[10px] border p-5 text-sm' style={{ background: COLORS.surface, borderColor: COLORS.border, color: COLORS.fix }}>{error}</div>
  }
  if (loading && !data) return <>{status}<Skeleton /></>

  const hasHints = marketplaces.some((m) => m.hint)

  return (
    <div className='flex flex-col gap-5'>
      {loading ? status : null}
      <UsdTotals totals={data?.totals} windowsDiffer={data?.windowsDiffer} />

      {marketplaces.map((m) => <MarketplaceSection key={`${m.country}:${m.region}`} m={m} onOpen={onOpenMarketplace} />)}

      <div className='text-xs flex flex-col gap-1' style={{ color: COLORS.textMuted }}>
        <span>Every figure is in its marketplace&apos;s own currency — nothing is converted or added together.</span>
        {hasHints && data?.ratesAsOf && <span>≈ figures are approximate {HINT_CURRENCY}, at the ECB reference rate of {data.ratesAsOf} — for comparison only.</span>}
        {data?.windowsDiffer && <span>Each marketplace uses its own latest data window.</span>}
        {(data?.failedMarketplaces || []).length > 0 && (
          <span style={{ color: COLORS.watch }}>Couldn&apos;t load: {data.failedMarketplaces.map((m) => m.country).join(', ')}.</span>
        )}
      </div>
    </div>
  )
}

export default MarketplaceSections
