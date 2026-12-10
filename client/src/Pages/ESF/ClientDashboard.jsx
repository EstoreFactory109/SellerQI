import { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { PALETTE } from '../../Components/ESF/estoreFactoryTheme.js';
import axiosInstance from '../../config/axios.config.js';
// Read from the pages these cards summarise, so Overview can never show a number
// that page disagrees with.
import useNextReport, { formatDueLabel, formatDueTitle } from '../../hooks/useNextReport.js';

/**
 * "Overview" — the landing page of the Estore Factory section on a client's own
 * account (nav: Estore Factory > Overview). Recreates the layout and copy of
 * deploy/index.html, but recolored to the app's own blue-accented dark theme
 * (Components/ESF/estoreFactoryTheme.js, sourced from Shared/tokens.js) rather
 * than the mock's original near-black/orange scheme, so this section reads as
 * part of SellerQI. Shared with the rest of the Estore Factory section
 * (Status, Untapped, Reports, Messages, Billing) so the palette lives in one place.
 *
 * Everything here is real now. The counts, the work list, the teams engaged, the
 * recent activity and the opportunity callout all come from the same nightly Zoho
 * sync the Status page reads (GET /api/pagewise/esf/project-status), so this page
 * is a SUMMARY of that one and the two can never disagree.
 *
 * It calls the Status endpoint rather than growing its own: that response is already
 * cached server-side for 300s, and a second endpoint returning a subset of the same
 * rows is how two surfaces drift apart.
 *
 * The one rule this page inherits and must keep: no individual is ever named. The
 * work is attributed to a TEAM (see ZohoProjectTaskModel.team), and the summaries
 * are redacted at sync time. The mock this page was built from named an account
 * manager and quoted staff by first name in the activity feed; both are gone.
 *
 * Sections with no backend at all — open support tickets, the next report date —
 * were dropped rather than left showing invented numbers.
 */
/** Country code -> Amazon storefront domain. Matches the codes used at connect
 * time in Pages/Onboarding/ConnectToAmazon.jsx (UK, not GB). Extend as more
 * marketplaces are onboarded; unlisted codes fall back to a generic label. */
const MARKETPLACE_DOMAIN = {
    US: 'Amazon.com', CA: 'Amazon.ca', MX: 'Amazon.com.mx', BR: 'Amazon.com.br',
    UK: 'Amazon.co.uk', DE: 'Amazon.de', FR: 'Amazon.fr', IT: 'Amazon.it',
    ES: 'Amazon.es', NL: 'Amazon.nl', SE: 'Amazon.se', PL: 'Amazon.pl',
    IN: 'Amazon.in', JP: 'Amazon.co.jp', AU: 'Amazon.com.au', SG: 'Amazon.sg', AE: 'Amazon.ae',
};

/** Each card is a doorway to the section it summarises — the mock's cards looked
 *  clickable but swallowed the click, so they now actually navigate. */
const StatCard = ({ label, value, valueColor, sub, subColor, tone, href, title }) => (
    <Link
        to={href}
        title={title || undefined}
        className="flex flex-col gap-3 rounded-[10px] p-5 pb-[16.2px] transition-colors"
        style={{
            background: tone === 'alert' ? PALETTE.amberBg : PALETTE.surface,
            border: `1px solid ${tone === 'alert' ? PALETTE.amberBorder : PALETTE.border}`,
        }}
        onMouseEnter={(e) => { e.currentTarget.style.borderColor = tone === 'alert' ? 'rgba(247, 144, 9,.5)' : PALETTE.borderHover; }}
        onMouseLeave={(e) => { e.currentTarget.style.borderColor = tone === 'alert' ? PALETTE.amberBorder : PALETTE.border; }}
    >
        <span className="text-[0.7813rem]" style={{ color: tone === 'alert' ? PALETTE.amberLabel : PALETTE.textSecondary }}>{label}</span>
        <span className="text-[2.125rem] font-semibold leading-none tracking-[-0.02em]" style={{ color: valueColor }}>{value}</span>
        <span className="text-xs" style={{ color: subColor || PALETTE.textMuted }}>{sub}</span>
    </Link>
);

const STATUS_BADGE = {
    'In progress': { bg: 'rgba(18, 183, 106,.11)', color: PALETTE.good },
    'Waiting on you': { bg: 'rgba(247, 144, 9,.13)', color: PALETTE.amberValue },
    'Starting soon': { bg: 'rgba(255,255,255,.06)', color: PALETTE.textTertiary },
};

const STATUS_PAGE = '/seller-central-checker/estore-factory/status';
const MESSAGES_PAGE = '/seller-central-checker/estore-factory/messages';
const REPORTS_PAGE = '/seller-central-checker/estore-factory/reports';

const EmptyLine = ({ children }) => (
    <div className="py-[13.5px] text-[0.8125rem]" style={{ borderTop: `1px solid ${PALETTE.divider}`, color: PALETTE.textMuted }}>
        {children}
    </div>
);

/** "2 hours ago" / "Yesterday" / "Aug 24" — same scale as the Status page. */
const relativeTime = (value) => {
    if (!value) return '';
    const then = new Date(value);
    if (Number.isNaN(then.getTime())) return '';
    const mins = Math.round((Date.now() - then.getTime()) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    if (mins < 1440) return `${Math.round(mins / 60)}h ago`;
    if (mins < 2880) return 'Yesterday';
    if (mins < 10080) return `${Math.round(mins / 1440)}d ago`;
    return then.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const money = (amount, currencyCode = 'USD') => {
    try {
        return new Intl.NumberFormat('en-US', {
            style: 'currency', currency: currencyCode || 'USD', maximumFractionDigits: 0,
        }).format(amount);
    } catch {
        return `${Math.round(amount).toLocaleString('en-US')}`;
    }
};

/** Clamp to two lines without depending on a Tailwind plugin being enabled. */
const CLAMP_2 = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' };

/**
 * One line of "What we're working on".
 *
 * Carries the newest dated line of the AI progress summary, which is the whole
 * point of this section — the task NAME alone ("Details", "Progress update")
 * tells a client nothing, and the update is what turns it into something they
 * can actually read.
 *
 * `latestSummaryLine`, not `summary`. The Status page's own detail panel wants
 * the full dated history and renders it with white-space: pre-line; this is a
 * compact "what's happening right now" row with no such handling, so handing
 * it the whole multi-day text would collapse every "\n" into a plain space —
 * one run-on sentence, then cut off mid-word by the two-line clamp below.
 * `latestSummaryLine` is already just the single newest line, computed
 * server-side in EsfProjectStatusController.js alongside `summary`.
 */
const WorkItemRow = ({ task, status }) => (
    <div className="flex items-start gap-4 py-[13.5px]" style={{ borderTop: `1px solid ${PALETTE.divider}` }}>
        <div className="flex-1 min-w-0 flex flex-col gap-[4.5px]">
            <span className="text-[0.8438rem]" style={{ color: PALETTE.textBody }}>{task.name}</span>
            {task.latestSummaryLine && (
                <span className="text-[0.7813rem] leading-[1.55]" style={{ color: PALETTE.textTertiary, ...CLAMP_2 }}>
                    {task.latestSummaryLine}
                </span>
            )}
            {task.team && (
                <span className="text-[0.7188rem]" style={{ color: PALETTE.textMuted }}>{task.team}</span>
            )}
        </div>
        <span
            className="flex-none text-[0.7188rem] font-semibold px-2.5 py-1 rounded-md"
            style={{ background: STATUS_BADGE[status]?.bg, color: STATUS_BADGE[status]?.color }}
        >
            {status}
        </span>
        <span className="flex-none w-[79.2px] text-right text-xs" style={{ color: PALETTE.textMuted }}>
            {relativeTime(task.lastUpdateAt || task.updatedAt)}
        </span>
    </div>
);

/** Small icon glyph for a Recent Activity row. */
/** Every activity row is a completion, so there is one glyph rather than the mock's
 *  assortment of shapes for event types that do not exist here. */
const ActivityGlyph = () => (
    <span className="flex-none w-[23.4px] h-[23.4px] rounded-md flex items-center justify-center" style={{ background: 'rgba(18, 183, 106,.1)' }}>
        <span className="w-[8.1px] h-[8.1px] rounded-full" style={{ background: PALETTE.good }} />
    </span>
);

const ActivityRow = ({ text, time }) => (
    <div className="flex items-center gap-3.5 py-[11.7px]" style={{ borderTop: `1px solid ${PALETTE.divider}` }}>
        <ActivityGlyph />
        <span className="flex-1 min-w-0 text-[0.8438rem] truncate" style={{ color: PALETTE.textBody }}>{text}</span>
        <span className="flex-none text-xs" style={{ color: PALETTE.textMuted }}>{time}</span>
    </div>
);

const ClientDashboard = () => {
    const user = useSelector((state) => state.Auth?.user);

    // The same payload the Status page renders. Read once here and summarised below,
    // so the two pages cannot report different numbers for the same work.
    const [board, setBoard] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');

    const loadBoard = useCallback(async () => {
        try {
            const res = await axiosInstance.get('/api/pagewise/esf/project-status');
            setBoard(res.data?.data || null);
            setLoadError('');
        } catch (err) {
            /*
             * Keep the failure, rather than swallowing it.
             *
             * This used to set board = null and say nothing, which made `linked` false —
             * so a 500, a dropped connection or a 403 all rendered "No project is connected
             * to your account yet". That is a confident, false statement about the client's
             * own account, and the one thing worse than an error is an error disguised as a
             * fact. Status.jsx and Untapped.jsx both already do it this way.
             */
            setBoard(null);
            setLoadError(err.response?.data?.message || 'Could not load your account right now.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { loadBoard(); }, [loadBoard]);

    // The admission check used to live here. It now sits on the route
    // (Layout/EsfClientOnlyRoute.jsx) so the six estore-factory pages get it too, and
    // so a denied account never mounts this component — the old check ran after the
    // hooks, which meant loadBoard had already fired its 403 before the redirect.

    const marketplaces = (user?.sellerCentral?.sellerAccount || []).filter((acc) => acc.country);

    // From the dashboard API, not counted on this page: the Messages page and this
    // card must never disagree by counting differently.
    const openTickets = board?.openMessageCount ?? 0;
    const nextReport = useNextReport();
    /*
     * One report gets named; several get counted. Weekly sends three in one email, so
     * naming "the first" would be the hardcoded-constant bug again in a smaller font —
     * and which one came first would change as the client's data changed.
     */
    const nextReportSub = nextReport?.status === 'scheduled'
        ? (nextReport.reportCount === 1
            ? nextReport.reportNames[0]
            : `${nextReport.cadenceLabel} - ${nextReport.reportCount} reports`)
        : (nextReport?.note || '-');

    const linked = Boolean(board?.linked);
    const inProgress = board?.inProgress || [];
    const waitingOnYou = board?.waitingOnYou || [];
    const completed = board?.completed || [];
    const comingUp = board?.comingUp || [];

    // Tasks the client is blocking, first — that is the only part of this page that
    // asks something of them. The rest is newest-activity-first.
    const blockedIds = new Set(waitingOnYou.map((w) => w.taskId));
    const workItems = [...inProgress]
        .sort((a, b) => {
            const blocked = Number(blockedIds.has(b.id)) - Number(blockedIds.has(a.id));
            if (blocked !== 0) return blocked;
            return new Date(b.lastUpdateAt || b.updatedAt || 0) - new Date(a.lastUpdateAt || a.updatedAt || 0);
        })
        .slice(0, 4);

    // Distinct teams actually engaged, replacing the named account manager the mock
    // had here. Never an individual.
    const teams = [...new Set(inProgress.map((t) => t.team).filter(Boolean))];

    // Recently finished work, newest first — a real activity feed in place of the
    // invented one.
    const activity = [...completed]
        .sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0))
        .slice(0, 6)
        .map((t) => {
            // What was delivered, when the team attached files or links to it.
            const delivered = (t.deliverables || []).length;
            const suffix = delivered ? ` · ${delivered} file${delivered === 1 ? '' : 's'} delivered` : '';
            return { text: `${t.name} - completed${suffix}`, time: relativeTime(t.updatedAt) };
        });

    // The biggest thing nobody has picked up yet, straight from the audit. Already
    // filtered against open Zoho tasks at sync time, so it is never something the
    // team is quietly already doing.
    const topFinding = comingUp.find((t) => t.source === 'suggested' && t.amount > 0)
        || comingUp.find((t) => t.source === 'suggested');

    return (
        <div className="flex w-full flex-1 flex-col" style={{ background: PALETTE.bg, color: PALETTE.textPrimary, fontFamily: "Inter, Helvetica, sans-serif" }}>
            <div className="w-full max-w-[1053px] mx-auto flex flex-col gap-7 px-8 md:px-10 py-9 md:py-11">

                {/* Header */}
                <header className="flex flex-col gap-[6.3px]">
                    <h1 className="m-0 text-[1.8125rem] font-semibold tracking-[-0.02em]">Overview</h1>
                    <div className="flex items-center gap-[8.1px] text-[0.8438rem]" style={{ color: PALETTE.textSecondary }}>
                        <span style={{ color: '#D5DAE1' }}>{user?.brand || 'Your Brand'}</span>
                        <span className="w-[2.7px] h-[2.7px] rounded-full" style={{ background: '#3A4352' }} />
                        <span>Managed by eStore Factory</span>
                    </div>
                    {marketplaces.length > 0 && (
                        <div className="flex items-center gap-2.5 flex-wrap mt-[8.1px]">
                            <span className="text-[0.7188rem] tracking-[.04em] mr-0.5" style={{ color: PALETTE.textMuted }}>MARKETPLACES</span>
                            {marketplaces.map((acc, i) => {
                                const domain = MARKETPLACE_DOMAIN[acc.country] || `Amazon · ${acc.country}`;
                                const connected = Boolean(acc.spiRefreshToken);
                                return (
                                    <span
                                        key={`${acc.country}-${acc.region}-${i}`}
                                        className="flex items-center gap-[6.3px] text-[0.7813rem] px-[9.9px] py-[4.5px] rounded-md"
                                        style={{
                                            fontWeight: connected ? 600 : 400,
                                            color: connected ? PALETTE.textPrimary : PALETTE.textTertiary,
                                            background: connected ? 'rgba(255,255,255,.07)' : 'rgba(255,255,255,.04)',
                                            border: `1px solid ${connected ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.08)'}`,
                                        }}
                                    >
                                        <span className="w-[4.5px] h-[4.5px] rounded-full" style={{ background: connected ? PALETTE.good : PALETTE.textMuted }} />
                                        {domain}{acc.country ? ` · ${acc.country}` : ''}
                                    </span>
                                );
                            })}
                        </div>
                    )}
                </header>

                {/* Stat row */}
                {/* This page summarises the whole Estore Factory section, not just Status,
                    so the row spans it: two counts from Status, one from Messages, one from
                    Reports. The last two have no backend yet and are read from those pages'
                    own data rather than hardcoded again here — a summary that contradicts
                    the page it links to is worse than no summary. */}
                <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <StatCard
                        label="Tasks in progress"
                        value={loading ? '-' : String(inProgress.length)}
                        valueColor={PALETTE.good}
                        sub="Your team is handling this"
                        href={STATUS_PAGE}
                    />
                    <StatCard
                        label="Waiting on you"
                        value={loading ? '-' : String(waitingOnYou.length)}
                        valueColor={waitingOnYou.length > 0 ? PALETTE.amberValue : PALETTE.textPrimary}
                        sub={waitingOnYou.length === 0
                            ? 'Nothing needs your reply'
                            : `${waitingOnYou.length} item${waitingOnYou.length === 1 ? '' : 's'} need${waitingOnYou.length === 1 ? 's' : ''} your reply`}
                        subColor={waitingOnYou.length > 0 ? PALETTE.amberSub : undefined}
                        // Amber only when something is actually outstanding — a permanent
                        // warning colour over a zero trains people to ignore it.
                        tone={waitingOnYou.length > 0 ? 'alert' : undefined}
                        href={STATUS_PAGE}
                    />
                    <StatCard
                        label="Open tickets"
                        value={String(openTickets)}
                        valueColor={PALETTE.textPrimary}
                        sub={openTickets === 0 ? 'Nothing open' : `${openTickets} conversation${openTickets === 1 ? '' : 's'} in progress`}
                        href={MESSAGES_PAGE}
                    />
                    <StatCard
                        label="Next report"
                        value={nextReport?.at ? formatDueLabel(nextReport.at) : '-'}
                        valueColor={PALETTE.textPrimary}
                        sub={nextReportSub}
                        href={REPORTS_PAGE}
                        title={formatDueTitle(nextReport)}
                    />
                </section>

                {/* What we're working on | Your team */}
                <section className="grid grid-cols-1 lg:grid-cols-[2fr_1fr] gap-5 items-start">

                    <div className="rounded-[10px] flex flex-col gap-1" style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.border}`, padding: '19.8px 21.6px 14.4px' }}>
                        <h2 className="m-0 mb-3 text-[0.9375rem] font-semibold tracking-[-0.01em]">What we&rsquo;re working on</h2>

                        {loading && <EmptyLine>Loading…</EmptyLine>}
                        {!loading && loadError && <EmptyLine>{loadError}</EmptyLine>}
                        {!loading && !loadError && !linked
                            && <EmptyLine>No project is connected to your account yet.</EmptyLine>}
                        {!loading && linked && workItems.length === 0 && <EmptyLine>Nothing is in progress right now.</EmptyLine>}

                        {workItems.map((task) => (
                            <WorkItemRow
                                key={task.id}
                                task={task}
                                status={blockedIds.has(task.id) ? 'Waiting on you' : 'In progress'}
                            />
                        ))}

                        {inProgress.length > 0 && (
                            <div className="pt-3.5 pb-1.5" style={{ borderTop: `1px solid ${PALETTE.divider}` }}>
                                <Link to={STATUS_PAGE} className="text-[0.7813rem]" style={{ color: PALETTE.textSecondary }}>
                                    View all {inProgress.length} task{inProgress.length === 1 ? '' : 's'} →
                                </Link>
                            </div>
                        )}
                    </div>

                    {/* Was a named account manager with a photo placeholder. Individuals
                        are never identified to a client, so this shows which teams are
                        actually engaged on the account instead — real, and useful in a way
                        a single name was not. */}
                    <div className="rounded-[10px] flex flex-col gap-[16.2px]" style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.border}`, padding: '19.8px 21.6px 21.6px' }}>
                        <h2 className="m-0 text-[1.0563rem] font-bold">Your team</h2>

                        {teams.length === 0 ? (
                            <span className="text-[0.8125rem]" style={{ color: PALETTE.textMuted }}>
                                {loading ? 'Loading…' : 'No work is assigned right now.'}
                            </span>
                        ) : (
                            <div className="flex flex-col gap-2.5">
                                <span className="text-[0.7813rem]" style={{ color: PALETTE.textSecondary }}>
                                    {teams.length} team{teams.length === 1 ? '' : 's'} working on your account
                                </span>
                                <div className="flex flex-wrap gap-2">
                                    {teams.map((team) => (
                                        <span
                                            key={team}
                                            className="text-[0.7813rem] px-[9.9px] py-[4.5px] rounded-md"
                                            style={{ background: 'rgba(255,255,255,.06)', border: `1px solid ${PALETTE.border}`, color: PALETTE.textTertiary }}
                                        >
                                            {team}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className="flex flex-col gap-[8.1px]">
                            <Link
                                to={STATUS_PAGE}
                                className="text-center text-[0.8438rem] font-semibold py-3 rounded-lg transition-colors"
                                style={{ background: PALETTE.accent, color: PALETTE.onAccentText }}
                                onMouseEnter={(e) => { e.currentTarget.style.background = PALETTE.accentHover; }}
                                onMouseLeave={(e) => { e.currentTarget.style.background = PALETTE.accent; }}
                            >
                                {waitingOnYou.length > 0
                                    ? `Respond to ${waitingOnYou.length} item${waitingOnYou.length === 1 ? '' : 's'}`
                                    : 'See what we\u2019re working on'}
                            </Link>
                            <span className="text-center text-xs" style={{ color: PALETTE.textMuted }}>
                                {board?.syncedAt ? `Updated ${relativeTime(board.syncedAt)}` : 'Updated daily'}
                            </span>
                        </div>
                    </div>
                </section>

                {/* Recent activity */}
                <section className="rounded-[10px] flex flex-col" style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.border}`, padding: '19.8px 21.6px 10.8px' }}>
                    <h2 className="m-0 mb-2 text-[0.9375rem] font-semibold tracking-[-0.01em]">Recent activity</h2>

                    {/* Real completions from the nightly sync. The mock's version quoted
                        staff by first name ("<name> replied to your question…"); this names
                        only the work. */}
                    {activity.length === 0 ? (
                        <EmptyLine>{loading ? 'Loading…' : 'Nothing completed in the last 30 days.'}</EmptyLine>
                    ) : (
                        activity.map((item, i) => <ActivityRow key={`${item.text}-${i}`} {...item} />)
                    )}

                    {completed.length > activity.length && (
                        <div className="py-3.5" style={{ borderTop: `1px solid ${PALETTE.divider}` }}>
                            <Link to={STATUS_PAGE} className="text-[0.7813rem]" style={{ color: PALETTE.textSecondary }}>
                                See all {completed.length} completed →
                            </Link>
                        </div>
                    )}
                </section>

                {/* One thing worth looking at — the top unaddressed audit finding, with
                    the figure the Dashboard already reports. Hidden entirely when the team
                    has everything covered, rather than padded with a filler suggestion. */}
                {topFinding && (
                    <section className="rounded-[10px] flex flex-col gap-[16.2px]" style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.border}`, padding: '21.6px 23.4px 23.4px' }}>
                        <h2 className="m-0 text-[1.0563rem] font-bold">One thing worth looking at</h2>
                        <div className="flex flex-col md:flex-row items-start gap-8 md:gap-12">
                            <div className="flex-1 flex flex-col gap-2.5 max-w-[576px]">
                                <span className="text-[0.6563rem]" style={{ color: PALETTE.textFaint }}>
                                    From your account data · Nobody is working on this yet
                                </span>
                                <span className="text-[1.0625rem] font-semibold tracking-[-0.015em]" style={{ color: PALETTE.textPrimary }}>
                                    {topFinding.name}
                                </span>
                                {topFinding.action && (
                                    <p className="m-0 text-[0.8438rem] leading-[1.65]" style={{ color: PALETTE.textTertiary }}>
                                        {topFinding.action}
                                    </p>
                                )}
                            </div>
                            {topFinding.amount > 0 && (
                                <div className="flex-none flex flex-col gap-3.5 items-start min-w-[171px]">
                                    <div className="flex flex-col gap-1">
                                        <span className="text-[0.7188rem] tracking-[.04em]" style={{ color: PALETTE.textMuted }}>ESTIMATED UPSIDE</span>
                                        <span className="text-2xl font-semibold leading-none tracking-[-0.02em] tabular-nums">
                                            {money(topFinding.amount, topFinding.currencyCode)}
                                        </span>
                                    </div>
                                    <Link
                                        to={STATUS_PAGE}
                                        className="text-[0.8125rem] font-medium px-[16.2px] py-2.5 rounded-lg transition-colors"
                                        style={{ border: '1px solid rgba(255,255,255,.16)', color: '#F8FAFC' }}
                                        onMouseEnter={(e) => { e.currentTarget.style.borderColor = PALETTE.accent; e.currentTarget.style.color = PALETTE.accentHover; }}
                                        onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'rgba(255,255,255,.16)'; e.currentTarget.style.color = '#F8FAFC'; }}
                                    >
                                        Discuss this
                                    </Link>
                                </div>
                            )}
                        </div>
                    </section>
                )}

            </div>
        </div>
    );
};

export default ClientDashboard;
