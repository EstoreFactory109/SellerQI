import React from 'react';
import { ShieldAlert, Wrench, TrendingDown, ArrowRight } from 'lucide-react';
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
 * @param {number} props.totalTasks - every task for the marketplace, any status (only tells "no tasks yet" from "all done")
 * @param {number} [props.openTasks] - the open tasks, the number the card shows (same as the sidebar badge)
 * @param {string} props.currency - marketplace currency symbol
 * @param {(source: string) => void} [props.onFix] Without it there is no "Fix it now" button
 *   and no price line — the Fix it packages are switched off (VITE_FIX_IT_PACKAGES).
 * @param {Object|null} [props.accountHealth] - Amazon's own verdict ({status, ahrScore,
 *   accountStatus}) from the newest seller performance report. "Account at risk" is
 *   only said when Amazon does not rate the account Healthy and normal; without it,
 *   the cautious wording stays.
 */
const FixItUrgencyCard = ({ urgency, openSummary = {}, totalTasks = 0, openTasks, currency = '$', onFix, accountHealth = null }) => {
  // The number shown is the OPEN tasks, the same count as the sidebar badge. totalTasks (every task,
  // any status) only tells "no tasks yet" apart from "every task is done".
  const shownTasks = openTasks ?? totalTasks;
  const hasMoney = urgency.monthlyRecoverable > 0;
  const risks = urgency.accountRisks || [];
  const hasRisk = risks.length > 0;
  // Every open account task (the Account Issues page and its menu badge), not only the risky ones.
  const accountOpen = Number(openSummary?.openByCategory?.account) || 0;
  // Kulture Games read "account at risk" over a product safety issue while Amazon
  // rated it Healthy (rating 336). The issues are still listed; only the claim changes.
  const amazonSaysHealthy = !!accountHealth
    && accountHealth.status === 'Healthy'
    && String(accountHealth.accountStatus || '').toUpperCase() === 'NORMAL';
  const accountAtRisk = hasRisk && !amazonSaysHealthy;
  const hasOpen = urgency.openCount > 0;
  const severe = hasMoney || hasRisk;

  if (totalTasks === 0 || !hasOpen) {
    return (
      <div className="rounded-[10px] border px-5 py-[16.2px] mb-3 flex items-center justify-between gap-4"
        style={{ background: COLORS.surface, borderColor: COLORS.border }}>
        <div>
          <div className="text-[1rem] font-semibold" style={{ color: COLORS.textPrimary }} data-testid="urgency-headline">
            {totalTasks === 0 ? 'No tasks yet' : 'Every task is done — nice work.'}
          </div>
          <div className="mt-1 text-[0.875rem]" style={{ color: COLORS.textMuted }}>
            {totalTasks === 0
              ? 'Tasks are generated from the issues we find on your account.'
              : 'New issues will appear here as soon as we find them.'}
          </div>
        </div>
        <TotalTasks openTasks={shownTasks} />
      </div>
    );
  }

  // Only recurring-profit tasks are valued here, like the headline; lost sales and claims are
  // different kinds of money and are not added into "individual task impact".
  const pricedCount = Number(openSummary.pricedProfitCount) || 0;
  const trial = packageValueFromAmounts(openSummary.topProfitAmounts || [], TRIAL_TASKS);
  // Which tasks the anchor means: the ones with the biggest monthly profit amounts, named by their amounts so
  // the seller can find them in the list (Basecamp: "top 2 tasks show ~$281" matched nothing on the page).
  const trialAmounts = [...(openSummary.topProfitAmounts || [])]
    .map(Number).filter((a) => a > 0).sort((a, b) => b - a).slice(0, trial.covered);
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
      className="relative rounded-[10px] overflow-hidden mb-3 border"
      style={{
        borderColor: severe ? 'rgba(229, 72, 77,.55)' : 'rgba(247, 144, 9,.5)',
        background: severe
          ? `linear-gradient(135deg, rgba(229, 72, 77,.16) 0%, rgba(229, 72, 77,.04) 45%, ${COLORS.surface} 100%)`
          : `linear-gradient(135deg, rgba(247, 144, 9,.12) 0%, rgba(247, 144, 9,.03) 45%, ${COLORS.surface} 100%)`,
        boxShadow: severe
          ? '0 0 0 1px rgba(229, 72, 77,.12), 0 8px 30px rgba(229, 72, 77,.14)'
          : '0 0 0 1px rgba(247, 144, 9,.1), 0 8px 30px rgba(247, 144, 9,.1)',
      }}
    >
      {/* accent bar down the left edge */}
      <span aria-hidden="true" className="absolute left-0 top-0 bottom-0 w-1" style={{ background: severe ? RED : AMBER }} />
      <div className="px-5 pt-4 pb-4 grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-5">
        {/* Left: the account-level impact */}
        <div className="min-w-0">
          <span
            className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md text-[0.75rem] font-semibold uppercase tracking-wide"
            style={{ background: severe ? 'rgba(229, 72, 77,.18)' : 'rgba(247, 144, 9,.18)', color: severe ? '#FDA29B' : '#FEC84B' }}
          >
            <span className="relative flex h-2 w-2" aria-hidden="true">
              <span className="motion-safe:animate-ping absolute inline-flex h-full w-full rounded-full opacity-75" style={{ background: severe ? '#F2686C' : '#F79009' }} />
              <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: severe ? '#F2686C' : '#F79009' }} />
            </span>
            {accountAtRisk ? 'Action needed — account at risk' : 'Action needed'}
          </span>

          {hasMoney ? (
            <>
              <div className="mt-2.5 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                Potential Profit Impact
              </div>
              <div className="flex items-baseline gap-2 flex-wrap" data-testid="urgency-headline">
                <span className="text-[2.75rem] font-bold leading-none tabular-nums" style={{ color: '#F2686C', textShadow: '0 0 24px rgba(229, 72, 77,.35)' }}>
                  {fmt(urgency.monthlyRecoverable, currency)}
                </span>
                <span className="text-[0.875rem] font-medium" style={{ color: COLORS.textPrimary }}>
                  estimate{urgency.estimatedShare > 0.5 ? ' (est.)' : ''}
                </span>
              </div>
              <div className="mt-1.5 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                a month in recurring profit across <strong style={{ color: COLORS.textPrimary }}>{pricedCount === urgency.openCount || pricedCount === 0 ? urgency.openCount : pricedCount}</strong>
                {pricedCount === urgency.openCount || pricedCount === 0
                  ? <> open {urgency.openCount === 1 ? 'task' : 'tasks'}</>
                  : <> of your {urgency.openCount} open tasks (the others carry no recurring profit amount)</>}, de-duplicated where fixes overlap.
              </div>

              {(urgency.lostSalesAtRisk > 0 || urgency.oneTimeRecoverable > 0 || urgency.capitalTiedUp > 0) && (
                <div className="mt-3 flex flex-col gap-1 text-[0.875rem]" style={{ color: COLORS.textSecondary }} data-testid="urgency-separate-figures">
                  <div className="text-[0.75rem] font-medium" style={{ color: COLORS.textMuted }}>Not included above</div>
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
              <div className="mt-2.5 text-[1.5rem] font-bold leading-tight" style={{ color: COLORS.textPrimary }} data-testid="urgency-headline">
                <span className="tabular-nums">{urgency.openCount}</span> open {urgency.openCount === 1 ? 'task needs' : 'tasks need'} your attention
              </div>
              <div className="mt-1.5 text-[0.875rem]" style={{ color: COLORS.textSecondary }}>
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
              <div className="flex items-center gap-1.5 text-[0.75rem] font-medium mb-2" style={{ color: COLORS.textMuted }}>
                <TrendingDown size={13} /> Individual task impact
              </div>
              <ul className="m-0 p-0 list-none flex flex-col gap-2.5">
                {leaks.map((leak) => (
                  <li key={leak.key}>
                    <div className="flex items-baseline justify-between gap-3 text-[0.875rem]">
                      <span className="truncate" style={{ color: COLORS.textPrimary }} title={leak.title}>
                        {leak.title}
                        {leak.kind !== MONEY_KIND.PROFIT && (
                          <span className="ml-1.5 text-[0.6875rem]" style={{ color: COLORS.textMuted }}>({moneyKindLabel({ errorType: leak.errorType })}, not in total)</span>
                        )}
                      </span>
                      <span className="font-semibold tabular-nums flex-shrink-0" style={{ color: '#F2686C' }}>
                        {fmt(leak.amount, currency)}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,.06)' }}>
                      <div className="h-full rounded-full" style={{ width: `${Math.max(4, Math.round(leak.share * 100))}%`, background: `linear-gradient(90deg, ${RED}, #F79009)` }} />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {hasRisk && (
            <div
              role="alert"
              className="px-3.5 py-3"
              style={{ background: 'rgba(229, 72, 77,.14)', border: '1px solid rgba(229, 72, 77,.6)', borderRadius: 7.2 }}
            >
              <div className="flex items-center gap-2 text-[0.8125rem] font-medium" style={{ color: '#FEE4E2' }}>
                <ShieldAlert size={16} style={{ color: '#F2686C' }} />
                {accountAtRisk
                  ? <>{risks.length} {risks.length === 1 ? 'issue puts' : 'issues put'} your selling account at risk</>
                  : <>{risks.length} account {risks.length === 1 ? 'issue needs' : 'issues need'} attention</>}
              </div>
              {/* The Account Issues page lists every open account task, the smaller ones too (Basecamp: "1 account
                  issue" here, "2 metrics" there). Say how the two numbers relate. */}
              {accountOpen > risks.length && (
                <div className="mt-1 text-[0.75rem]" style={{ color: '#FDA29B' }} data-testid="account-open-total">
                  {accountOpen} open on Account Issues in all; the other {accountOpen - risks.length === 1 ? 'one is' : `${accountOpen - risks.length} are`} smaller.
                </div>
              )}
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {riskLabels.slice(0, MAX_RISK_LABELS).map((label) => (
                  <span key={label} className="px-2 py-0.5 rounded-md text-[0.75rem] font-medium" style={{ background: 'rgba(229, 72, 77,.18)', color: '#FDA29B' }}>
                    {label}
                  </span>
                ))}
                {riskLabels.length > MAX_RISK_LABELS && (
                  <span className="px-2 py-0.5 text-[0.6875rem]" style={{ color: '#FDA29B' }}>+{riskLabels.length - MAX_RISK_LABELS} more</span>
                )}
              </div>
              <div className="mt-1.5 text-[0.7813rem]" style={{ color: '#FDA29B' }}>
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
        className="px-5 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3 border-t"
        style={{ borderColor: 'rgba(255,255,255,.06)', background: 'rgba(0,0,0,.18)' }}
      >
        {onFix ? (
        <div className="text-[0.875rem]" style={{ color: COLORS.textSecondary }} data-testid="price-anchor">
          {usd && trial.monthlyValue > 0 ? (
            <>
              Your {trial.covered === 1 ? 'task' : `${trial.covered} tasks`} with the biggest monthly profit amount{trial.covered === 1 ? '' : 's'}
              {trialAmounts.length > 1 && <> ({joinList(trialAmounts.map((a) => fmt(a, currency, 2)))})</>}{' '}
              {trial.covered === 1 ? 'shows' : 'show'}{' '}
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
          <TotalTasks openTasks={shownTasks} />
          {onFix && (
          <button
            type="button"
            onClick={() => onFix(hasRisk ? 'card_risk' : 'hero')}
            className="group flex items-center justify-center gap-2 px-6 py-3 rounded-lg text-[0.9375rem] font-semibold transition-all hover:!bg-[#DC3E42] hover:-translate-y-px"
            style={{
              background: '#E5484D',
              color: '#fff',
              boxShadow: '0 6px 20px rgba(229, 72, 77,.4)',
            }}
          >
            <Wrench size={16} />
            Fix it now
            <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" />
          </button>
          )}
        </div>
      </div>

      {hasMoney && (
        <div className="px-5 pb-3 text-[0.75rem]" style={{ color: COLORS.textMuted, background: 'rgba(0,0,0,.18)' }}>
          Based on the last 30 days of your data. The headline is recurring profit only: duplicate impact is removed when several tasks affect the same product or the same ad spend. Lost sales and one-time claims are shown separately. Individual task amounts may overlap and may not add up to the headline.
        </div>
      )}
    </section>
  );
};

function TotalTasks({ openTasks }) {
  return (
    <div className="text-right">
      <div className="text-[1.125rem] font-semibold tabular-nums leading-6" style={{ color: COLORS.textPrimary }} data-testid="total-tasks">
        {openTasks}
      </div>
      <div className="text-[0.7813rem] whitespace-nowrap" style={{ color: COLORS.textMuted }}>
        open {openTasks === 1 ? 'task' : 'tasks'}
      </div>
    </div>
  );
}

export default FixItUrgencyCard;
