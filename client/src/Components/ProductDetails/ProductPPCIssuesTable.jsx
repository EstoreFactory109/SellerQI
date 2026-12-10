import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { motion } from 'framer-motion';
import { AlertTriangle, TrendingUp, Info, CheckCircle, DollarSign, Search, Loader2, Pause, Ban, MoreVertical } from 'lucide-react';
import { formatCurrencyWithLocale } from '../../utils/currencyUtils.js';
import { useChangeRequest } from '../Actions/ChangeRequestModal.jsx';
import {
    fetchProductPPCKeywordTabCounts,
    fetchProductWastedSpendKeywords,
    fetchProductTopPerformingKeywords,
    fetchProductSearchTermsZeroSales
} from '../../redux/slices/PageDataSlice.js';

const SeverityBadge = ({ severity }) => {
    if (severity === 'critical') {
        return (
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[0.75rem] font-semibold bg-[rgba(229,72,77,0.14)] text-[#F2686C] border border-[rgba(229,72,77,0.35)]">
                Critical
            </span>
        );
    }
    if (severity === 'warning') {
        return (
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[0.75rem] font-semibold bg-[rgba(245,165,36,0.14)] text-[#F5A524] border border-[rgba(245,165,36,0.35)]">
                Warning
            </span>
        );
    }
    return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[0.75rem] font-semibold bg-[rgba(154,164,178,0.14)] text-[#D5DAE1] border border-[rgba(154,164,178,0.35)]">
            Info
        </span>
    );
};

const TableSkeleton = ({ rows = 5 }) => (
    <div className="animate-pulse">
        {Array.from({ length: rows }).map((_, idx) => (
            <div key={idx} className="flex gap-4 py-3 px-4 border-b border-[#2E3542]">
                <div className="h-3 bg-[#2E3542] rounded w-1/4"></div>
                <div className="h-3 bg-[#2E3542] rounded w-1/6"></div>
                <div className="h-3 bg-[#2E3542] rounded w-1/4"></div>
                <div className="h-3 bg-[#2E3542] rounded w-1/6"></div>
                <div className="h-3 bg-[#2E3542] rounded w-1/6"></div>
            </div>
        ))}
    </div>
);

export const ProductPPCIssuesTable = ({ data, currency = '$', asin }) => {
    const dispatch = useDispatch();
    const [activeTab, setActiveTab] = useState('wastedSpend');
    const [prevTab, setPrevTab] = useState('wastedSpend');

    // Get keyword tables from Redux
    const keywordTables = useSelector(state => state.pageData?.productDetails?.keywordTables?.[asin?.toUpperCase()]);
    const loading = useSelector(state => state.pageData?.productDetails?.loading);

    // Refs for infinite scroll
    const wastedSpendSentinelRef = useRef(null);
    const topPerformingSentinelRef = useRef(null);
    const searchTermsSentinelRef = useRef(null);
    const tabsContainerRef = useRef(null);

    // Wasted spend action states
    const [openActionIdx, setOpenActionIdx] = useState(null);
    const [pausingId, setPausingId] = useState(null);
    const [addingNegId, setAddingNegId] = useState(null);
    const [pauseAndNegId, setPauseAndNegId] = useState(null);
    const [feedbackPopup, setFeedbackPopup] = useState({ show: false, type: 'success', message: '' });
    // Every change on Amazon from this table is previewed and approved first.
    const { requestChange, changeModal } = useChangeRequest();
    const runChange = async (actionType, input, fallback) => {
        const outcome = await requestChange({ feature: 'ads', actionType, input });
        if (outcome?.status === 'closed' || outcome?.status === 'cancelled') return false;
        if (outcome?.status !== 'succeeded') throw new Error(outcome?.message || fallback);
        return true;
    };

    // Close action menu on outside click
    useEffect(() => {
        if (openActionIdx === null) return;
        const handler = (e) => {
            if (!e.target.closest('[data-wasted-action-cell]')) {
                setOpenActionIdx(null);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [openActionIdx]);

    // Auto-dismiss feedback popup
    useEffect(() => {
        if (!feedbackPopup.show) return;
        const t = setTimeout(() => setFeedbackPopup(p => ({ ...p, show: false })), 4000);
        return () => clearTimeout(t);
    }, [feedbackPopup.show]);

    const refreshWastedSpend = () => {
        if (!asin) return;
        const normalizedAsin = asin.trim().toUpperCase();
        dispatch(fetchProductWastedSpendKeywords({ asin: normalizedAsin, page: 1, limit: 10 }));
        dispatch(fetchProductPPCKeywordTabCounts(normalizedAsin));
    };

    const handlePauseKeyword = async (kw) => {
        const id = kw.keywordId;
        if (id == null || id === '') return;
        setPausingId(id);
        try {
            if (!(await runChange('ads.pause_keywords', { keywordIds: [String(id)], adType: 'SP' }, 'Failed to pause keyword'))) return;
            refreshWastedSpend();
            setFeedbackPopup({ show: true, type: 'success', message: 'Keyword paused successfully.' });
        } catch (err) {
            setFeedbackPopup({ show: true, type: 'error', message: err.response?.data?.message || err.message || 'Failed to pause keyword' });
        } finally {
            setPausingId(null);
            setOpenActionIdx(null);
        }
    };

    const handleAddToNegative = async (kw) => {
        if (!kw.campaignId || !kw.adGroupId || !kw.keyword) return;
        setAddingNegId(kw.keywordId);
        const matchType = (kw.matchType || '').toUpperCase() === 'EXACT' ? 'negativeExact' : 'negativePhrase';
        try {
            if (!(await runChange('ads.add_negative_keywords', {
                keywords: [{ campaignId: String(kw.campaignId), adGroupId: String(kw.adGroupId), keywordText: kw.keyword, matchType, campaignName: kw.campaignName, adGroupName: kw.adGroupName }],
                level: 'adGroup'
            }, 'Failed to add to negative.'))) return;
            refreshWastedSpend();
            setFeedbackPopup({ show: true, type: 'success', message: 'Keyword added to negative keywords.' });
        } catch (err) {
            setFeedbackPopup({ show: true, type: 'error', message: err.response?.data?.message || err.message || 'Failed to add to negative.' });
        } finally {
            setAddingNegId(null);
            setOpenActionIdx(null);
        }
    };

    const handlePauseAndAddToNegative = async (kw) => {
        if (kw.keywordId == null || kw.keywordId === '' || !kw.campaignId || !kw.adGroupId || !kw.keyword) return;
        setPauseAndNegId(kw.keywordId);
        const matchType = (kw.matchType || '').toUpperCase() === 'EXACT' ? 'negativeExact' : 'negativePhrase';
        try {
            if (!(await runChange('ads.pause_and_negate', {
                items: [{ keywordId: String(kw.keywordId), campaignId: String(kw.campaignId), adGroupId: String(kw.adGroupId), keywordText: kw.keyword, matchType, campaignName: kw.campaignName }],
                adType: 'SP'
            }, 'Failed to pause and add to negative.'))) return;
            refreshWastedSpend();
            setFeedbackPopup({ show: true, type: 'success', message: 'Keyword paused and added to negative.' });
        } catch (err) {
            setFeedbackPopup({ show: true, type: 'error', message: err.response?.data?.message || err.message || 'Failed to pause and add to negative.' });
        } finally {
            setPauseAndNegId(null);
            setOpenActionIdx(null);
        }
    };

    // Tab metadata for animation & labels
    const tabsMeta = useMemo(
        () => ([
            {
                id: 'wastedSpend',
                label: 'Wasted Spend Keywords',
                count: tabCountsRef()?.wastedSpendCount ?? 0
            },
            {
                id: 'topPerforming',
                label: 'Top Performing Keywords',
                count: tabCountsRef()?.topPerformingCount ?? 0
            },
            {
                id: 'searchTerms',
                label: 'Search Terms with Zero Sales',
                count: tabCountsRef()?.searchTermsCount ?? 0
            }
        ]),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        []
    );

    // Helper to read tab counts without causing re-creation of tabsMeta
    function tabCountsRef() {
        return {
            wastedSpendCount: keywordTables?.tabCounts?.wastedSpend?.total || keywordTables?.wastedSpend?.pagination?.totalItems || 0,
            topPerformingCount: keywordTables?.tabCounts?.topPerforming?.total || keywordTables?.topPerforming?.pagination?.totalItems || 0,
            searchTermsCount: keywordTables?.tabCounts?.searchTermsZeroSales?.total || keywordTables?.searchTermsZeroSales?.pagination?.totalItems || 0
        };
    }

    // Animation variants (same behavior as Campaign Audit)
    const pageVariants = {
        enter: (direction) => ({
            x: direction > 0 ? '100%' : '-100%',
            opacity: 0,
            position: 'absolute',
            width: '100%'
        }),
        center: {
            x: 0,
            opacity: 1,
            position: 'relative',
            width: '100%',
            transition: { duration: 0.4, ease: 'easeInOut' }
        },
        exit: (direction) => ({
            x: direction > 0 ? '-100%' : '100%',
            opacity: 0,
            position: 'absolute',
            width: '100%',
            transition: { duration: 0.4, ease: 'easeInOut' }
        })
    };

    const activeIndex = useMemo(
        () => tabsMeta.findIndex(t => t.id === activeTab),
        [tabsMeta, activeTab]
    );
    const prevIndex = useMemo(
        () => tabsMeta.findIndex(t => t.id === prevTab),
        [tabsMeta, prevTab]
    );
    const direction = activeIndex > prevIndex ? 1 : -1;

    // Underline position (only slide horizontally, no width morph jump)
    const [underline, setUnderline] = useState({ x: 0, width: 0 });

    useEffect(() => {
        if (!tabsContainerRef.current) return;
        const tabEls = tabsContainerRef.current.querySelectorAll('[data-ppc-tab]');
        const idx = activeIndex >= 0 ? activeIndex : 0;
        const el = tabEls[idx];
        if (!el) return;
        const containerRect = tabsContainerRef.current.getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        setUnderline({
            x: rect.left - containerRect.left,
            width: rect.width
        });
    }, [activeIndex, tabsMeta.length]);

    const handleTabClick = (id) => {
        if (id === activeTab) return;
        setPrevTab(activeTab);
        setActiveTab(id);
    };

    // Fetch tab counts and initial data on mount
    useEffect(() => {
        if (asin && data?.hasAds) {
            const normalizedAsin = asin.trim().toUpperCase();
            dispatch(fetchProductPPCKeywordTabCounts(normalizedAsin));
            dispatch(fetchProductWastedSpendKeywords({ asin: normalizedAsin, page: 1, limit: 10 }));
        }
    }, [asin, data?.hasAds, dispatch]);

    // Fetch initial data when switching tabs
    useEffect(() => {
        if (!asin || !data?.hasAds) return;
        const normalizedAsin = asin.trim().toUpperCase();

        if (activeTab === 'wastedSpend' && !keywordTables?.wastedSpend?.data?.length) {
            dispatch(fetchProductWastedSpendKeywords({ asin: normalizedAsin, page: 1, limit: 10 }));
        } else if (activeTab === 'topPerforming' && !keywordTables?.topPerforming?.data?.length) {
            dispatch(fetchProductTopPerformingKeywords({ asin: normalizedAsin, page: 1, limit: 10 }));
        } else if (activeTab === 'searchTerms' && !keywordTables?.searchTermsZeroSales?.data?.length) {
            dispatch(fetchProductSearchTermsZeroSales({ asin: normalizedAsin, page: 1, limit: 10 }));
        }
    }, [activeTab, asin, data?.hasAds, keywordTables, dispatch]);

    // Infinite scroll for Wasted Spend
    useEffect(() => {
        if (activeTab !== 'wastedSpend') return;
        const sentinel = wastedSpendSentinelRef.current;
        if (!sentinel) return;
        const observer = new IntersectionObserver((entries) => {
            if (entries[0].isIntersecting && !loading?.wastedSpendKeywords) {
                const pagination = keywordTables?.wastedSpend?.pagination;
                if (pagination?.hasMore) {
                    dispatch(fetchProductWastedSpendKeywords({ asin: asin.trim().toUpperCase(), page: pagination.page + 1, limit: 10, append: true }));
                }
            }
        }, { threshold: 0.1 });
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [activeTab, keywordTables?.wastedSpend?.pagination, loading?.wastedSpendKeywords, asin, dispatch]);

    // Infinite scroll for Top Performing
    useEffect(() => {
        if (activeTab !== 'topPerforming') return;
        const sentinel = topPerformingSentinelRef.current;
        if (!sentinel) return;
        const observer = new IntersectionObserver((entries) => {
            if (entries[0].isIntersecting && !loading?.topPerformingKeywords) {
                const pagination = keywordTables?.topPerforming?.pagination;
                if (pagination?.hasMore) {
                    dispatch(fetchProductTopPerformingKeywords({ asin: asin.trim().toUpperCase(), page: pagination.page + 1, limit: 10, append: true }));
                }
            }
        }, { threshold: 0.1 });
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [activeTab, keywordTables?.topPerforming?.pagination, loading?.topPerformingKeywords, asin, dispatch]);

    // Infinite scroll for Search Terms
    useEffect(() => {
        if (activeTab !== 'searchTerms') return;
        const sentinel = searchTermsSentinelRef.current;
        if (!sentinel) return;
        const observer = new IntersectionObserver((entries) => {
            if (entries[0].isIntersecting && !loading?.searchTermsZeroSales) {
                const pagination = keywordTables?.searchTermsZeroSales?.pagination;
                if (pagination?.hasMore) {
                    dispatch(fetchProductSearchTermsZeroSales({ asin: asin.trim().toUpperCase(), page: pagination.page + 1, limit: 10, append: true }));
                }
            }
        }, { threshold: 0.1 });
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [activeTab, keywordTables?.searchTermsZeroSales?.pagination, loading?.searchTermsZeroSales, asin, dispatch]);

    if (!data) return null;

    const { ppcMetrics, issues } = data;

    const formatPercent = (value) => {
        if (value === null || value === undefined) return '—';
        return `${value.toFixed(1)}%`;
    };

    const formatNumber = (value) => {
        if (value === null || value === undefined) return '—';
        return value.toLocaleString();
    };

    const formatCurrency = (value) => {
        if (value === null || value === undefined) return '—';
        return formatCurrencyWithLocale(value, currency);
    };

    const tabCounts = keywordTables?.tabCounts || {};
    const wastedSpend = keywordTables?.wastedSpend || { data: [], pagination: null, totalWastedSpend: 0 };
    const topPerforming = keywordTables?.topPerforming || { data: [], pagination: null };
    const searchTermsZeroSales = keywordTables?.searchTermsZeroSales || { data: [], pagination: null, totalWastedSpend: 0 };

    const renderWastedSpendTable = () => (
        <div className="w-full overflow-hidden">
            {loading?.wastedSpendKeywords && wastedSpend.data.length === 0 ? (
                <TableSkeleton />
            ) : wastedSpend.data.length === 0 ? (
                <table className="bb-table w-full table-fixed">
                    <tbody>
                        <tr>
                            <td className="text-center py-6 text-[#9AA4B2] text-[0.8125rem]">
                                <div className="flex flex-col items-center space-y-2">
                                    <div>No wasted keywords found</div>
                                    <div className="text-[0.8125rem]">No keywords with cost &gt; $0 and sales = $0</div>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            ) : (
                <>
                    <div className="px-3 py-2 bg-[rgba(229,72,77,0.08)] border border-[rgba(229,72,77,0.35)] text-[0.8125rem] text-[#F2686C] rounded-lg mb-2">
                        Total wasted: {formatCurrency(wastedSpend.totalWastedSpend)} across {wastedSpend.pagination?.totalItems || wastedSpend.data.length} keywords with no sales
                    </div>
                    <div className="w-full overflow-hidden">
                        <table className="bb-table w-full table-fixed">
                            <thead>
                                <tr>
                                    <th className="w-[18%] text-left">Keyword</th>
                                    <th className="w-[22%] text-left">Campaign</th>
                                    <th className="w-[22%] text-left">Ad Group</th>
                                    <th className="w-[14%] text-center">Sales</th>
                                    <th className="w-[14%] text-center">Spend</th>
                                    <th className="w-[10%] text-center">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {wastedSpend.data.map((kw, idx) => (
                                    <tr key={`${kw.keywordId || kw.keyword}-${idx}`}>
                                        <td className="w-[18%] text-[#F8FAFC] break-words">{kw.keyword}</td>
                                        <td className="w-[22%] text-[#D5DAE1] break-words">{kw.campaignName}</td>
                                        <td className="w-[22%] text-[#D5DAE1] break-words">{kw.adGroupName || 'N/A'}</td>
                                        <td className="w-[14%] text-center whitespace-nowrap text-[#D5DAE1]">{formatCurrency(kw.sales)}</td>
                                        <td className="w-[14%] text-center font-medium text-[#F2686C] whitespace-nowrap">{formatCurrency(kw.spend)}</td>
                                        <td className="w-[10%] py-2 px-2 relative" data-wasted-action-cell>
                                            <div className="flex items-center justify-center">
                                                {(kw.keywordId != null && kw.keywordId !== '') || (kw.campaignId && kw.adGroupId && kw.keyword) ? (
                                                    <>
                                                        <button
                                                            type="button"
                                                            onClick={() => setOpenActionIdx(openActionIdx === idx ? null : idx)}
                                                            className="p-1.5 rounded text-[#9AA4B2] hover:text-[#D5DAE1] hover:bg-white/5 border border-transparent hover:border-[#2E3542]"
                                                            title="Actions"
                                                        >
                                                            <MoreVertical className="w-4 h-4" />
                                                        </button>
                                                        {openActionIdx === idx && (
                                                            <div className={`absolute right-0 z-20 min-w-[162px] py-1 rounded-md border border-[#2E3542] bg-[#151922] shadow-lg ${idx <= 1 ? 'top-full mt-0.5' : 'bottom-full mb-0.5'}`}>
                                                                {kw.keywordId != null && kw.keywordId !== '' && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handlePauseKeyword(kw)}
                                                                        disabled={pausingId === kw.keywordId}
                                                                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-[#D5DAE1] hover:bg-white/5 disabled:opacity-50 disabled:cursor-not-allowed"
                                                                    >
                                                                        {pausingId === kw.keywordId
                                                                            ? <Loader2 className="w-3.5 h-3.5 text-[#F5A524] shrink-0 animate-spin" />
                                                                            : <Pause className="w-3.5 h-3.5 text-[#F5A524] shrink-0" />}
                                                                        {pausingId === kw.keywordId ? 'Pausing…' : 'Pause keyword'}
                                                                    </button>
                                                                )}
                                                                {kw.campaignId && kw.adGroupId && kw.keyword && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleAddToNegative(kw)}
                                                                        disabled={addingNegId === kw.keywordId}
                                                                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-[#D5DAE1] hover:bg-white/5 disabled:opacity-50 disabled:cursor-not-allowed"
                                                                    >
                                                                        {addingNegId === kw.keywordId
                                                                            ? <Loader2 className="w-3.5 h-3.5 text-slate-400 shrink-0 animate-spin" />
                                                                            : <Ban className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                                                                        {addingNegId === kw.keywordId ? 'Adding…' : 'Add to negative'}
                                                                    </button>
                                                                )}
                                                                {kw.keywordId != null && kw.keywordId !== '' && kw.campaignId && kw.adGroupId && kw.keyword && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handlePauseAndAddToNegative(kw)}
                                                                        disabled={pauseAndNegId === kw.keywordId}
                                                                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-[#D5DAE1] hover:bg-white/5 disabled:opacity-50 disabled:cursor-not-allowed border-t border-[#2E3542]"
                                                                    >
                                                                        {pauseAndNegId === kw.keywordId
                                                                            ? <Loader2 className="w-3.5 h-3.5 text-[#F5A524] shrink-0 animate-spin" />
                                                                            : <><Pause className="w-3.5 h-3.5 text-[#F5A524] shrink-0" /><Ban className="w-3.5 h-3.5 text-slate-400 shrink-0" /></>}
                                                                        {pauseAndNegId === kw.keywordId ? 'Processing…' : 'Pause & add to negative'}
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}
                                                    </>
                                                ) : (
                                                    <span className="text-[#6F7887] text-[0.8125rem]">—</span>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div ref={wastedSpendSentinelRef} className="h-10" />
                    {loading?.wastedSpendKeywords && wastedSpend.data.length > 0 && (
                        <div className="flex justify-center py-3"><Loader2 className="w-5 h-5 text-[#9AA4B2] animate-spin" /></div>
                    )}
                    {wastedSpend.pagination?.hasMore && !loading?.wastedSpendKeywords && (
                        <div className="text-center py-2 text-[0.8125rem] text-[#6F7887]">Scroll down to load more...</div>
                    )}
                </>
            )}
        </div>
    );

    const renderTopPerformingTable = () => (
        <div className="w-full overflow-hidden">
            {loading?.topPerformingKeywords && topPerforming.data.length === 0 ? (
                <TableSkeleton />
            ) : topPerforming.data.length === 0 ? (
                <table className="bb-table w-full table-fixed">
                    <tbody>
                        <tr>
                            <td className="text-center py-6 text-[#9AA4B2] text-[0.8125rem]">
                                <div className="flex flex-col items-center space-y-2">
                                    <div>No top performing keywords found</div>
                                    <div className="text-[0.8125rem]">No keywords with ACOS &lt; 30%, sales &gt; $5, and impressions &gt; 50</div>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            ) : (
                <>
                    <div className="mb-2 mt-1 text-[0.8125rem] text-[#9AA4B2]">Best performing keywords for this product</div>
                    <table className="bb-table w-full table-fixed">
                        <thead>
                            <tr>
                                <th className="w-[26%] text-left">Keyword</th>
                                <th className="w-[14%] text-left">Ad Group</th>
                                <th className="w-[22%] text-left">Campaign</th>
                                <th className="w-[12%] text-center">Sales</th>
                                <th className="w-[12%] text-center">Spend</th>
                                <th className="w-[14%] text-center">ACOS</th>
                            </tr>
                        </thead>
                        <tbody>
                            {topPerforming.data.map((kw, idx) => (
                                <tr key={`${kw.keywordId || kw.keyword}-${idx}`}>
                                    <td className="w-[26%] text-[#F8FAFC] break-words" title={kw.keyword}>{kw.keyword}</td>
                                    <td className="w-[14%] text-[#D5DAE1] break-words">{kw.adGroupName || 'N/A'}</td>
                                    <td className="w-[22%] text-[#D5DAE1] break-words" title={kw.campaignName}>{kw.campaignName}</td>
                                    <td className="w-[12%] text-center text-[#12B76A] whitespace-nowrap">{formatCurrency(kw.sales)}</td>
                                    <td className="w-[12%] text-center text-[#D5DAE1] whitespace-nowrap">{formatCurrency(kw.spend)}</td>
                                    <td className="w-[14%] text-center text-[#12B76A] whitespace-nowrap">{formatPercent(kw.acos)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <div ref={topPerformingSentinelRef} className="h-10" />
                    {loading?.topPerformingKeywords && topPerforming.data.length > 0 && (
                        <div className="flex justify-center py-3"><Loader2 className="w-5 h-5 text-[#9AA4B2] animate-spin" /></div>
                    )}
                    {topPerforming.pagination?.hasMore && !loading?.topPerformingKeywords && (
                        <div className="text-center py-2 text-[0.8125rem] text-[#6F7887]">Scroll down to load more...</div>
                    )}
                </>
            )}
        </div>
    );

    const renderSearchTermsTable = () => (
        <div className="w-full overflow-hidden">
            {loading?.searchTermsZeroSales && searchTermsZeroSales.data.length === 0 ? (
                <TableSkeleton />
            ) : searchTermsZeroSales.data.length === 0 ? (
                <table className="bb-table w-full table-fixed">
                    <tbody>
                        <tr>
                            <td className="text-center py-6 text-[#9AA4B2] text-[0.8125rem]">
                                <div className="flex flex-col items-center space-y-2">
                                    <div>No search terms with zero sales</div>
                                    <div className="text-[0.8125rem]">No terms with clicks &gt;= 5 and sales = $0</div>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            ) : (
                <>
                    <div className="px-3 py-2 bg-[rgba(245,165,36,0.08)] border border-[rgba(245,165,36,0.35)] text-[0.8125rem] text-[#F5A524] rounded-lg mb-2">
                        Total wasted: {formatCurrency(searchTermsZeroSales.totalWastedSpend)} across {searchTermsZeroSales.pagination?.totalItems || searchTermsZeroSales.data.length} search terms with no sales
                    </div>
                    <table className="bb-table w-full table-fixed">
                        <thead>
                            <tr>
                                <th className="w-[30%] text-left">Search Term</th>
                                <th className="w-[22%] text-left">Keyword</th>
                                <th className="w-[22%] text-left">Campaign</th>
                                <th className="w-[12%] text-center">Clicks</th>
                                <th className="w-[14%] text-center">Spend</th>
                            </tr>
                        </thead>
                        <tbody>
                            {searchTermsZeroSales.data.map((st, idx) => (
                                <tr key={`${st.searchTerm}-${st.campaignId}-${idx}`}>
                                    <td className="w-[30%] text-[#F8FAFC] break-words" title={st.searchTerm}>{st.searchTerm}</td>
                                    <td className="w-[22%] text-[#D5DAE1] break-words" title={st.keyword}>{st.keyword}</td>
                                    <td className="w-[22%] text-[#D5DAE1] break-words" title={st.campaignName}>{st.campaignName}</td>
                                    <td className="w-[12%] text-center text-[#D5DAE1]">{formatNumber(st.clicks)}</td>
                                    <td className="w-[14%] text-center text-[#F5A524] whitespace-nowrap">{formatCurrency(st.spend)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <div ref={searchTermsSentinelRef} className="h-10" />
                    {loading?.searchTermsZeroSales && searchTermsZeroSales.data.length > 0 && (
                        <div className="flex justify-center py-3"><Loader2 className="w-5 h-5 text-[#9AA4B2] animate-spin" /></div>
                    )}
                    {searchTermsZeroSales.pagination?.hasMore && !loading?.searchTermsZeroSales && (
                        <div className="text-center py-2 text-[0.8125rem] text-[#6F7887]">Scroll down to load more...</div>
                    )}
                </>
            )}
        </div>
    );

    return (
        <div className="mt-6 space-y-6">
            {changeModal}
            {/* Feedback popup */}
            {feedbackPopup.show && (
                <div className={`fixed top-6 right-6 z-50 px-4 py-3 rounded-lg border shadow-lg text-[0.875rem] ${
                    feedbackPopup.type === 'success'
                        ? 'bg-[#151922] border-[rgba(18,183,106,0.35)] text-[#12B76A]'
                        : 'bg-[#151922] border-[rgba(229,72,77,0.35)] text-[#F2686C]'
                }`}>
                    {feedbackPopup.message}
                </div>
            )}

            {/* Keyword tables (Campaign Audit style with pagination) */}
            {data?.hasAds && (
                <div className="bg-[#151922] border border-dashed border-[#3A4352] rounded-lg overflow-hidden">
                    <div className="px-4 pt-3 border-b border-[#2E3542]">
                        <div className="relative">
                            <div
                                className="flex gap-6 overflow-x-auto pb-2 no-scrollbar"
                                ref={tabsContainerRef}
                            >
                                {tabsMeta.map((tab) => (
                                    <div
                                        key={tab.id}
                                        className="relative pb-3 cursor-pointer whitespace-nowrap flex-shrink-0"
                                        data-ppc-tab
                                        onClick={() => handleTabClick(tab.id)}
                                    >
                                        <p
                                            className={`text-[0.875rem] font-medium transition-colors ${
                                                activeTab === tab.id
                                                    ? 'text-[#F2686C] font-semibold'
                                                    : 'text-[#9AA4B2] hover:text-[#D5DAE1]'
                                            }`}
                                        >
                                            {tab.label}
                                        </p>
                                        {/* underline handled by shared motion.div below */}
                                    </div>
                                ))}
                            </div>
                            <motion.div
                                className="absolute bottom-0 h-[2px] bg-[#E5484D] rounded-full"
                                style={{ left: 0 }}
                                animate={{ x: underline.x, width: underline.width }}
                                transition={{ type: 'spring', stiffness: 500, damping: 30 }}
                            />
                        </div>
                    </div>
                    <div className="px-2 pb-2 pt-1 relative overflow-hidden" style={{ minHeight: '234px' }}>
                        <motion.div
                            key={activeTab}
                            custom={direction}
                            variants={pageVariants}
                            initial="enter"
                            animate="center"
                            exit="exit"
                            className="w-full"
                        >
                            {activeTab === 'wastedSpend' && renderWastedSpendTable()}
                            {activeTab === 'topPerforming' && renderTopPerformingTable()}
                            {activeTab === 'searchTerms' && renderSearchTermsTable()}
                        </motion.div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ProductPPCIssuesTable;
