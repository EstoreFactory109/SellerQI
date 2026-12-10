import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PALETTE } from '../../../Components/ESF/estoreFactoryTheme.js';
import axiosInstance from '../../../config/axios.config.js';
import { Badge, ConCard, LoadingBlock, EmptyState } from '../../Admin/bbConsole.jsx';
import './reportsBb.css';

/**
 * Estore Factory > Reports > Report History.
 *
 * Every edition of ONE report type, read from
 * GET /api/pagewise/esf/reports/:reportKey/history. The report is chosen by the
 * route (:reportKey), so each card on the Reports page now opens its own
 * history rather than all of them landing on one page.
 *
 * WHAT AN "EDITION" IS HERE
 * There is still no recurring-report model, so nothing stores a published
 * edition. What exists is the snapshot trail — every fetcher appends a document
 * per run and none of those collections is pruned — so one capture is one
 * edition. The page says that in as many words rather than printing a
 * publication time it cannot know; the backend sends that sentence, and it is
 * rendered verbatim.
 *
 * The date filter is applied client-side over the editions already fetched,
 * which is the whole set the API returns (capped at 40, newest first).
 */

const TONE_COLOR = {
    good: PALETTE.good,
    watch: PALETTE.amberValue,
    neutral: PALETTE.textTertiary,
};

const REPORTS_PAGE = '/seller-central-checker/estore-factory/reports';

const formatStat = (stat) => {
    if (stat.value === null || stat.value === undefined) return '-';
    if (typeof stat.value !== 'number') return stat.value;
    if (stat.format === 'percent') return `${stat.value}%`;
    if (stat.format === 'currency') return stat.value.toLocaleString();
    return stat.value.toLocaleString();
};

const StatCard = ({ stat }) => {
    const alert = stat.tone === 'watch' && Number(stat.value) > 0;
    const improved = stat.deltaGoodWhen === 'down' ? stat.delta < 0 : stat.delta > 0;

    return (
        <div className={`bb-con-card esf-rep-metric ${alert ? 'is-alert' : ''}`}>
            <div className="esf-rep-head">
                <h3 className="bb-con-title">{stat.label}</h3>
            </div>
            <div className="px-5 py-4 flex flex-col gap-2">
                <span className="esf-rep-metric-value">
                    {formatStat(stat)}
                    {stat.suffix && <span className="text-[0.875rem] font-medium" style={{ color: PALETTE.textSecondary }}> {stat.suffix}</span>}
                </span>
                <span className="text-[0.8125rem]" style={{ color: alert ? PALETTE.amberSub : PALETTE.textMuted }}>
                    {stat.delta === null || stat.delta === undefined
                        ? ' '
                        : stat.delta === 0
                            ? 'Unchanged since the previous edition'
                            : `${stat.delta > 0 ? '▲' : '▼'} ${Math.abs(stat.delta)} vs previous edition`}
                </span>
                {stat.delta !== null && stat.delta !== undefined && stat.delta !== 0 && (
                    <span className="sr-only">{improved ? 'improved' : 'worsened'}</span>
                )}
            </div>
        </div>
    );
};

