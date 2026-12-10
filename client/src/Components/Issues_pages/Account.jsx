import React, { useState, useRef, useEffect } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { Shield, AlertTriangle, XCircle, Download, ChevronDown, Search, ExternalLink, Activity } from 'lucide-react';
import { useSelector, useDispatch } from 'react-redux';
import { fetchAccountIssues } from '../../redux/slices/PageDataSlice';
import { COLORS, STATUS, getStatusConfig, HealthGauge, VerdictBanner, StatusPill, TabPills } from '../Shared/index.js';
import ReportHistoryStrip from './ReportHistoryStrip.jsx';
import { openTasksOf, accountRiskLabel } from '../../utils/taskUrgency.js';
import useTaskList from '../../hooks/useTaskList.js';

// The open account tasks (GET /tasks/list).
const ACCOUNT_TASKS_QUERY = { category: 'account', status: 'pending' };

// Names for account tasks that have no check of their own on this page.
const EXTRA_TASK_LABELS = {
    negative_feedback_order: 'Negative Seller Feedback (order)',
    invoice_defect_rate: 'Invoice Defect Rate',
};

// Task text is stored as "Account | Label: message"; the card already shows the label.
const taskMessage = (error) => String(error || '').replace(/^[^|:]*\|\s*[^:]*:\s*/, '');

// Generic, real Amazon Seller Central destination for account health metrics
// (not a per-issue deep link - we don't have one - but a genuine working page).
const SELLER_CENTRAL_HEALTH_URL = 'https://sellercentral.amazon.com/performance/dashboard';

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

// Statuses read from Amazon's daily V2 report. When no report carries one, the
// server sends no entry for it: that is "no data", not "healthy".
const V2_METRIC_KEYS = new Set([
    'accountStatus', 'PolicyViolations', 'validTrackingRateStatus',
    'orderWithDefectsStatus', 'lateShipmentRateStatus', 'CancellationRate',
    'onTimeDeliveryRateStatus',
]);

// A status Amazon keeps flipping between good and bad (server level 'warning'):
// still listed under "Needs attention", but amber and labelled Unstable.
const isUnstable = (data) => data?.status === 'Error' && data?.level === 'warning';
const hasNoData = (metric) => V2_METRIC_KEYS.has(metric.key) && !metric.data?.status;

