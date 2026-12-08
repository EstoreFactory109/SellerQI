import React from 'react';
import { AlertTriangle, ShieldAlert, Wrench, TrendingDown, ArrowRight } from 'lucide-react';
import { COLORS } from '../Shared/index.js';
import { formatCurrencyWithLocale } from '../../utils/currencyUtils.js';
import { packageValueFromAmounts } from '../../utils/taskUrgency.js';
import { MONEY_KIND, moneyKindOf, moneyKindLabel } from '../../utils/taskMoneyKind.js';
import { FIX_IT_PACKAGES } from './FixItPackagesModal.jsx';

const MAX_LEAKS = 3;
const MAX_RISK_LABELS = 3;
// The trial package's real price and size, not copies of them.
const TRIAL = FIX_IT_PACKAGES.find((p) => p.id === 'trial') || { price: 25, tasks: 2 };
const TRIAL_PRICE = TRIAL.price;
const TRIAL_TASKS = TRIAL.tasks;

// What each "not included" kind is made of, named only when the seller really has it.
const KIND_PARTS = {
  out_of_stock: 'out of stock',
  listing_suppressed: 'suppressed listings',
  no_buybox: 'lost Buy Box',
  budget_limited_profitable: 'budget-limited campaigns',
  inbound_shortage: 'shipment shortages',
  lost_damaged_unreimbursed: 'lost or damaged units',
  refund_not_returned: 'refunds not returned',
};
const CATEGORY_NAMES = {
  account: 'account health',
  sponsoredAds: 'advertising',
  profitability: 'profitability',
  inventory: 'inventory',
  ranking: 'listing quality',
  conversion: 'conversion',
};

// The issue types carrying money of `kind`, from the per-type totals (urgency.leaks).
const partsFor = (leaks, kind) => {
  const seen = new Set();
  for (const l of leaks || []) {
    const errorType = String(l.key || '').split(':').slice(1).join(':');
    if (moneyKindOf({ errorType }) === kind && Number(l.amount) > 0 && KIND_PARTS[errorType]) seen.add(KIND_PARTS[errorType]);
  }
  return [...seen];
};
const joinList = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const RED = COLORS.fix;
const AMBER = COLORS.watch;

const fmt = (n, currency, decimals = 0) => formatCurrencyWithLocale(n, currency, decimals);

/**
 * The single "Fix it" card at the top of the Tasks page: what the open tasks are
 * costing, what threatens the account, and the way out. All figures come from the
 * seller's own open tasks (utils/taskUrgency.js); nothing is invented.
 *
 * @param {Object} props
 * @param {Object} props.urgency - summarizeUrgency() result
 * @param {Object} props.openSummary - what the server summed over the open tasks:
 *   {topProfitAmounts, pricedProfitCount, openByCategory} (GET /tasks/overview)
 * @param {number} props.totalTasks - every task for the marketplace, any status
 * @param {string} props.currency - marketplace currency symbol
 * @param {(source: string) => void} [props.onFix] Without it there is no "Fix it now" button
 *   and no price line — the Fix it packages are switched off (VITE_FIX_IT_PACKAGES).
 * @param {Object|null} [props.accountHealth] - Amazon's own verdict ({status, ahrScore,
 *   accountStatus}) from the newest seller performance report. "Account at risk" is
 *   only said when Amazon does not rate the account Healthy and normal; without it,
 *   the cautious wording stays.
 */