const ReportHistory = () => {
    const navigate = useNavigate();
    // Older links land here with no key; the Buy Box report is the one the
    // original mock showed, so it stays the default rather than erroring.
    const { reportKey = 'buybox' } = useParams();
    // Editions are captured per marketplace. The Reports page links here with
    // the report's lead marketplace; a client with several can switch below.
    // Without one, the server falls back to the marketplace selected in the app.
    const [searchParams, setSearchParams] = useSearchParams();
    const marketCountry = searchParams.get('country') || '';
    const marketRegion = searchParams.get('region') || '';

    const [history, setHistory] = useState(null);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await axiosInstance.get(`/api/pagewise/esf/reports/${reportKey}/history`, {
                params: marketCountry && marketRegion ? { country: marketCountry, region: marketRegion } : {},
            });
            setHistory(res.data?.data || null);
            setFailed(false);
        } catch {
            setHistory(null);
            setFailed(true);
        } finally {
            setLoading(false);
        }
    }, [reportKey, marketCountry, marketRegion]);

    useEffect(() => { load(); }, [load]);

    // Changing report must not keep the previous one's date filter.
    useEffect(() => { setFrom(''); setTo(''); }, [reportKey]);

    const allEditions = useMemo(() => history?.editions || [], [history]);
    const editions = useMemo(
        () => allEditions.filter((e) => (!from || e.iso >= from) && (!to || e.iso <= to)),
        [allEditions, from, to]
    );

    const filtered = Boolean(from || to);
    const shownLabel = filtered
        ? `Showing ${editions.length} of ${allEditions.length}`
        : `${allEditions.length} ${allEditions.length === 1 ? 'edition' : 'editions'} on file`;

    const latest = allEditions[0] || null;

    return (
        <div className="bb-con esf-rep flex w-full flex-1 flex-col bg-[#0E1116]">
            <div className="w-full flex flex-col gap-5 p-3">

                {/* Back link and which report this is; the page title itself is in the top bar. */}
                <div className="flex items-center gap-x-4 gap-y-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                        <button type="button" onClick={() => navigate(REPORTS_PAGE)} className="esf-rep-link">Reports</button>
                        <span style={{ color: PALETTE.textMuted }}>/</span>
                        <h1 className="m-0 text-[0.875rem] font-semibold truncate" style={{ color: PALETTE.textPrimary }}>
                            {history?.name || 'Report history'}
                        </h1>
                    </div>
                    {history?.marketplaces?.length > 1 && (
                        <div className="flex items-center gap-2 flex-wrap" role="tablist" aria-label="Marketplace">
                            {history.marketplaces.map((option) => {
                                const active = option.country === history.marketplace?.country && option.region === history.marketplace?.region;
                                return (
                                    <button
                                        key={`${option.country}-${option.region}`}
                                        type="button"
                                        role="tab"
                                        aria-selected={active}
                                        onClick={() => setSearchParams({ country: option.country, region: option.region })}
                                        className="esf-rep-tab"
                                    >
                                        Amazon {option.country}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                {!loading && history?.available && (
                    <div className="flex items-center gap-3 flex-wrap text-[0.875rem]" style={{ color: PALETTE.textSecondary }}>
                        {history?.cadence && (
                            <Badge tone="muted">{history.cadence.charAt(0) + history.cadence.slice(1).toLowerCase()}</Badge>
                        )}
                        {history?.marketplace?.country && (
                            <Badge tone="info">Amazon {history.marketplace.country}</Badge>
                        )}
                        <span>{shownLabel}</span>
                    </div>
                )}

                {loading && <LoadingBlock />}

                {!loading && (failed || !history?.available) && (
                    <ConCard
                        title={failed ? 'History is unavailable right now' : 'No editions yet'}
                        bodyClassName="px-5 py-4 flex flex-col gap-3 items-start"
                    >
                        <p className="m-0 text-[0.875rem] leading-[1.6]" style={{ color: PALETTE.textMuted }}>
                            {failed
                                ? 'We could not reach this report’s history. Refresh the page to try again.'
                                : history?.reason || 'Nothing has been captured for this report on this marketplace yet.'}
                        </p>
                        <button type="button" onClick={() => navigate(REPORTS_PAGE)} className="bb-btn-gray px-3 py-[5.4px] text-[0.8125rem]">
                            ← Back to reports
                        </button>
                    </ConCard>
                )}

                {!loading && history?.available && (
                    <>
                        {history.stats?.length > 0 && (
                            <section className="grid grid-cols-1 sm:grid-cols-3 gap-5">
                                {history.stats.map((stat) => <StatCard key={stat.label} stat={stat} />)}
                            </section>
                        )}

                        {latest && (
                            <ConCard
                                title={`Latest edition, ${latest.date}`}
                                subtitle={latest.showCapturedTime
                                    ? `Captured ${new Date(latest.capturedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`
                                    : 'Covers the whole period'}
                                right={(
                                    <button type="button" onClick={() => navigate(REPORTS_PAGE)} className="bb-btn-light flex-none">
                                        Open full report →
                                    </button>
                                )}
                                bodyClassName="px-5 py-4"
                            >
                                <p className="m-0 text-[0.875rem] leading-[1.5] font-medium" style={{ color: TONE_COLOR[latest.tone] || PALETTE.textBody }}>
                                    {latest.summary}
                                </p>
                            </ConCard>
                        )}

                        <ConCard
                            title="Earlier editions"
                            subtitle={shownLabel}
                            right={(
                                <div className="flex items-center gap-2 flex-wrap">
                                    <input
                                        type="date"
                                        aria-label="Editions from"
                                        value={from}
                                        onChange={(e) => setFrom(e.target.value)}
                                        className="h-10 px-3 outline-none"
                                        style={{ colorScheme: 'dark' }}
                                    />
                                    <span className="text-[0.875rem]" style={{ color: PALETTE.textMuted }}>to</span>
                                    <input
                                        type="date"
                                        aria-label="Editions to"
                                        value={to}
                                        onChange={(e) => setTo(e.target.value)}
                                        className="h-10 px-3 outline-none"
                                        style={{ colorScheme: 'dark' }}
                                    />
                                    <button type="button" onClick={() => { setFrom(''); setTo(''); }} className="bb-btn-gray h-10 px-4 text-[0.875rem]">
                                        Reset
                                    </button>
                                </div>
                            )}
                            bodyClassName="px-5 pt-2 pb-4"
                        >
                            {editions.length > 0 ? (
                                <div className="overflow-x-auto">
                                    <table className="w-full min-w-[540px]">
                                        <thead>
                                            <tr>
                                                <th className="text-left">Date</th>
                                                <th className="text-left">Summary</th>
                                                <th className="text-left">Captured</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {editions.map((e, index) => (
                                                <tr key={`${e.capturedAt || e.iso}-${index}`}>
                                                    <td className="whitespace-nowrap tabular-nums" style={{ color: PALETTE.textInputBody }}>
                                                        {e.date}
                                                    </td>
                                                    <td style={{ color: TONE_COLOR[e.tone] || PALETTE.textTertiary }}>
                                                        {e.summary}
                                                    </td>
                                                    <td className="whitespace-nowrap" style={{ color: PALETTE.textMuted }}>
                                                        {e.showCapturedTime
                                                            ? `Captured ${new Date(e.capturedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
                                                            : '—'}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <EmptyState className="mt-2">No editions captured in that range.</EmptyState>
                            )}

                            {/* Rendered verbatim from the API: what an edition actually is. */}
                            {history.capturedNote && (
                                <p className="m-0 pt-4 text-[0.8125rem] leading-[1.6]" style={{ color: PALETTE.textMuted }}>
                                    {history.capturedNote}
                                </p>
                            )}
                            {history.note && (
                                <p className="m-0 pt-2 text-[0.8125rem] leading-[1.6]" style={{ color: PALETTE.textMuted }}>
                                    {history.note}
                                </p>
                            )}
                        </ConCard>
                    </>
                )}

            </div>
        </div>
    );
};

export default ReportHistory;
