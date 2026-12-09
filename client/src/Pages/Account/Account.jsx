import React from 'react';
import { motion } from 'framer-motion';
import { History, BarChart3 } from 'lucide-react';
import { useSelector } from 'react-redux';
import Table from '../../Components/Account/Table.jsx';
import Chart from '../../Components/Account/Chart.jsx';
import { useAccountHistoryData } from '../../hooks/usePageData.js';
import { SkeletonChart, SkeletonTableBody } from '../../Components/Skeleton/PageSkeletons.jsx';
import MarketplaceSwitcher from '../../Components/Marketplace/MarketplaceSwitcher.jsx'

const AccountHistoryPanel = () => {
  // Fetch account history data using the hook (automatically fetches on mount)
  const { data: accountHistoryPageData, loading: accountHistoryLoading, refetch: refetchAccountHistory } = useAccountHistoryData();
  
  // Use page-wise data if available, fall back to legacy HistorySlice
  const legacyHistoryInfo = useSelector(state => state.History.HistoryInfo || []);
  const historyInfo = accountHistoryPageData?.accountHistory || legacyHistoryInfo;

  return (
    <div className="min-h-screen" style={{ background: '#0E1116', padding: '10px', fontFamily: 'Inter, Helvetica, sans-serif' }}>
      <div style={{ maxWidth: '1400px', margin: '0 auto' }}>
        {/* Header Section */}
        <motion.div 
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
          style={{ marginBottom: '10px' }}
        >
          <div style={{ background: '#151922', padding: '10px 15px', borderRadius: '6px', border: '1px solid #2E3542', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <History className="w-4 h-4" style={{ color: '#F2686C' }} />
            <h1 className="text-base font-bold" style={{ color: '#F8FAFC' }}>
              Account History
            </h1>
            <MarketplaceSwitcher className="ml-auto" />
          </div>
        </motion.div>

        {/* Chart Section */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.1 }}
          style={{ marginBottom: '10px' }}
        >
          <div style={{ background: '#151922', borderRadius: '6px', border: '1px solid #2E3542', overflow: 'hidden' }}>
            <div style={{ padding: '8px 12px', borderBottom: '1px solid #2E3542' }}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <BarChart3 className="w-4 h-4" style={{ color: '#F2686C' }} />
                  <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: '#F8FAFC' }}>Issues Trend Analysis</h3>
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="w-2.5 h-2.5 rounded-full" style={{ background: '#E5484D' }}></div>
                  <span className="text-xs" style={{ color: '#9AA4B2' }}>Issues Count</span>
                </div>
              </div>
            </div>
            <div style={{ padding: '8px 12px' }}>
              {accountHistoryLoading ? <SkeletonChart height={256} /> : <Chart />}
            </div>
          </div>
        </motion.div>

        {/* Table Section */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.2 }}
          style={{ marginBottom: '10px' }}
        >
          <div style={{ background: '#151922', borderRadius: '6px', border: '1px solid #2E3542', overflow: 'hidden' }}>
            <div style={{ padding: '8px 12px', borderBottom: '1px solid #2E3542' }}>
              <div className="flex items-center gap-2">
                <History className="w-4 h-4" style={{ color: '#F2686C' }} />
                <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: '#F8FAFC' }}>Account Snapshot History</h3>
              </div>
            </div>
            <div style={{ padding: '8px 12px' }}>
              {accountHistoryLoading ? <SkeletonTableBody rows={6} /> : <Table />}
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
};

export default AccountHistoryPanel;
