import React, { useState, useMemo, useEffect } from 'react';
import { useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { History } from 'lucide-react';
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
      {/* Same table as Bid Bison's: left-aligned headers with a divider between them, plain rows */}
      <div className="overflow-x-auto">
        <table className="bb-table bb-table-roomy min-w-full">
          <thead>
            <tr>
              <th className="text-left">Date</th>
              <th className="text-left">Health Score</th>
              <th className="text-left">Products with Issues</th>
              <th className="text-left" title="Open tasks when this weekly snapshot was saved (older weeks were counted by the previous check engine), so it can differ from the live Dashboard number.">
                Total Issues
              </th>
            </tr>
          </thead>
          <tbody>
            {paginatedData.map((item, index) => {
              // HealthScore is stored as a String in the DB, so convert it for display
              const healthScore = item.HealthScore !== undefined && item.HealthScore !== null ? Number(item.HealthScore) : 0;
              const issues = item.TotalNumberOfIssues || 0;
              return (
                <tr key={`${item.Date}-${index}`}>
                  <td>{item.Date ? formatDate(item.Date) : 'N/A'}</td>
                  <td>{healthScore}%</td>
                  <td>{item.ProductsWithIssues !== undefined && item.ProductsWithIssues !== null ? item.ProductsWithIssues : 0}</td>
                  <td style={{ color: issues > 0 ? '#F2686C' : '#12B76A', fontWeight: 600 }}>
                    {issues > 0 ? `${issues} Issues` : 'No Issues'}
                  </td>
                </tr>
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
