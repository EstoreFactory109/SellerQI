import React, { useState, useMemo, useEffect } from 'react';
import { useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { AlertCircle, ChevronDown, ChevronRight, History, Info } from 'lucide-react';
import { filterHistoryByRange } from '../../utils/historyRange.js';
import { TablePagination } from '../Shared/index.js';
import {
  AHR_EXPLANATION,
  comparable,
  countingChangeIndexIn,
  formatChange,
  ratingText,
  snapshotDetails,
} from '../../utils/accountHistory.js';


const COUNT_CHANGE_NOTE = 'From this snapshot the total counts every open task on the Tasks page. Earlier weeks used an older count, so they are not comparable.';

const changeClass = (n) => (n > 0 ? 'text-red-300' : n < 0 ? 'text-green-300' : 'text-gray-500');

/** What one snapshot was made of, and what rose or fell from the week before. */
export const SnapshotDetails = ({ item, previous, isCountChange }) => {
  const details = snapshotDetails(item, previous);
  if (!details.available) {
    return (
      <p className="text-xs text-gray-400">
        This snapshot only saved its totals. Weekly snapshots from now on also save the open tasks
        by category and by issue type, so you can see what was added or fixed.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {isCountChange && <p className="text-xs text-amber-300">{COUNT_CHANGE_NOTE}</p>}
      {!details.compared && !isCountChange && previous && (
        <p className="text-xs text-gray-400">The week before did not save a breakdown, so changes are not shown.</p>
      )}
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1.5">Open tasks by category</p>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {details.categories.map((c) => (
            <div key={c.key} className="rounded-md border border-[#30363d] px-3 py-2">
              <p className="text-xs text-gray-400">{c.label}</p>
              <p className="text-sm font-semibold text-white">{c.count}</p>
              {c.change !== null && (
                <p className={`text-[11px] ${changeClass(c.change)}`}>{formatChange(c.change)}</p>
              )}
            </div>
          ))}
        </div>
      </div>
      {details.types.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1.5">Most common issues</p>
          <ul className="divide-y divide-[#30363d]">
            {details.types.map((t) => (
              <li key={t.key} className="flex items-center justify-between gap-4 py-1.5 text-sm">
                <span className="text-gray-200">
                  {t.label} <span className="text-xs text-gray-500">· {t.category}</span>
                </span>
                <span className="flex items-center gap-3 whitespace-nowrap">
                  <span className="font-semibold text-white">{t.count}</span>
                  {t.change !== null && (
                    <span className={`text-[11px] w-16 text-right ${changeClass(t.change)}`}>{formatChange(t.change)}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

const AccountSnapshotTable = () => {
  // Read from PageDataSlice (new) with fallback to legacy HistorySlice
  const pageDataHistory = useSelector(state => state.pageData?.accountHistory?.data?.accountHistory);
  const legacyHistoryInfo = useSelector(state => state.History?.HistoryInfo || []);
  const allInfo = pageDataHistory || legacyHistoryInfo;
  // Same range as the chart above: the one chosen in the top bar
  const startDate = useSelector(state => state.Dashboard?.DashBoardInfo?.startDate);
  const endDate = useSelector(state => state.Dashboard?.DashBoardInfo?.endDate);
  const info = useMemo(() => filterHistoryByRange(allInfo, startDate, endDate), [allInfo, startDate, endDate]);
  const [currentPage, setCurrentPage] = useState(1);
  const [ITEMS_PER_PAGE, setPageSize] = useState(10);
  const [openRow, setOpenRow] = useState(null);

  const totalPages = Math.max(1, Math.ceil(info.length / ITEMS_PER_PAGE));
  // Found on the whole history, so the change is marked even when it is the first snapshot in the range.
  const changeIndex = useMemo(() => countingChangeIndexIn(info, allInfo), [info, allInfo]);

  // Newest first; each row keeps its position in the date-ordered list so it can be
  // compared with the snapshot before it.
  const paginatedData = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    const withIndex = info.map((item, i) => ({ item, i })).reverse();
    return withIndex.slice(start, start + ITEMS_PER_PAGE);
  }, [currentPage, info, ITEMS_PER_PAGE]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(1);
    }
  }, [info.length, totalPages, currentPage]);

  // Helper function to format date nicely
  const formatDate = (dateString) => {
    const date = new Date(dateString);
    return date.toLocaleDateString("en-GB", {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }).replace(/^(\d+)(?= )/, d => d + (['th','st','nd','rd'][((d = +d) % 100 >> 3 ^ 1) && d % 10] || 'th'));
  };

  if (!Array.isArray(info) || info.length === 0) {
    return (
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.4 }}
        className="text-center py-12"
      >
        <div className="flex flex-col items-center gap-4">
          <History className="w-8 h-8" style={{ color: '#F2686C' }} />
          <div className="space-y-2">
            <h4 className="text-lg font-semibold text-gray-100">No Historical Records</h4>
            <p className="text-sm text-gray-400 max-w-md">
              No historical data found. Records will appear here once your account analysis runs.
            </p>
          </div>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6 }}
      className="space-y-6"
    >
      {changeIndex >= 0 && (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>
            From {formatDate(info[changeIndex].Date)} the issue total counts every open task on the Tasks page.
            Earlier weeks used an older count that left out most ads, inventory and profitability checks,
            so the change from the week before is mostly the new counting, not new or fixed problems.
          </span>
        </div>
      )}

      {/* Same table as Bid Bison's: left-aligned headers with a divider between them, plain rows.
          A row opens to show what that snapshot was made of. */}
      <div className="overflow-x-auto">
        <table className="bb-table bb-table-roomy min-w-full">
          <thead>
            <tr>
              <th className="text-left">Date</th>
              <th className="text-left">
                {/* A real hover/focus tooltip: the browser's title tip took a long still hover and was missed. */}
                <span className="group relative inline-flex items-center gap-1">
                  <span>Amazon health rating</span>
                  <button type="button" className="inline-flex p-0 border-0 bg-transparent cursor-help" aria-label={AHR_EXPLANATION}>
                    <Info className="w-3.5 h-3.5" style={{ color: '#9AA4B2' }} aria-hidden="true" />
                  </button>
                  <span role="tooltip" className="pointer-events-none absolute left-0 top-full z-20 mt-1.5 hidden w-72 rounded-md border border-[#2E3542] bg-[#1B202A] px-3 py-2 text-left text-xs font-normal normal-case tracking-normal text-gray-200 shadow-lg group-hover:block group-focus-within:block">
                    {AHR_EXPLANATION}
                  </span>
                </span>
              </th>
              <th className="text-left">Products with Issues</th>
              <th className="text-left" title="Open tasks when this weekly snapshot was saved, so it can differ from the live Dashboard number. Snapshots before 3 Dec 2026 were counted by an older engine and are not comparable. Click a row to see what it was made of.">
                Total Issues
              </th>
            </tr>
          </thead>
          <tbody>
            {paginatedData.map(({ item, i }) => {
              // HealthScore is stored as a String: the band of Amazon's rating (see AHR_EXPLANATION).
              const healthScore = item.HealthScore !== undefined && item.HealthScore !== null ? Number(item.HealthScore) : 0;
              const previous = i > 0 ? info[i - 1] : null;
              const isOpen = openRow === i;
              const isCountChange = i === changeIndex;
              const issues = item.TotalNumberOfIssues ?? 0;
              const issueChange = comparable(item, previous) ? issues - (previous.TotalNumberOfIssues ?? 0) : null;
              return (
                <React.Fragment key={`${item.Date}-${i}`}>
                  <tr
                    className="cursor-pointer"
                    onClick={() => setOpenRow(isOpen ? null : i)}
                    aria-expanded={isOpen}
                  >
                    <td>
                      <span className="inline-flex items-center gap-2">
                        {isOpen
                          ? <ChevronDown className="w-4 h-4 flex-shrink-0" style={{ color: '#9AA4B2' }} />
                          : <ChevronRight className="w-4 h-4 flex-shrink-0" style={{ color: '#9AA4B2' }} />}
                        {item.Date ? formatDate(item.Date) : 'N/A'}
                      </span>
                    </td>
                    <td title={AHR_EXPLANATION}>{ratingText(healthScore, item.ahrScore)}</td>
                    <td>{item.ProductsWithIssues !== undefined && item.ProductsWithIssues !== null ? item.ProductsWithIssues : 0}</td>
                    <td>
                      <div className="flex flex-col gap-0.5">
                        <span style={{ color: issues > 0 ? '#F2686C' : '#12B76A', fontWeight: 600 }}>
                          {issues > 0 ? `${issues} Issues` : 'No Issues'}
                        </span>
                        {isCountChange ? (
                          <span className="text-[0.6875rem] font-medium" style={{ color: '#F5A524' }} title={COUNT_CHANGE_NOTE}>New way of counting</span>
                        ) : issueChange !== null && issueChange !== 0 ? (
                          <span className="text-[0.6875rem]" style={{ color: issueChange > 0 ? '#F2686C' : '#12B76A' }}>
                            {formatChange(issueChange)} from previous week
                          </span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={4} style={{ background: '#1B202A' }}>
                        <SnapshotDetails item={item} previous={previous} isCountChange={isCountChange} />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <TablePagination
        page={currentPage}
        pageSize={ITEMS_PER_PAGE}
        total={info.length}
        onPage={setCurrentPage}
        onPageSize={(n) => { setPageSize(n); setCurrentPage(1); }}
      />
    </motion.div>
  );
};

export default AccountSnapshotTable;
