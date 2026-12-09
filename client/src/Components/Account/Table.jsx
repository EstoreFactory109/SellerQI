import React, { useState, useMemo, useEffect } from 'react';
import { useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, ChevronDown, Calendar, AlertCircle, CheckCircle, History, Info } from 'lucide-react';
import {
  AHR_EXPLANATION,
  comparable,
  countingChangeIndex,
  formatChange,
  ratingText,
  snapshotDetails,
} from '../../utils/accountHistory.js';

const ITEMS_PER_PAGE = 10;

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
  const info = pageDataHistory || legacyHistoryInfo;
  const [currentPage, setCurrentPage] = useState(1);
  const [openRow, setOpenRow] = useState(null);

  const totalPages = Math.max(1, Math.ceil(info.length / ITEMS_PER_PAGE));
  const changeIndex = useMemo(() => countingChangeIndex(info), [info]);

  // Newest first; each row keeps its position in the date-ordered list so it can be
  // compared with the snapshot before it.
  const paginatedData = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    const withIndex = info.map((item, i) => ({ item, i })).reverse();
    return withIndex.slice(start, start + ITEMS_PER_PAGE);
  }, [currentPage, info]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(1);
    }
  }, [info.length, totalPages, currentPage]);

  const getPaginationGroup = () => {
    const group = [];
    const maxButtons = 5;

    if (totalPages <= maxButtons) {
      for (let i = 1; i <= totalPages; i++) group.push(i);
    } else {
      let startPage = Math.max(1, currentPage - 2);
      let endPage = Math.min(totalPages, currentPage + 2);

      if (currentPage <= 3) {
        startPage = 1;
        endPage = 5;
      } else if (currentPage >= totalPages - 2) {
        startPage = totalPages - 4;
        endPage = totalPages;
      }

      for (let i = startPage; i <= endPage; i++) group.push(i);
    }

    return group;
  };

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
          <History className="w-8 h-8" style={{ color: '#60a5fa' }} />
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

      {/* Table */}
      <div className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full">
            <thead>
              <tr className="bg-[#21262d] border-b border-[#30363d]">
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-300 uppercase tracking-wider">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-4 h-4" style={{ color: '#60a5fa' }} />
                    Date
                  </div>
                </th>
                <th className="px-6 py-4 text-center text-xs font-semibold text-gray-300 uppercase tracking-wider" title={AHR_EXPLANATION}>
                  <span className="inline-flex items-center gap-1">
                    Amazon health rating
                    <Info className="w-3.5 h-3.5 text-gray-400" aria-label={AHR_EXPLANATION} />
                  </span>
                </th>
                <th className="px-6 py-4 text-center text-xs font-semibold text-gray-300 uppercase tracking-wider">
                  Products with Issues
                </th>
                <th className="px-6 py-4 text-center text-xs font-semibold text-gray-300 uppercase tracking-wider" title="Open tasks when this weekly snapshot was saved, so it can differ from the live Dashboard number. Snapshots before 3 Dec 2026 were counted by an older engine and are not comparable. Click a row to see what it was made of.">
                  Total Issues
                </th>
              </tr>
            </thead>
            <tbody className="bg-[#161b22] divide-y divide-[#30363d]">
              {paginatedData.map(({ item, i }, index) => {
                // HealthScore is stored as a String: the band of Amazon's rating (see AHR_EXPLANATION).
                const healthScore = item.HealthScore !== undefined && item.HealthScore !== null ? Number(item.HealthScore) : 0;
                const previous = i > 0 ? info[i - 1] : null;
                const isOpen = openRow === i;
                const isCountChange = i === changeIndex;
                const issues = item.TotalNumberOfIssues ?? 0;
                const issueChange = comparable(item, previous) ? issues - (previous.TotalNumberOfIssues ?? 0) : null;

                return (
                  <React.Fragment key={`${item.Date}-${i}`}>
                    <motion.tr
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.3, delay: index * 0.05 }}
                      className="hover:bg-[#21262d] transition-colors duration-200 cursor-pointer"
                      onClick={() => setOpenRow(isOpen ? null : i)}
                      aria-expanded={isOpen}
                    >
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          {isOpen
                            ? <ChevronDown className="w-4 h-4 flex-shrink-0 text-gray-400" />
                            : <ChevronRight className="w-4 h-4 flex-shrink-0 text-gray-400" />}
                          <Calendar className="w-4 h-4 flex-shrink-0" style={{ color: '#60a5fa' }} />
                          <div>
                            <p className="text-sm font-medium text-gray-100">
                              {item.Date ? formatDate(item.Date) : 'N/A'}
                            </p>
                            <p className="text-xs text-gray-400">
                              {item.Date ? new Date(item.Date).toLocaleDateString('en-US', { weekday: 'long' }) : 'No date'}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-6 py-4 text-center">
                        <span className="text-sm font-semibold text-white" title={AHR_EXPLANATION}>
                          {ratingText(healthScore, item.ahrScore)}
                        </span>
                      </td>

                      <td className="px-6 py-4 text-center">
                        <span className="text-sm font-medium text-white">
                          {item.ProductsWithIssues !== undefined && item.ProductsWithIssues !== null ? item.ProductsWithIssues : 0}
                        </span>
                      </td>

                      <td className="px-6 py-4 text-center">
                        <div className="flex flex-col items-center gap-0.5">
                          {issues > 0 ? (
                            <span className="text-sm font-semibold text-red-400">{issues} Issues</span>
                          ) : (
                            <span className="flex items-center gap-1">
                              <CheckCircle className="w-3 h-3 text-green-400" />
                              <span className="text-sm font-semibold text-green-400">No Issues</span>
                            </span>
                          )}
                          {isCountChange ? (
                            <span className="text-[11px] font-medium text-amber-400" title={COUNT_CHANGE_NOTE}>New way of counting</span>
                          ) : issueChange !== null && issueChange !== 0 ? (
                            <span className={`text-[11px] ${issueChange > 0 ? 'text-red-300' : 'text-green-300'}`}>
                              {formatChange(issueChange)} from previous week
                            </span>
                          ) : null}
                        </div>
                      </td>
                    </motion.tr>
                    {isOpen && (
                      <tr className="bg-[#0d1117]">
                        <td colSpan={4} className="px-6 py-4">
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
      </div>

      {/* Enhanced Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between px-2 py-4">
          <div className="flex items-center gap-4">
            <p className="text-sm text-gray-400">
              Showing <span className="font-medium text-gray-300">{info.length > 0 ? ((currentPage - 1) * ITEMS_PER_PAGE) + 1 : 0}</span> to{' '}
              <span className="font-medium text-gray-300">{Math.min(currentPage * ITEMS_PER_PAGE, info.length)}</span> of{' '}
              <span className="font-medium text-gray-300">{info.length}</span> records
            </p>
          </div>
          
          <div className="flex items-center gap-2">
            <button
              onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
              disabled={currentPage === 1}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all ${
                currentPage === 1
                  ? 'bg-[#21262d] text-gray-500 cursor-not-allowed border border-[#30363d]' 
                  : 'bg-[#21262d] text-gray-300 hover:bg-[#161b22] border border-[#30363d] hover:border-blue-500/40'
              }`}
            >
              <ChevronLeft className="w-4 h-4" />
              Previous
            </button>
            
            <div className="flex items-center gap-1">
              {getPaginationGroup().map((page) => (
                <button
                  key={page}
                  onClick={() => setCurrentPage(page)}
                  className={`w-8 h-8 rounded-lg text-sm font-medium transition-all ${
                    currentPage === page
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-500/25'
                      : 'bg-[#21262d] text-gray-300 hover:bg-[#161b22] border border-[#30363d] hover:border-blue-500/40'
                  }`}
                >
                  {page}
                </button>
              ))}
              {totalPages > 5 && currentPage <= totalPages - 3 && (
                <span className="px-2 text-gray-500">...</span>
              )}
              {totalPages > 5 && !getPaginationGroup().includes(totalPages) && (
                <button
                  onClick={() => setCurrentPage(totalPages)}
                  className={`w-8 h-8 rounded-lg text-sm font-medium transition-all ${
                    currentPage === totalPages
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-500/25'
                      : 'bg-[#21262d] text-gray-300 hover:bg-[#161b22] border border-[#30363d] hover:border-blue-500/40'
                  }`}
                >
                  {totalPages}
                </button>
              )}
            </div>
            
            <button
              onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
              disabled={currentPage === totalPages}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all ${
                currentPage === totalPages
                  ? 'bg-[#21262d] text-gray-500 cursor-not-allowed border border-[#30363d]' 
                  : 'bg-[#21262d] text-gray-300 hover:bg-[#161b22] border border-[#30363d] hover:border-blue-500/40'
              }`}
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </motion.div>
  );
};

export default AccountSnapshotTable;
