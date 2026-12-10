import React from 'react';
import { useState } from 'react';
import { Lightbulb, ChevronDown, ChevronUp, Loader2, Shield } from 'lucide-react';
import { motion } from 'framer-motion';
import { COLORS } from '../Shared/index.js';
import { fixLook, isHugeLoss } from '../Shared/severity.js';

/**
 * SuggestionList - Displays profitability issues as one card per issue (loss figure + product + fix sentence)
 *
 * @param {Array} suggestionsData - Legacy client-side suggestions (strings)
 * @param {Array} issuesData - Backend-calculated profitability issues with recommendations
 * @param {Object} issuesSummary - Summary counts (totalIssues)
 * @param {boolean} issuesLoading - Loading state for issues
 * @param {Function} onLoadMore - Callback to load more issues
 * @param {boolean} hasMore - Whether more issues can be loaded
 * @param {Function} onFixNow - Callback invoked when a card's "Fix now" CTA is clicked
 */
const SuggestionList = ({
  suggestionsData = [],
  issuesData = [],
  issuesSummary = null,
  issuesLoading = false,
  onLoadMore,
  hasMore = false,
  onFixNow,
}) => {
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);

  const useBackendIssues = issuesData && issuesData.length > 0;

  // Convert backend issues to cards: { asin, productName, lossAmount, issue, suggestion }
  const convertBackendIssue = (issue) => {
    const netProfit = issue.netProfit || 0;
    let issueText = '';
    if (issue.issueType === 'negative_profit') {
      issueText = `Losing $${Math.abs(netProfit).toFixed(2)} on this product (${(issue.profitMargin || 0).toFixed(1)}% margin). Sales: $${(issue.sales || 0).toFixed(2)}, Ads: $${(issue.adsSpend || 0).toFixed(2)}, Fees: $${(issue.amazonFees || 0).toFixed(2)}.`;
    } else {
      issueText = `Profit margin is only ${(issue.profitMargin || 0).toFixed(1)}% (below 10% threshold). Net profit: $${netProfit.toFixed(2)} on $${(issue.sales || 0).toFixed(2)} sales.`;
    }
    const suggestionText = issue.recommendation
      ? (issue.recommendation.description || issue.recommendation.title || issue.recommendation.action || '')
      : 'Review pricing, PPC spend, and fees to improve profitability.';
    return {
      asin: issue.asin,
      productName: issue.productName || '—',
      lossAmount: netProfit < 0 ? netProfit : null,
      issue: issueText,
      suggestion: suggestionText,
    };
  };

  // Convert legacy client-side suggestions (string) to cards
  const convertLegacySuggestion = (suggestion) => {
    if (typeof suggestion === 'string') {
      return {
        asin: '—',
        productName: '—',
        lossAmount: null,
        issue: suggestion,
        suggestion: 'Review and optimize this product’s profitability.',
      };
    }
    return {
      asin: suggestion.asin || '—',
      productName: suggestion.productName || '—',
      lossAmount: null,
      issue: suggestion.message || suggestion.issue || '—',
      suggestion: suggestion.action || suggestion.suggestion || '—',
    };
  };

  const rows = useBackendIssues
    ? issuesData.map(convertBackendIssue)
    : suggestionsData.map((s) => convertLegacySuggestion(s));

  const showIssuesSkeleton = issuesLoading && !(issuesData?.length > 0);

  const totalIssuesCount = useBackendIssues && issuesSummary ? issuesSummary.totalIssues : rows.length;

  const rowsToDisplay = useBackendIssues
    ? rows
    : (showAllSuggestions ? rows : rows.slice(0, 10));

  return (
    <div className="rounded-lg overflow-hidden" style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}` }}>
      <div className="p-3 border-b" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Lightbulb className="w-5 h-5" style={{ color: COLORS.watch }} />
            <div>
              <h3 className="m-0 text-[1.25rem] leading-7 font-bold" style={{ color: COLORS.textPrimary }}>Issues &amp; suggestions</h3>
              <p className="m-0 text-[0.875rem]" style={{ color: COLORS.textMuted }}>Products losing money or earning thin margins, and what to do about each.</p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-[0.75rem] font-semibold" style={{ color: COLORS.textSecondary }}>Total Issues</div>
            <div className="text-[1.25rem] font-bold" style={{ color: totalIssuesCount > 0 ? '#F2686C' : COLORS.good }}>
              {issuesLoading ? <Loader2 className="w-4 h-4 animate-spin inline" /> : totalIssuesCount}
            </div>
          </div>
        </div>
      </div>

      <div className="p-3">
        {showIssuesSkeleton ? (
          <div className="space-y-2" aria-hidden>
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="h-16 rounded border"
                style={{ background: COLORS.surfaceElevated, borderColor: COLORS.border }}
              >
                <div className="animate-pulse h-full rounded" style={{ background: COLORS.border, width: `${100 - i * 5}%` }} />
              </div>
            ))}
          </div>
        ) : rowsToDisplay.length > 0 ? (
          <>
            <div className="flex flex-col gap-3">
              {rowsToDisplay.map((row, idx) => {
                // Red only for a big loss; a thin margin or a small loss is amber, not an alarm
                const look = fixLook(isHugeLoss(row.lossAmount));
                return (
                <div
                  key={idx}
                  className="relative overflow-hidden rounded-lg"
                  style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.border}`, padding: '14.4px 18px 14.4px 19.8px' }}
                >
                  <div className="absolute left-0 top-0 bottom-0" style={{ width: '2.7px', background: look.bar }} />
                  <div className="flex items-center gap-5 flex-wrap">
                    <div className="min-w-0 flex-1">
                      {row.lossAmount != null && (
                        <div className="text-base font-bold" style={{ color: look.text, marginBottom: '2.7px' }}>
                          Losing ${Math.abs(row.lossAmount).toFixed(2)}
                        </div>
                      )}
                      <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: '8.1px' }}>
                        <span className="text-xs truncate" style={{ color: COLORS.textMuted }}>{row.productName}</span>
                        {row.asin !== '—' && (
                          <span className="text-[0.625rem] font-mono px-1.5 py-0.5 rounded" style={{ color: '#F2686C', background: 'rgba(229, 72, 77,0.15)' }}>{row.asin}</span>
                        )}
                      </div>
                      <p className="text-[0.8125rem] leading-5" style={{ color: '#D5DAE1', maxWidth: '86ch' }}>{row.suggestion || row.issue}</p>
                    </div>
                    {onFixNow && (
                      <button
                        type="button"
                        onClick={() => onFixNow(row.asin)}
                        className="flex-shrink-0 rounded-lg text-[0.8125rem] font-semibold transition-colors"
                        style={{ padding: '8.1px 13.5px', background: look.bg, color: look.fg }}
                      >
                        Fix now
                      </button>
                    )}
                  </div>
                </div>
                );
              })}
            </div>

            {!useBackendIssues && rows.length > 10 && (
              <div className="flex justify-center py-2 mt-1 border-t" style={{ borderColor: COLORS.border }}>
                <motion.button
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => setShowAllSuggestions(!showAllSuggestions)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border"
                  style={{ background: COLORS.surfaceElevated, borderColor: COLORS.border, color: '#F2686C' }}
                >
                  {showAllSuggestions ? (
                    <><ChevronUp className="w-3 h-3" /> Show Less</>
                  ) : (
                    <><ChevronDown className="w-3 h-3" /> Show {rows.length - 10} More</>
                  )}
                </motion.button>
              </div>
            )}

            {useBackendIssues && hasMore && onLoadMore && (
              <div className="flex justify-center py-2 mt-1 border-t" style={{ borderColor: COLORS.border }}>
                <motion.button
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={onLoadMore}
                  disabled={issuesLoading}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border disabled:opacity-60 disabled:cursor-not-allowed"
                  style={{ background: COLORS.surfaceElevated, borderColor: COLORS.border, color: issuesLoading ? COLORS.textMuted : '#F2686C' }}
                >
                  {issuesLoading ? (
                    <><Loader2 className="w-3 h-3 animate-spin" /> Loading...</>
                  ) : (
                    <><ChevronDown className="w-3 h-3" /> Load More ({totalIssuesCount - rows.length} remaining)</>
                  )}
                </motion.button>
              </div>
            )}
          </>
        ) : (
          <div className="text-center py-8">
            <div className="flex flex-col items-center gap-2">
              <Shield className="w-5 h-5" style={{ color: COLORS.good }} />
              <h3 className="text-sm font-medium" style={{ color: COLORS.textPrimary }}>All Good!</h3>
              <p className="text-xs" style={{ color: COLORS.textSecondary }}>No profitability issues at this time.</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default SuggestionList;