const FixItUrgencyCard = ({ urgency, openSummary = {}, totalTasks = 0, currency = '$', onFix, accountHealth = null }) => {
  const hasMoney = urgency.monthlyRecoverable > 0;
  const risks = urgency.accountRisks || [];
  const hasRisk = risks.length > 0;
  // Kulture Games read "account at risk" over a product safety issue while Amazon
  // rated it Healthy (rating 336). The issues are still listed; only the claim changes.
  const amazonSaysHealthy = !!accountHealth
    && accountHealth.status === 'Healthy'
    && String(accountHealth.accountStatus || '').toUpperCase() === 'NORMAL';
  const accountAtRisk = hasRisk && !amazonSaysHealthy;
  const hasOpen = urgency.openCount > 0;
  const severe = hasMoney || hasRisk;
  const tone = severe ? RED : AMBER;

  if (totalTasks === 0 || !hasOpen) {
    return (
      <div className="rounded-2xl border px-5 py-[18px] mb-3 flex items-center justify-between gap-4"
        style={{ background: COLORS.surface, borderColor: COLORS.border }}>
        <div>
          <div className="text-[15px] font-semibold" style={{ color: COLORS.textPrimary }} data-testid="urgency-headline">
            {totalTasks === 0 ? 'No tasks yet' : 'Every task is done — nice work.'}
          </div>
          <div className="mt-1 text-xs" style={{ color: COLORS.textMuted }}>
            {totalTasks === 0
              ? 'Tasks are generated from the issues we find on your account.'
              : 'New issues will appear here as soon as we find them.'}
          </div>
        </div>
        <TotalTasks totalTasks={totalTasks} />
      </div>
    );
  }

  // Only recurring-profit tasks are valued here, like the headline; lost sales and claims are
  // different kinds of money and are not added into "individual task impact".
  const pricedCount = Number(openSummary.pricedProfitCount) || 0;
  const trial = packageValueFromAmounts(openSummary.topProfitAmounts || [], TRIAL_TASKS);
  const salesParts = partsFor(urgency.leaks, MONEY_KIND.REVENUE);
  const claimParts = partsFor(urgency.leaks, MONEY_KIND.ONE_TIME);
  const byCategory = new Map(Object.entries(openSummary.openByCategory || {}).filter(([, n]) => n > 0));
  const categoryText = joinList([...byCategory.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => CATEGORY_NAMES[c] || c).slice(0, 3));
  const usd = currency === '$';
  const leaks = (urgency.leaks || []).filter((l) => l.title).slice(0, MAX_LEAKS).map((l) => {
    const errorType = String(l.key || '').split(':').slice(1).join(':');
    return { ...l, errorType, kind: moneyKindOf({ errorType }) };
  });
  const riskLabels = [...new Set(risks.map((r) => r.label))];

  return (
    <section
      aria-label="Potential profit impact from open tasks"
      className="relative rounded-2xl overflow-hidden mb-3 border"
      style={{
        borderColor: severe ? 'rgba(239,68,68,.45)' : 'rgba(245,166,35,.4)',
        background: severe
          ? 'linear-gradient(135deg, rgba(239,68,68,.16) 0%, rgba(21,26,35,1) 45%, rgba(21,26,35,1) 100%)'
          : 'linear-gradient(135deg, rgba(245,166,35,.14) 0%, rgba(21,26,35,1) 50%)',
        boxShadow: severe ? '0 0 0 1px rgba(239,68,68,.08), 0 12px 40px -12px rgba(239,68,68,.35)' : 'none',
      }}
    >
      <div className="absolute top-0 left-0 right-0 h-1" style={{ background: `linear-gradient(90deg, ${tone}, ${severe ? '#F97316' : '#FBBF24'})` }} />

      <div className="px-5 sm:px-6 pt-6 pb-5 grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-6">
        {/* Left: the account-level impact */}
        <div className="min-w-0">
          <span
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider"
            style={{ background: severe ? 'rgba(239,68,68,.18)' : 'rgba(245,166,35,.18)', color: severe ? '#FCA5A5' : '#FCD34D' }}
          >
            <AlertTriangle size={12} />
            {accountAtRisk ? 'Action needed — account at risk' : 'Action needed'}
          </span>

          {hasMoney ? (
            <>
              <div className="mt-3 text-sm font-medium" style={{ color: COLORS.textSecondary }}>
                Potential Profit Impact
              </div>
              <div className="flex items-baseline gap-2 flex-wrap" data-testid="urgency-headline">
                <span className="text-[44px] sm:text-[52px] font-extrabold leading-none tracking-tight tabular-nums" style={{ color: '#F87171' }}>
                  {fmt(urgency.monthlyRecoverable, currency)}
                </span>
                <span className="text-lg font-semibold" style={{ color: COLORS.textPrimary }}>
                  estimate{urgency.estimatedShare > 0.5 ? ' (est.)' : ''}
                </span>
              </div>
              <div className="mt-1.5 text-[13px]" style={{ color: COLORS.textSecondary }}>
                a month in recurring profit across <strong style={{ color: COLORS.textPrimary }}>{pricedCount === urgency.openCount || pricedCount === 0 ? urgency.openCount : pricedCount}</strong>
                {pricedCount === urgency.openCount || pricedCount === 0
                  ? <> open {urgency.openCount === 1 ? 'task' : 'tasks'}</>
                  : <> of your {urgency.openCount} open tasks (the others carry no recurring profit amount)</>}, de-duplicated where fixes overlap.
              </div>

              {/* The headline is de-duplicated; row totals below are intentionally not. */}
              <div className="mt-4 grid grid-cols-3 gap-2 max-w-[460px]">
                <Stat label="Headline impact" value={fmt(urgency.monthlyRecoverable, currency)} strong />
                <Stat label="All task amounts added" value={fmt(urgency.taskRecoverableTotal, currency)} />
                <Stat label="Open tasks" value={urgency.openCount.toLocaleString()} />
              </div>

              {(urgency.lostSalesAtRisk > 0 || urgency.oneTimeRecoverable > 0 || urgency.capitalTiedUp > 0) && (
                <div className="mt-3 flex flex-col gap-1 text-[13px]" style={{ color: COLORS.textSecondary }} data-testid="urgency-separate-figures">
                  <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: COLORS.textMuted }}>Not included above</div>
                  {urgency.lostSalesAtRisk > 0 && (
                    <div>
                      <strong style={{ color: COLORS.textPrimary }}>{fmt(urgency.lostSalesAtRisk, currency)}</strong> of sales at risk
                      {salesParts.length > 0 && <>{' '}({joinList(salesParts)})</>}. This is revenue, not profit.
                    </div>
                  )}
                  {urgency.oneTimeRecoverable > 0 && (
                    <div>
                      <strong style={{ color: COLORS.textPrimary }}>{fmt(urgency.oneTimeRecoverable, currency)}</strong> in one-time claims Amazon may owe you
                      {claimParts.length > 0 && <>{' '}({joinList(claimParts)})</>}.
                    </div>
                  )}
                  {urgency.capitalTiedUp > 0 && (
                    <div>
                      <strong style={{ color: COLORS.textPrimary }}>{fmt(urgency.capitalTiedUp, currency)}</strong> of capital stuck in unsellable stock.
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="mt-3 text-[28px] font-extrabold leading-tight" style={{ color: COLORS.textPrimary }} data-testid="urgency-headline">
                <span className="tabular-nums">{urgency.openCount}</span> open {urgency.openCount === 1 ? 'task needs' : 'tasks need'} your attention
              </div>
              <div className="mt-1.5 text-[13px]" style={{ color: COLORS.textSecondary }}>
                {categoryText ? <>They cover {categoryText}. </> : null}None of them carries a recurring profit amount.
                {urgency.lostSalesAtRisk > 0 && <> {fmt(urgency.lostSalesAtRisk, currency)} of sales are at risk (revenue, not profit).</>}
                {urgency.oneTimeRecoverable > 0 && <> {fmt(urgency.oneTimeRecoverable, currency)} in one-time claims Amazon may owe you.</>}
                {urgency.capitalTiedUp > 0 && <> {fmt(urgency.capitalTiedUp, currency)} of capital is stuck in unsellable stock.</>}
              </div>
            </>
          )}
        </div>

        {/* Right: where it's going, and what threatens the account */}
        <div className="min-w-0 flex flex-col gap-4">
          {leaks.length > 0 && (
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: COLORS.textMuted }}>
                <TrendingDown size={13} /> Individual task impact
              </div>
              <ul className="m-0 p-0 list-none flex flex-col gap-2.5">
                {leaks.map((leak) => (
                  <li key={leak.key}>
                    <div className="flex items-baseline justify-between gap-3 text-[13px]">
                      <span className="truncate" style={{ color: COLORS.textPrimary }} title={leak.title}>
                        {leak.title}
                        {leak.kind !== MONEY_KIND.PROFIT && (
                          <span className="ml-1.5 text-[11px]" style={{ color: COLORS.textMuted }}>({moneyKindLabel({ errorType: leak.errorType })}, not in total)</span>
                        )}
                      </span>
                      <span className="font-semibold tabular-nums flex-shrink-0" style={{ color: '#F87171' }}>
                        {fmt(leak.amount, currency)}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,.06)' }}>
                      <div className="h-full rounded-full" style={{ width: `${Math.max(4, Math.round(leak.share * 100))}%`, background: `linear-gradient(90deg, ${RED}, #F97316)` }} />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {hasRisk && (
            <div
              role="alert"
              className="rounded-xl px-3.5 py-3 border"
              style={{ background: 'rgba(239,68,68,.10)', borderColor: 'rgba(239,68,68,.4)' }}
            >
              <div className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: '#FEE2E2' }}>
                <ShieldAlert size={16} style={{ color: '#F87171' }} />
                {accountAtRisk
                  ? <>{risks.length} {risks.length === 1 ? 'issue puts' : 'issues put'} your selling account at risk</>
                  : <>{risks.length} account {risks.length === 1 ? 'issue needs' : 'issues need'} attention</>}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {riskLabels.slice(0, MAX_RISK_LABELS).map((label) => (
                  <span key={label} className="px-2 py-0.5 rounded-md text-[11px] font-medium" style={{ background: 'rgba(239,68,68,.18)', color: '#FCA5A5' }}>
                    {label}
                  </span>
                ))}
                {riskLabels.length > MAX_RISK_LABELS && (
                  <span className="px-2 py-0.5 text-[11px]" style={{ color: '#FCA5A5' }}>+{riskLabels.length - MAX_RISK_LABELS} more</span>
                )}
              </div>
              <div className="mt-1.5 text-[11px]" style={{ color: '#FCA5A5' }}>
                {accountAtRisk
                  ? 'Left unresolved, issues like these can get a seller account suspended.'
                  : `Amazon rates your account Healthy${typeof accountHealth?.ahrScore === 'number' ? ` (rating ${accountHealth.ahrScore})` : ''}. Fix these before they affect it.`}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* CTA strip */}
      <div
        className="px-5 sm:px-6 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 border-t"
        style={{ borderColor: 'rgba(255,255,255,.06)', background: 'rgba(0,0,0,.18)' }}
      >
        {onFix ? (
        <div className="text-[13px]" style={{ color: COLORS.textSecondary }} data-testid="price-anchor">
          {usd && trial.monthlyValue > 0 ? (
            <>
              Your top {trial.covered} {trial.covered === 1 ? 'task shows' : 'tasks show'}{' '}
              <strong style={{ color: COLORS.good }}>~{fmt(trial.monthlyValue, currency)}</strong> in individual task impact.{' '}
              Our team will fix {trial.covered === 1 ? 'it' : 'them'} for <strong style={{ color: COLORS.textPrimary }}>${TRIAL_PRICE}</strong>
              .
            </>
          ) : (
            <>Hand these to our team and work through the highest-impact fixes. Plans start at <strong style={{ color: COLORS.textPrimary }}>${TRIAL_PRICE}</strong> for {TRIAL_TASKS} tasks.</>
          )}
        </div>
        ) : <span />}
        <div className="flex items-center gap-4 flex-shrink-0">
          <TotalTasks totalTasks={totalTasks} />
          {onFix && (
          <button
            type="button"
            onClick={() => onFix(hasRisk ? 'card_risk' : 'hero')}
            className="group flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-[15px] font-bold transition-transform hover:scale-[1.02] active:scale-[.99]"
            style={{
              background: 'linear-gradient(135deg, #EF4444, #F97316)',
              color: '#fff',
              boxShadow: '0 8px 24px -8px rgba(239,68,68,.7)',
            }}
          >
            <Wrench size={17} />
            Fix it now
            <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" />
          </button>
          )}
        </div>
      </div>

      {hasMoney && (
        <div className="px-5 sm:px-6 pb-3 text-[11px]" style={{ color: COLORS.textMuted, background: 'rgba(0,0,0,.18)' }}>
          Based on the last 30 days of your data. The headline is recurring profit only: duplicate impact is removed when several tasks affect the same product or the same ad spend. Lost sales and one-time claims are shown separately. Individual task amounts may overlap and may not add up to the headline.
        </div>
      )}
    </section>
  );
};

function Stat({ label, value, strong }) {
  return (
    <div className="rounded-lg px-3 py-2" style={{ background: 'rgba(0,0,0,.22)', border: '1px solid rgba(255,255,255,.05)' }}>
      <div className={`tabular-nums font-bold ${strong ? 'text-[17px]' : 'text-[15px]'}`} style={{ color: strong ? '#F87171' : COLORS.textPrimary }}>
        {value}
      </div>
      <div className="text-[10px] uppercase tracking-wide mt-0.5" style={{ color: COLORS.textMuted }}>{label}</div>
    </div>
  );
}

function TotalTasks({ totalTasks }) {
  return (
    <div className="text-right">
      <div className="text-xl font-bold tabular-nums leading-7" style={{ color: COLORS.textPrimary }} data-testid="total-tasks">
        {totalTasks}
      </div>
      <div className="text-[11px] whitespace-nowrap" style={{ color: COLORS.textMuted }}>
        {totalTasks === 1 ? 'task' : 'tasks'} in total, incl. done
      </div>
    </div>
  );
}

export default FixItUrgencyCard;
