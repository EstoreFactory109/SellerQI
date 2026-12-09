import React, { useState, useMemo, useEffect } from 'react';
import { useSelector } from 'react-redux';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronLeft, ChevronRight, Calendar, TrendingUp, TrendingDown, AlertCircle, CheckCircle, History } from 'lucide-react';
import { filterHistoryByRange } from '../../utils/historyRange.js';
import { TablePagination } from '../Shared/index.js';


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

  console.log("🔍 ACCOUNT HISTORY DATA IN TABLE COMPONENT:");
  console.log("Page Data History:", pageDataHistory);
  console.log("Legacy History Info:", legacyHistoryInfo);
  console.log("Final History Info:", info);
  console.log("Number of history records:", info ? info.length : 0);

  const totalPages = Math.max(1, Math.ceil(info.length / ITEMS_PER_PAGE));

  const paginatedData = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    const reversedInfo = [...info].reverse();
    return reversedInfo.slice(start, start + ITEMS_PER_PAGE);
  }, [currentPage, info, ITEMS_PER_PAGE]);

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

  // Helper function to get health score status
  const getHealthStatus = (score) => {
    if (score >= 85) return { status: 'excellent', color: 'text-green-400', bg: 'bg-green-500/10', icon: CheckCircle };
    if (score >= 70) return { status: 'good', color: 'text-blue-400', bg: 'bg-blue-500/10', icon: TrendingUp };
    if (score >= 50) return { status: 'warning', color: 'text-yellow-400', bg: 'bg-yellow-500/10', icon: AlertCircle };
    return { status: 'critical', color: 'text-red-400', bg: 'bg-red-500/10', icon: TrendingDown };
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
      {/* Table */}
      <div className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="bb-table min-w-full">
            <thead>
              <tr className="bg-[#1B202A] border-b border-[#2E3542]">
                <th className="px-6 py-4 text-left text-xs font-semibold text-gray-300 uppercase tracking-wider">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-4 h-4" style={{ color: '#F2686C' }} />
                    Date
                  </div>
                </th>
                <th className="px-6 py-4 text-center text-xs font-semibold text-gray-300 uppercase tracking-wider">
                  Health Score
                </th>
                <th className="px-6 py-4 text-center text-xs font-semibold text-gray-300 uppercase tracking-wider">
                  Products with Issues
                </th>
                <th className="px-6 py-4 text-center text-xs font-semibold text-gray-300 uppercase tracking-wider" title="Open tasks when this weekly snapshot was saved (older weeks were counted by the previous check engine), so it can differ from the live Dashboard number.">
                  Total Issues
                </th>
              </tr>
            </thead>
            <tbody className="bg-[#151922] divide-y divide-[#2E3542]">
              <AnimatePresence>
                {paginatedData.map((item, index) => {
                  console.log(`🔍 ACCOUNT HISTORY TABLE ROW ${index + 1} DATA:`, {
                    Date: item.Date,
                    HealthScore: item.HealthScore,
                    TotalProducts: item.TotalProducts,
                    ProductsWithIssues: item.ProductsWithIssues,
                    TotalNumberOfIssues: item.TotalNumberOfIssues,
                    fullItem: item
                  });
                  
                  // HealthScore is stored as String in DB, convert to number for display
                  const healthScore = item.HealthScore !== undefined && item.HealthScore !== null ? Number(item.HealthScore) : 0;
                  const healthInfo = getHealthStatus(healthScore);
                  
                  return (
                    <motion.tr
                      key={`${item.Date}-${index}`}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -10 }}
                      transition={{ duration: 0.3, delay: index * 0.05 }}
                      className="hover:bg-[#1B202A] transition-colors duration-200"
                    >
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          <Calendar className="w-4 h-4 flex-shrink-0" style={{ color: '#F2686C' }} />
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
                        <span className="text-sm font-semibold text-white">
                          {healthScore}%
                        </span>
                      </td>
                      
                      <td className="px-6 py-4 text-center">
                        <span className="text-sm font-medium text-white">
                          {item.ProductsWithIssues !== undefined && item.ProductsWithIssues !== null ? item.ProductsWithIssues : 0}
                        </span>
                      </td>
                      
                      <td className="px-6 py-4 text-center">
                        <div className="flex items-center justify-center gap-1">
                          {(item.TotalNumberOfIssues || 0) > 0 ? (
                            <span className="text-sm font-semibold text-red-400">
                              {item.TotalNumberOfIssues !== undefined && item.TotalNumberOfIssues !== null ? item.TotalNumberOfIssues : 0} Issues
                            </span>
                          ) : (
                            <>
                              <CheckCircle className="w-3 h-3 text-green-400" />
                              <span className="text-sm font-semibold text-green-400">
                                No Issues
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                    </motion.tr>
                  );
                })}
              </AnimatePresence>
            </tbody>
          </table>
        </div>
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
