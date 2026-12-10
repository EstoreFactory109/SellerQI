import { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { Badge, ConCard, EmptyState, ErrorBox } from '../Admin/bbConsole.jsx';
import '../Admin/bbConsole.css';
import './EstoreFactory/esfClientCards.css';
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
 * part of SellerQI. Laid out like Bid Bison: the page title lives in the top bar, content is
 * ConCards and tables (Pages/Admin/bbConsole.jsx), stat tiles are dashboard metric cards. Shared with the rest of the Estore Factory section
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
 *  clickable but swallowed the click, so they now actually navigate. Bid Bison's
 *  dashboard metric card: muted label, big semibold number, small sub line. */
const StatCard = ({ label, value, valueColor, sub, subColor, tone, href, title }) => (
    <Link
        to={href}
        title={title || undefined}
        className={`esfc-stat ${tone === 'alert' ? 'esfc-stat--alert' : ''}`}
    >
        <span className="esfc-stat-label" style={tone === 'alert' ? { color: '#F5A524' } : undefined}>{label}</span>
        <span className="esfc-stat-value" style={valueColor ? { color: valueColor } : undefined}>{value}</span>
        <span className="esfc-stat-sub" style={subColor ? { color: subColor } : undefined}>{sub}</span>
    </Link>
);

const STATUS_TONE = {
    'In progress': 'success',
    'Waiting on you': 'warning',
    'Starting soon': 'muted',
};

const STATUS_PAGE = '/seller-central-checker/estore-factory/status';
const MESSAGES_PAGE = '/seller-central-checker/estore-factory/messages';
const REPORTS_PAGE = '/seller-central-checker/estore-factory/reports';

/** A one-line message inside a card body (loading, error, nothing yet). */
const CardNote = ({ children }) => (
    <div className="esfc-pad" style={{ paddingTop: 20 }}>
        <EmptyState>{children}</EmptyState>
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
    <tr>
        <td>
            <div className="esfc-cell-title" style={{ fontWeight: 400 }}>{task.name}</div>
            {task.latestSummaryLine && (
                <div className="esfc-cell-sub esfc-clamp-2">{task.latestSummaryLine}</div>
            )}
            {task.team && <div className="esfc-cell-muted">{task.team}</div>}
        </td>
        <td><Badge tone={STATUS_TONE[status] || 'muted'}>{status}</Badge></td>
        <td className="esfc-right" style={{ whiteSpace: 'nowrap', color: '#6F7887' }}>
            {relativeTime(task.lastUpdateAt || task.updatedAt)}
        </td>
    </tr>
);

/** Every activity row is a completion, so there is one glyph rather than the mock's
 *  assortment of shapes for event types that do not exist here. */
const ActivityRow = ({ text, time }) => (
    <tr>
        <td className="esfc-mid">
            <div className="flex items-center gap-3 min-w-0">
                <span className="esfc-glyph"><span /></span>
                <span className="min-w-0 truncate">{text}</span>
            </div>
        </td>
        <td className="esfc-mid esfc-right" style={{ whiteSpace: 'nowrap', color: '#6F7887' }}>{time}</td>
    </tr>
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
        <div className="bb-con w-full flex flex-col gap-5 p-3">

            {/* Page title is in the top bar; this is just who the account is. */}
            <div className="esfc-meta">
                <span className="esfc-meta-strong">{user?.brand || 'Your Brand'}</span>
                <span className="esfc-dot" />
                <span>Managed by eStore Factory</span>
                {marketplaces.length > 0 && (
                    <>
                        <span className="esfc-dot" />
                        <span className="esfc-label">Marketplaces</span>
                        {marketplaces.map((acc, i) => {
                            const domain = MARKETPLACE_DOMAIN[acc.country] || `Amazon · ${acc.country}`;
                            const connected = Boolean(acc.spiRefreshToken);
                            return (
                                <Badge key={`${acc.country}-${acc.region}-${i}`} tone={connected ? 'success' : 'muted'}>
                                    {domain}{acc.country ? ` · ${acc.country}` : ''}
                                </Badge>
                            );
                        })}
                    </>
                )}
            </div>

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
                    valueColor="#12B76A"
                    sub="Your team is handling this"
                    href={STATUS_PAGE}
                />
                <StatCard
                    label="Waiting on you"
                    value={loading ? '-' : String(waitingOnYou.length)}
                    valueColor={waitingOnYou.length > 0 ? '#F5A524' : undefined}
                    sub={waitingOnYou.length === 0
                        ? 'Nothing needs your reply'
                        : `${waitingOnYou.length} item${waitingOnYou.length === 1 ? '' : 's'} need${waitingOnYou.length === 1 ? 's' : ''} your reply`}
                    subColor={waitingOnYou.length > 0 ? '#F5A524' : undefined}
                    // Amber only when something is actually outstanding — a permanent
                    // warning colour over a zero trains people to ignore it.
                    tone={waitingOnYou.length > 0 ? 'alert' : undefined}
                    href={STATUS_PAGE}
                />
                <StatCard
                    label="Open tickets"
                    value={String(openTickets)}
                    sub={openTickets === 0 ? 'Nothing open' : `${openTickets} conversation${openTickets === 1 ? '' : 's'} in progress`}
                    href={MESSAGES_PAGE}
                />
                <StatCard
                    label="Next report"
                    value={nextReport?.at ? formatDueLabel(nextReport.at) : '-'}
                    sub={nextReportSub}
                    href={REPORTS_PAGE}
                    title={formatDueTitle(nextReport)}
                />
            </section>

            {/* What we're working on | Your team */}
            <section className="grid grid-cols-1 lg:grid-cols-[2fr_1fr] gap-5 items-start">

                <ConCard
                    title={<>What we&rsquo;re working on</>}
                    className="bb-con-card--flat"
                    right={inProgress.length > 0 ? (
                        <Link to={STATUS_PAGE} className="esfc-link self-center">
                            View all {inProgress.length} task{inProgress.length === 1 ? '' : 's'} →
                        </Link>
                    ) : null}
                >
                    {loading && <CardNote>Loading…</CardNote>}
                    {!loading && loadError && <div className="esfc-pad" style={{ paddingTop: 20 }}><ErrorBox message={loadError} /></div>}
                    {!loading && !loadError && !linked
                        && <CardNote>No project is connected to your account yet.</CardNote>}
                    {!loading && linked && workItems.length === 0 && <CardNote>Nothing is in progress right now.</CardNote>}

                    {workItems.length > 0 && (
                        <div className="overflow-x-auto">
                            <table className="esfc-table" style={{ minWidth: 480 }}>
                                <thead>
                                    <tr>
                                        <th>Task</th>
                                        <th>Status</th>
                                        <th className="esfc-right">Updated</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {workItems.map((task) => (
                                        <WorkItemRow
                                            key={task.id}
                                            task={task}
                                            status={blockedIds.has(task.id) ? 'Waiting on you' : 'In progress'}
                                        />
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </ConCard>

                {/* Was a named account manager with a photo placeholder. Individuals
                    are never identified to a client, so this shows which teams are
                    actually engaged on the account instead — real, and useful in a way
                    a single name was not. */}
                <ConCard title="Your team" bodyClassName="esfc-pad flex flex-col gap-4">
                    {teams.length === 0 ? (
                        <span className="text-[0.875rem]" style={{ color: '#6F7887' }}>
                            {loading ? 'Loading…' : 'No work is assigned right now.'}
                        </span>
                    ) : (
                        <div className="flex flex-col gap-2.5">
                            <span className="text-[0.875rem]" style={{ color: '#9AA4B2' }}>
                                {teams.length} team{teams.length === 1 ? '' : 's'} working on your account
                            </span>
                            <div className="flex flex-wrap gap-2">
                                {teams.map((team) => (
                                    <Badge key={team} tone="muted">{team}</Badge>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="flex flex-col gap-2">
                        <Link to={STATUS_PAGE} className="bb-btn-primary w-full no-underline">
                            {waitingOnYou.length > 0
                                ? `Respond to ${waitingOnYou.length} item${waitingOnYou.length === 1 ? '' : 's'}`
                                : 'See what we\u2019re working on'}
                        </Link>
                        <span className="text-center text-[0.8125rem]" style={{ color: '#6F7887' }}>
                            {board?.syncedAt ? `Updated ${relativeTime(board.syncedAt)}` : 'Updated daily'}
                        </span>
                    </div>
                </ConCard>
            </section>

            {/* Recent activity */}
            {/* Real completions from the nightly sync. The mock's version quoted
                staff by first name ("<name> replied to your question…"); this names
                only the work. */}
            <ConCard
                title="Recent activity"
                className="bb-con-card--flat"
                right={completed.length > activity.length ? (
                    <Link to={STATUS_PAGE} className="esfc-link self-center">
                        See all {completed.length} completed →
                    </Link>
                ) : null}
            >
                {activity.length === 0 ? (
                    <CardNote>{loading ? 'Loading…' : 'Nothing completed in the last 30 days.'}</CardNote>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="esfc-table" style={{ minWidth: 420 }}>
                            <thead>
                                <tr>
                                    <th>Activity</th>
                                    <th className="esfc-right">When</th>
                                </tr>
                            </thead>
                            <tbody>
                                {activity.map((item, i) => <ActivityRow key={`${item.text}-${i}`} {...item} />)}
                            </tbody>
                        </table>
                    </div>
                )}
            </ConCard>

            {/* One thing worth looking at — the top unaddressed audit finding, with
                the figure the Dashboard already reports. Hidden entirely when the team
                has everything covered, rather than padded with a filler suggestion. */}
            {topFinding && (
                <ConCard
                    title="One thing worth looking at"
                    subtitle="From your account data · Nobody is working on this yet"
                    bodyClassName="esfc-pad"
                >
                    <div className="flex flex-col md:flex-row items-start gap-6 md:gap-12">
                        <div className="flex-1 flex flex-col gap-2 min-w-0">
                            <span className="text-[1.0625rem] font-semibold" style={{ color: '#F8FAFC' }}>
                                {topFinding.name}
                            </span>
                            {topFinding.action && (
                                <p className="m-0 text-[0.875rem] leading-[1.6]" style={{ color: '#D5DAE1' }}>
                                    {topFinding.action}
                                </p>
                            )}
                        </div>
                        {topFinding.amount > 0 && (
                            <div className="flex-none flex flex-col gap-3 items-start min-w-[171px]">
                                <div className="flex flex-col gap-1">
                                    <span className="esfc-stat-label">Estimated upside</span>
                                    <span className="esfc-stat-value" style={{ fontSize: '1.75rem' }}>
                                        {money(topFinding.amount, topFinding.currencyCode)}
                                    </span>
                                </div>
                                <Link to={STATUS_PAGE} className="bb-btn-gray inline-flex items-center px-4 py-2 text-[0.875rem] no-underline">
                                    Discuss this
                                </Link>
                            </div>
                        )}
                    </div>
                </ConCard>
            )}

        </div>
    );
};

export default ClientDashboard;