export default function AccountHealthDashboard() {
    const dispatch = useDispatch();

    // Legacy dashboard data (backward compatibility)
    const legacyInfo = useSelector(state => state.Dashboard.DashBoardInfo);

    // New paginated issues data from dedicated endpoint
    const accountIssuesState = useSelector(state => state.pageData?.issuesPaginated?.account || {
        data: null,
        loading: false,
        error: null,
        lastFetched: null
    });

    // Prefer dedicated account-issues endpoint; fall back to legacy dashboard data
    const info = accountIssuesState.data || legacyInfo;

    const [showExportDropdown, setShowExportDropdown] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [activeTab, setActiveTab] = useState('needs'); // needs | all | healthy
    const [healthyOpen, setHealthyOpen] = useState(false);
    const exportRef = useRef(null);

    const AccountErrors = info?.AccountErrors;

    // Open account tasks: the same list (and rule) as the sidebar Account Issues badge, without
    // downloading every task of the marketplace.
    const { tasks: accountTaskList } = useTaskList(ACCOUNT_TASKS_QUERY);
    const openAccountTasks = openTasksOf(accountTaskList, new Set());

    // On first mount, if we don't have account issues in Redux, fetch from dedicated endpoint.
    // This fixes the "first load works, reload empty" issue without breaking legacy behavior.
    useEffect(() => {
        if (!accountIssuesState.data && !accountIssuesState.loading) {
            dispatch(fetchAccountIssues());
        }
    }, [accountIssuesState.data, accountIssuesState.loading, dispatch]);

    // Check if we have any data
    const hasData = info && AccountErrors && Object.keys(AccountErrors).length > 0;
    const hasHealthData = info?.accountHealthPercentage?.Percentage !== undefined;

    // Close dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (event) => {
            if (exportRef.current && !exportRef.current.contains(event.target)) {
                setShowExportDropdown(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, []);

    // Account health metrics
    const checkMetrics = [
        {
            key: 'accountStatus',
            name: 'Account Status',
            data: AccountErrors?.accountStatus,
            icon: Shield,
            priority: 'high'
        },
        {
            key: 'negativeFeedbacks',
            name: 'Negative Seller Feedback',
            data: AccountErrors?.negativeFeedbacks,
            icon: AlertTriangle,
            priority: 'medium'
        },
        {
            key: 'NCX',
            name: 'NCX - Negative Customer Experience',
            data: AccountErrors?.NCX,
            icon: XCircle,
            priority: 'high'
        },
        {
            key: 'PolicyViolations',
            name: 'Policy Violations',
            data: AccountErrors?.PolicyViolations,
            icon: AlertTriangle,
            priority: 'high'
        },
        {
            key: 'validTrackingRateStatus',
            name: 'Valid Tracking Rate',
            data: AccountErrors?.validTrackingRateStatus,
            icon: Activity,
            priority: 'medium'
        },
        {
            key: 'orderWithDefectsStatus',
            name: 'Order Defect Rate',
            data: AccountErrors?.orderWithDefectsStatus,
            icon: XCircle,
            priority: 'medium'
        },
        {
            key: 'lateShipmentRateStatus',
            name: 'Late Shipment Rate',
            data: AccountErrors?.lateShipmentRateStatus,
            icon: Activity,
            priority: 'medium'
        },
        {
            key: 'a_z_claims',
            name: 'A-Z Guarantee Claim',
            data: AccountErrors?.a_z_claims,
            icon: Shield,
            priority: 'high'
        },
        {
            key: 'CancellationRate',
            name: 'Cancellation Rate (CR)',
            data: AccountErrors?.CancellationRate,
            icon: XCircle,
            priority: 'medium'
        },
        {
            key: 'onTimeDeliveryRateStatus',
            name: 'On-Time Delivery Rate',
            data: AccountErrors?.onTimeDeliveryRateStatus,
            icon: Activity,
            priority: 'medium'
        },
        {
            key: 'responseUnder24HoursCount',
            name: 'Customer Response Time (More than 24 Hours)',
            data: AccountErrors?.responseUnder24HoursCount,
            icon: Activity,
            priority: 'low'
        }
    ];

    // Open account tasks that no check above stands for (a negative feedback on one
    // order, invoice defect rate, a falling health rating). The Account Issues badge
    // counts every open account task, so they are listed here too: the badge read 2
    // while this page said 1 (Kulture Games, a 2-star feedback on one order).
    const checkKeys = new Set(checkMetrics.map((m) => m.key));
    const extraTaskMetrics = openAccountTasks
        .filter((t) => !checkKeys.has(String(t.errorType || '').replace(/_unstable$/, '')))
        .map((t) => ({
            key: `task:${t.taskId}`,
            name: EXTRA_TASK_LABELS[t.errorType] || accountRiskLabel(t.errorType),
            data: { status: 'Error', Message: taskMessage(t.error), HowTOSolve: t.solution || '' },
            icon: AlertTriangle,
            priority: t.priorityLevel === 'P1' ? 'high' : t.priorityLevel === 'P2' ? 'medium' : 'low'
        }));
    // Same rule as the server (CreateTasksService): when per-order feedback tasks are
    // open, the account-level feedback check yields to them, so it is not counted twice.
    const hasOrderFeedback = extraTaskMetrics.some((m) => m.name === EXTRA_TASK_LABELS.negative_feedback_order);
    const accountMetrics = [
        ...checkMetrics.map((m) => (hasOrderFeedback && m.key === 'negativeFeedbacks' && m.data?.status === 'Error'
            ? { ...m, data: { status: 'Success', Message: 'Listed per order below.', HowTOSolve: '' } }
            : m)),
        ...extraTaskMetrics
    ];

    // Calculate health overview
    const totalIssues = accountMetrics.filter(metric => metric.data?.status === "Error").length;
    const totalMetrics = accountMetrics.length;
    const totalHealthy = totalMetrics - totalIssues;
    const healthPercentage = info?.accountHealthPercentage?.Percentage || 0;
    // Same real status field + tier mapping Dashboard.jsx uses - no invented thresholds.
    const healthStatusRaw = info?.accountHealthPercentage?.status || 'POOR';
    const healthPillStatus = (healthStatusRaw === 'GOOD' || healthStatusRaw === 'Healthy')
        ? STATUS.GOOD
        : (healthStatusRaw === 'FAIR' || healthStatusRaw === 'At Risk')
            ? STATUS.WATCH
            : STATUS.FIX;

    const matchesSearch = (metric) => {
        const q = searchQuery.toLowerCase();
        if (!q) return true;
        return metric.name.toLowerCase().includes(q) || (metric.data?.Message || '').toLowerCase().includes(q);
    };

    // Worst-priority-first, same spirit as the mock's "sorted worst first" - using the
    // real (previously unused) priority field already on each metric.
    // Sustained problems before ones that keep slipping, then by priority.
    const issueMetrics = accountMetrics
        .filter(m => m.data?.status === "Error" && matchesSearch(m))
        .sort((a, b) =>
            (isUnstable(a.data) - isUnstable(b.data)) ||
            ((PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3)));
    const healthyMetrics = accountMetrics.filter(m => m.data?.status !== "Error" && matchesSearch(m));

    const showIssueCards = activeTab !== 'healthy';
    // "Needs attention" folds the healthy metrics away, "All metrics" lists every one of them as a card of its own,
    // "Healthy" shows only the healthy ones.
    const showHealthyList = activeTab === 'healthy' || (activeTab === 'needs' && healthyOpen);

    const tabs = [
        { id: 'needs', label: 'Needs attention', count: totalIssues },
        { id: 'all', label: 'All metrics', count: totalMetrics },
        { id: 'healthy', label: 'Healthy', count: totalHealthy }
    ];

    // Prepare data for CSV/Excel export
    const prepareAccountData = () => {
        return accountMetrics.map(metric => ({
            Category: metric.name,
            Issue: metric.data?.Message || 'N/A',
            Status: isUnstable(metric.data) ? 'Unstable' : (metric.data?.status || (hasNoData(metric) ? 'No data' : 'Unknown')),
            Solution: metric.data?.HowTOSolve?.length > 0 ? metric.data.HowTOSolve : 'N/A'
        }));
    };

    const handleDownloadCSV = () => {
        const rows = prepareAccountData();
        if (!rows.length) return;
        const headers = Object.keys(rows[0]);
        const escape = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const csv = [headers.join(','), ...rows.map(r => headers.map(h => escape(r[h])).join(','))].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Account_Health_Report_${new Date().toISOString().split('T')[0]}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        setShowExportDropdown(false);
    };

    // If no data is available, show the no data found message
    if (!hasData || !hasHealthData) {
        return (
            <div className="min-h-screen flex items-center justify-center" style={{ background: COLORS.bgBase }}>
                <div className="text-center max-w-md mx-auto">
                    <div className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 border" style={{ background: COLORS.surfaceElevated, borderColor: COLORS.border }}>
                        <Shield className="w-8 h-8" style={{ color: COLORS.textMuted }} />
                    </div>
                    <h3 className="text-lg font-semibold mb-1" style={{ color: COLORS.textPrimary }}>No Data Found</h3>
                    <p className="mb-4 text-sm" style={{ color: COLORS.textSecondary }}>
                        Account health data is not available at the moment. Please check back later or contact support if this issue persists.
                    </p>
                    <div className="flex flex-col sm:flex-row gap-2 justify-center">
                        <button
                            onClick={() => window.location.reload()}
                            className="px-4 py-1.5 rounded text-xs transition-all font-medium"
                            style={{ background: COLORS.accent, color: '#fff' }}
                        >
                            Refresh Page
                        </button>
                        <button
                            onClick={() => window.history.back()}
                            className="px-4 py-1.5 rounded text-xs transition-all font-medium border"
                            style={{ background: COLORS.surfaceElevated, borderColor: COLORS.border, color: COLORS.textSecondary }}
                        >
                            Go Back
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-4">
            {/* Verdict + health gauge */}
            <div className="flex flex-col lg:flex-row lg:items-center gap-5">
                <div className="flex-1 min-w-0">
                    <VerdictBanner status={healthPillStatus}>
                        Your account is{' '}
                        <span style={{ color: getStatusConfig(healthPillStatus).color, fontWeight: 600 }}>
                            {getStatusConfig(healthPillStatus).label.toLowerCase()} ({healthPercentage}%)
                        </span>
                        .{' '}
                        {totalIssues > 0 ? (
                            <span style={{ color: getStatusConfig(STATUS.FIX).color, fontWeight: 600 }}>
                                {totalIssues} metric{totalIssues === 1 ? '' : 's'} need{totalIssues === 1 ? 's' : ''} attention
                            </span>
                        ) : (
                            'All tracked metrics are healthy.'
                        )}
                    </VerdictBanner>
                </div>
                <div className="flex-none flex flex-col items-center gap-2 self-center">
                    <HealthGauge percentage={healthPercentage} status={healthPillStatus} />
                    <div className="text-xs" style={{ color: COLORS.textMuted }}>Health score</div>
                </div>
            </div>

            {/* Tabs */}
            <TabPills
                ariaLabel="Account issue views"
                value={activeTab}
                onChange={setActiveTab}
                tabs={tabs.map(t => ({ key: t.id, label: t.label, count: t.count }))}
            />

            {/* Search + Export toolbar */}
            <div className="rounded-[0.6906rem] border border-dashed p-3 flex items-center gap-2" style={{ background: COLORS.surface, borderColor: COLORS.borderStrong }}>
                <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2" size={15} style={{ color: COLORS.textMuted }} />
                    <input
                        type="text"
                        placeholder="Search metrics..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full pl-9 pr-3 py-2 rounded-lg text-[0.8125rem] focus:outline-none transition-colors"
                        style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                        onFocus={(e) => { e.target.style.borderColor = COLORS.accent; }}
                        onBlur={(e) => { e.target.style.borderColor = COLORS.border; }}
                    />
                </div>
                <div className="relative flex-shrink-0" ref={exportRef}>
                    <button
                        onClick={() => setShowExportDropdown(prev => !prev)}
                        className="bb-btn-gray flex items-center gap-1.5 px-3.5 py-2 text-[0.8125rem]"
                    >
                        <Download size={15} />
                        Export
                        <ChevronDown size={14} className={`transition-transform ${showExportDropdown ? 'rotate-180' : ''}`} />
                    </button>

                    <AnimatePresence>
                        {showExportDropdown && (
                            <motion.div
                                initial={{ opacity: 0, y: -10, scale: 0.95 }}
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                exit={{ opacity: 0, y: -10, scale: 0.95 }}
                                transition={{ duration: 0.2 }}
                                className="absolute top-full right-0 mt-1.5 z-50 min-w-[180px] rounded-xl shadow-lg py-1 overflow-hidden"
                                style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.border}` }}
                            >
                                <button
                                    onClick={handleDownloadCSV}
                                    className="w-full flex items-center gap-2 px-3 py-2 text-[0.8125rem] transition-colors"
                                    style={{ color: COLORS.textSecondary }}
                                >
                                    <Download size={14} />
                                    Download CSV
                                </button>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>

            {/* Issue cards */}
            {showIssueCards && (
                issueMetrics.length > 0 ? (
                    <div className="flex flex-col gap-3">
                        {issueMetrics.map((metric, index) => {
                            const Icon = metric.icon;
                            const unstable = isUnstable(metric.data);
                            const tone = unstable ? STATUS.WATCH : STATUS.FIX;
                            const fixColor = getStatusConfig(tone).color;
                            return (
                                <motion.div
                                    key={metric.key}
                                    data-metric-card
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ duration: 0.25, delay: index * 0.03 }}
                                    className="relative overflow-hidden rounded-[0.6906rem] border border-dashed border-[#3A4352] hover:border-[#6F7887] hover:bg-[#1B202A] transition-colors duration-200"
                                    style={{ background: COLORS.surface }}
                                >
                                    <div className="absolute left-0 top-0 bottom-0 w-[3px]" style={{ background: fixColor }} />
                                    <div className="pl-5 pr-5 py-4">
                                        <div className="flex items-start gap-3 flex-wrap">
                                            <Icon size={18} style={{ color: fixColor }} className="flex-shrink-0 mt-0.5" />
                                            <div className="flex-1 min-w-[220px]">
                                                <div className="flex items-center gap-2 flex-wrap mb-1">
                                                    <span data-metric-name className="text-[1.125rem] leading-6 font-bold" style={{ color: COLORS.textPrimary }}>{metric.name}</span>
                                                    <StatusPill status={tone} label={unstable ? 'Unstable' : 'Issue'} compact />
                                                </div>
                                                <div className="text-[0.875rem] leading-relaxed" style={{ color: COLORS.textSecondary }}>
                                                    {metric.data?.Message || 'No details available.'}
                                                </div>
                                                <ReportHistoryStrip days={metric.data?.days} badDays={metric.data?.badDays} tone={tone} />
                                            </div>
                                        </div>
                                        <div className="mt-3.5 pt-3.5 flex items-center gap-4 flex-wrap" style={{ borderTop: `1px dashed ${COLORS.borderStrong}` }}>
                                            <div className="flex-1 min-w-0 text-[0.875rem]" style={{ color: COLORS.textPrimary }}>
                                                <span style={{ color: COLORS.textMuted }}>Next step — </span>
                                                {metric.data?.HowTOSolve?.length > 0 ? metric.data.HowTOSolve : 'Contact support for assistance.'}
                                            </div>
                                            <a
                                                href={SELLER_CENTRAL_HEALTH_URL}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="flex-shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-[0.8125rem] font-semibold whitespace-nowrap transition-[filter,transform] duration-200 hover:brightness-110 hover:-translate-y-px"
                                                // Amber for an unstable metric, red for a real issue (Bid Bison's BETA amber)
                                                style={unstable ? { background: COLORS.watch, color: '#3F2E00' } : { background: COLORS.accent, color: '#fff' }}
                                            >
                                                Open Seller Central
                                                <ExternalLink size={12} />
                                            </a>
                                        </div>
                                    </div>
                                </motion.div>
                            );
                        })}
                    </div>
                ) : (activeTab === 'needs' || (searchQuery && healthyMetrics.length === 0)) ? (
                    <div className="rounded-[0.6906rem] border border-dashed py-10 text-center" style={{ borderColor: COLORS.borderStrong, background: COLORS.surface }}>
                        {searchQuery ? (
                            <>
                                <div className="text-[0.9375rem] font-semibold mb-1" style={{ color: COLORS.textPrimary }}>No metrics match your search.</div>
                                <div className="text-sm" style={{ color: COLORS.textSecondary }}>Try a different search term.</div>
                            </>
                        ) : (
                            <>
                                <div className="text-2xl mb-2" style={{ color: getStatusConfig(STATUS.GOOD).color }}>✓</div>
                                <div className="text-[0.9375rem] font-semibold" style={{ color: COLORS.textPrimary }}>No metrics need attention — nice.</div>
                            </>
                        )}
                    </div>
                ) : null
            )}

            {/* All metrics: the healthy ones follow the problems, each as a card in the same format */}
            {activeTab === 'all' && healthyMetrics.length > 0 && (
                <div className="flex flex-col gap-3">
                    {healthyMetrics.map((metric, index) => {
                        const Icon = metric.icon;
                        const noData = hasNoData(metric);
                        const tone = noData ? STATUS.SETUP : STATUS.GOOD;
                        const toneColor = noData ? COLORS.textMuted : getStatusConfig(STATUS.GOOD).color;
                        return (
                            <motion.div
                                key={metric.key}
                                data-metric-card
                                initial={{ opacity: 0, y: 10 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: 0.25, delay: (issueMetrics.length + index) * 0.03 }}
                                className="relative overflow-hidden rounded-[0.6906rem] border border-dashed border-[#3A4352] hover:border-[#6F7887] hover:bg-[#1B202A] transition-colors duration-200"
                                style={{ background: COLORS.surface }}
                            >
                                <div className="absolute left-0 top-0 bottom-0 w-[3px]" style={{ background: toneColor }} />
                                <div className="pl-5 pr-5 py-4 flex items-start gap-3 flex-wrap">
                                    <Icon size={18} style={{ color: toneColor }} className="flex-shrink-0 mt-0.5" />
                                    <div className="flex-1 min-w-[220px]">
                                        <div className="flex items-center gap-2 flex-wrap mb-1">
                                            <span data-metric-name className="text-[1.125rem] leading-6 font-bold" style={{ color: COLORS.textPrimary }}>{metric.name}</span>
                                            <StatusPill status={tone} label={noData ? 'No data yet' : 'Healthy'} compact />
                                        </div>
                                        <div className="text-[0.875rem] leading-relaxed" style={{ color: COLORS.textSecondary }}>
                                            {noData
                                                ? 'Amazon has not sent a report for this metric yet.'
                                                : (metric.data?.Message || 'No problems reported.')}
                                        </div>
                                    </div>
                                </div>
                            </motion.div>
                        );
                    })}
                </div>
            )}

            {/* Healthy metrics - collapsed summary or full list */}
            {activeTab === 'needs' && !showHealthyList && totalHealthy > 0 && (
                <button
                    onClick={() => setHealthyOpen(true)}
                    className="w-full flex items-center gap-2.5 text-left px-5 py-3.5 rounded-[0.6906rem] border border-dashed hover:!border-[#6F7887] transition-colors"
                    style={{ borderColor: COLORS.borderStrong, background: COLORS.bgBase, color: COLORS.textSecondary }}
                >
                    <span style={{ color: getStatusConfig(STATUS.GOOD).color }}>✓</span>
                    <span className="flex-1 text-[0.8125rem]">
                        {totalHealthy} metric{totalHealthy === 1 ? '' : 's'} {totalHealthy === 1 ? 'is' : 'are'} healthy — nothing to do there.
                    </span>
                    <span className="text-xs" style={{ color: COLORS.textMuted }}>Show ▾</span>
                </button>
            )}

            {showHealthyList && totalHealthy > 0 && (
                <div className="rounded-[0.6906rem] border border-dashed px-5 py-4" style={{ borderColor: COLORS.borderStrong, background: COLORS.bgBase }}>
                    <div className="flex items-center gap-2.5 mb-3">
                        <span style={{ color: getStatusConfig(STATUS.GOOD).color }}>✓</span>
                        <span className="text-[0.8125rem] font-semibold" style={{ color: COLORS.textPrimary }}>
                            {totalHealthy} healthy metric{totalHealthy === 1 ? '' : 's'}
                        </span>
                        {activeTab === 'needs' && (
                            <button onClick={() => setHealthyOpen(false)} className="ml-auto text-xs" style={{ color: COLORS.textMuted }}>
                                Hide ▴
                            </button>
                        )}
                    </div>
                    {healthyMetrics.length > 0 ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
                            {healthyMetrics.map(metric => (
                                <div
                                    key={metric.key}
                                    className="flex items-center gap-2.5 py-1.5 text-[0.8125rem]"
                                    style={{ borderBottom: `1px solid ${COLORS.surfaceElevated}`, color: COLORS.textSecondary }}
                                >
                                    <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: hasNoData(metric) ? COLORS.textMuted : getStatusConfig(STATUS.GOOD).color }} />
                                    {metric.name}
                                    {hasNoData(metric) && (
                                        <span className="text-[0.6875rem]" style={{ color: COLORS.textMuted }}>no data yet</span>
                                    )}
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="text-sm" style={{ color: COLORS.textMuted }}>No healthy metrics match your search.</div>
                    )}
                </div>
            )}
        </div>
    );
}
