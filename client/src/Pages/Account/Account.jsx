import React from 'react';
import { motion } from 'framer-motion';
import { useSelector } from 'react-redux';
import Table from '../../Components/Account/Table.jsx';
import Chart from '../../Components/Account/Chart.jsx';
import { useAccountHistoryData } from '../../hooks/usePageData.js';
import { SkeletonChart, SkeletonTableBody } from '../../Components/Skeleton/PageSkeletons.jsx';
import MarketplaceSwitcher from '../../Components/Marketplace/MarketplaceSwitcher.jsx'
import { COLORS, SectionBox, CardHeading } from '../../Components/Shared/index.js';

const AccountHistoryPanel = () => {
  // Fetch account history data using the hook (automatically fetches on mount)
  const { loading: accountHistoryLoading } = useAccountHistoryData();
  // The range picked in the top bar: the chart and the table below both follow it.
  const startDate = useSelector(state => state.Dashboard?.DashBoardInfo?.startDate);
  const endDate = useSelector(state => state.Dashboard?.DashBoardInfo?.endDate);
  const rangeText = startDate && endDate
    ? `${new Date(`${startDate.slice(0, 10)}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} to ${new Date(`${endDate.slice(0, 10)}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
    : null;

  return (
    <div className="min-h-screen" style={{ background: COLORS.bgBase, padding: '10px', fontFamily: 'Inter, Helvetica, sans-serif' }}>
      <div style={{ maxWidth: '1400px', margin: '0 auto' }}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4 px-1">
          <p className="m-0" style={{ color: COLORS.textMuted, fontSize: '0.7719rem' }}>
            How many issues your account had, snapshot by snapshot{rangeText ? ` · ${rangeText}` : ''}.
          </p>
          <MarketplaceSwitcher />
        </div>

        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="mb-4">
          <SectionBox>
            <CardHeading
              className="mb-4"
              title="Issues Trend Analysis"
              subtitle="Open issues on each snapshot in the selected date range."
              right={(
                <div className="flex items-center gap-2 pt-1.5">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: COLORS.accent }} />
                  <span style={{ color: COLORS.textMuted, fontSize: '0.7719rem' }}>Issues Count</span>
                </div>
              )}
            />
            <div className="border-t border-dashed pt-3" style={{ borderColor: '#3A4352' }}>
              {accountHistoryLoading ? <SkeletonChart height={256} /> : <Chart />}
            </div>
          </SectionBox>
        </motion.div>

        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, delay: 0.08 }} className="mb-4">
          <SectionBox>
            <CardHeading className="mb-4" title="Account Snapshot History" subtitle="Health score and issue count each time your account was checked." />
            <div className="border-t border-dashed pt-3" style={{ borderColor: '#3A4352' }}>
              {accountHistoryLoading ? <SkeletonTableBody rows={6} /> : <Table />}
            </div>
          </SectionBox>
        </motion.div>
      </div>
    </div>
  );
};

export default AccountHistoryPanel;
