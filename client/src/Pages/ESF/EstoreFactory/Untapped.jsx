import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axiosInstance from '../../../config/axios.config.js';
import { Badge, ConCard, EmptyState, ErrorBox, LoadingBlock } from '../../Admin/bbConsole.jsx';
import '../../Admin/bbConsole.css';
import './esfClientCards.css';

/**
 * Estore Factory > Untapped — upside the agency has spotted but nobody has started.
 *
 * Real data since this replaced the mock. The agency writes each opportunity as a
 * subtask under "Within Amazon" or "Off Amazon" in the Zoho tasklist "Untapped", with
 * the money and the explanation in its description; the nightly sync parses those and
 * this page renders them. So the page is only ever as current as the last sync, which
 * is why the header says when that was — on something refreshed once a day, "empty"
 * and "broken" look identical without it.
 *
 * ── NOTHING ON THIS PAGE IS INVENTED ANY MORE ──
 * It used to open with a hardcoded "$14,450/mo" over a hand-computed six-segment bar,
 * none of which came from anywhere. The total is now summed server-side from the same
 * rows the cards render, so the headline and the cards cannot disagree. The old "show 3
 * more opportunities" table is gone entirely: Zoho has no notion of a lesser
 * opportunity, so it could only ever have stayed empty or gone back to being fiction.
 *
 * "Discuss this" books time on the existing consultation link rather than posting
 * anywhere — a conversation about scoping work is a conversation, and we already have
 * a calendar for it. It is the only action on a card: the mock's "Not interested" is
 * gone, because dismissing an opportunity that nothing records is a button that lies,
 * and one the client would have to press again after every refresh.
 */

/** Longest first, so the bar reads big-to-small like the cards do. */
const BAR_COLORS = ['#E5484D', '#8992d4', '#6F7887', '#4A5363', '#4A5363', '#4A5363'];

/**
 * Where "Discuss this" goes.
 *
 * It used to open /seller-central-checker/consultation, which books the SellerQI support
 * calendar — so an eStore Factory client clicking the only action on an opportunity booked
 * thirty minutes with the wrong company. The reasoning for a booking was sound (the header
 * below still argues it); the destination was not, and no agency calendar exists anywhere
 * in the codebase to point it at.
 *
 * Raising a ticket reaches the people who would actually scope the work: it lands in the
 * shared ESF inbox the same as any other message, and the thread sits alongside the rest of
 * their history rather than in a calendar invite nobody else can see.
 */
const MESSAGES_PATH = '/seller-central-checker/estore-factory/messages';

const SECTIONS = {
    within: {
        heading: 'Within Amazon',
        blurb: 'Upside available on the marketplace itself, using tools your account already has.',
        eyebrow: 'From your account data',
    },
    off: {
        heading: 'Off Amazon',
        blurb: 'Ways to bring demand in from outside the marketplace and point it at your listings.',
        eyebrow: 'Noted by your team',
    },
};

const money = (amount, currencyCode = 'USD') => {
    try {
        return new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency: currencyCode || 'USD',
            maximumFractionDigits: 0,
        }).format(amount);
    } catch {
        // An unrecognised currency code must not blank the figure.
        return `${Math.round(amount).toLocaleString('en-US')}`;
    }
};

/** `month` -> `/mo`. Null for a one-off, which reads as a plain figure. */
const periodSuffix = (period) => {
    if (!period || period === 'once') return null;
    return { month: '/mo', year: '/yr', week: '/wk' }[period] || `/${period}`;
};

const relativeTime = (value) => {
    if (!value) return '-';
    const then = new Date(value);
    if (Number.isNaN(then.getTime())) return '-';
    const mins = Math.round((Date.now() - then.getTime()) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    const days = Math.round(hours / 24);
    if (days === 1) return 'Yesterday';
    if (days < 7) return `${days} days ago`;
    return then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

/** One opportunity as a table row: what it is, what the agency wrote, the figure, the action. */
const OpportunityRow = ({ opp, eyebrow, onDiscuss }) => {
    const suffix = periodSuffix(opp.period);
    return (
        <tr>
            <td style={{ minWidth: 200, maxWidth: 280 }}>
                <div className="mb-1.5"><Badge tone="muted">{eyebrow}</Badge></div>
                <div className="esfc-cell-title">{opp.title}</div>
            </td>
            {/* A row with no figure still earns its place. The agency wrote the
                explanation; only the price line failed to parse, and showing the
                words without a number beats dropping the opportunity entirely. */}
            <td style={{ whiteSpace: 'nowrap' }}>
                {opp.amount !== null ? (
                    <>
                        <div className="esfc-cell-title esfc-num" style={{ fontSize: '1rem' }}>
                            {money(opp.amount, opp.currencyCode)}
                            {suffix && <span className="text-[0.8125rem]" style={{ color: '#9AA4B2', fontWeight: 400 }}>{suffix}</span>}
                        </div>
                        {opp.amountLabel && <div className="esfc-cell-muted">{opp.amountLabel}</div>}
                    </>
                ) : (
                    <span style={{ color: '#6F7887' }}>-</span>
                )}
            </td>
            <td style={{ minWidth: 260 }}>
                <p className="m-0 whitespace-pre-wrap leading-[1.6]" style={{ color: '#D5DAE1' }}>{opp.body}</p>
            </td>
            <td className="esfc-right" style={{ whiteSpace: 'nowrap' }}>
                <button
                    type="button"
                    onClick={() => onDiscuss(opp)}
                    className="bb-btn-gray px-3.5 py-1.5 text-[0.8125rem] cursor-pointer"
                >
                    Discuss this
                </button>
            </td>
        </tr>
    );
};

const OpportunitySection = ({ section, items, currencyCode, loading, error, linked, onDiscuss }) => {
    const meta = SECTIONS[section];
    return (
        <ConCard title={meta.heading} subtitle={meta.blurb} className="bb-con-card--flat">
            {loading ? (
                <LoadingBlock label="Loading your opportunities…" />
            ) : error ? (
                <div className="esfc-pad" style={{ paddingTop: 20 }}><ErrorBox message={error} /></div>
            ) : !linked ? (
                <div className="esfc-pad" style={{ paddingTop: 20 }}>
                    <EmptyState>
                        No Zoho project is connected to your account yet — your account manager connects one from the portal.
                    </EmptyState>
                </div>
            ) : items.length === 0 ? (
                <div className="esfc-pad" style={{ paddingTop: 20 }}>
                    <EmptyState>Nothing here yet. Your team adds opportunities as they spot them.</EmptyState>
                </div>
            ) : (
                <div className="overflow-x-auto">
                    <table className="esfc-table" style={{ minWidth: 720 }}>
                        <thead>
                            <tr>
                                <th>Opportunity</th>
                                <th>Estimated value</th>
                                <th>Details</th>
                                <th style={{ width: 120 }} />
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((o) => (
                                <OpportunityRow
                                    key={o.id}
                                    opp={{ ...o, currencyCode }}
                                    eyebrow={meta.eyebrow}
                                    onDiscuss={onDiscuss}
                                />
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </ConCard>
    );
};

const Untapped = () => {
    const navigate = useNavigate();
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');

    const load = useCallback(async () => {
        try {
            setLoading(true);
            setLoadError('');
            const res = await axiosInstance.get('/api/pagewise/esf/untapped');
            setData(res.data?.data || null);
        } catch (err) {
            setLoadError(err.response?.data?.message || 'Could not load your untapped opportunities');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    const within = data?.within || [];
    const off = data?.off || [];
    const all = [...within, ...off];
    const currencyCode = data?.currencyCode || 'USD';
    const total = data?.totalAmount || 0;

    /**
     * The bar, built from the opportunities themselves.
     *
     * Only those with a figure can have a width, and a total of zero means no bar at
     * all rather than a division by zero — which is what a page full of unparsed
     * descriptions would otherwise produce.
     */
    const priced = all.filter((o) => o.amount > 0).sort((a, b) => b.amount - a.amount);
    const segments = total > 0
        ? priced.slice(0, BAR_COLORS.length).map((o, i) => ({
            id: o.id,
            label: o.title,
            amount: o.amount,
            color: BAR_COLORS[i],
            width: (o.amount / total) * 100,
        }))
        : [];

    // One period for the headline. They are in practice all monthly; if they ever are
    // not, showing no suffix is better than asserting the wrong one.
    const periods = new Set(priced.map((o) => o.period).filter(Boolean));
    const heroSuffix = periods.size === 1 ? periodSuffix([...periods][0]) : null;

    /**
     * Start a conversation about one opportunity.
     *
     * Pre-filled rather than dropping the client into an empty composer: they clicked a
     * specific card, and making them retype what it said is how a two-click action becomes a
     * thing nobody bothers with. The agency's own wording is quoted back so the thread is
     * unambiguous about which opportunity it is.
     *
     * Navigates regardless of the outcome. On success the thread is already there; on failure
     * the Messages page is still where they would go to ask, and its composer carries the
     * error handling this page has no business duplicating.
     */
    const discuss = useCallback(async (opp) => {
        try {
            const form = new FormData();
            form.append('subject', `About: ${opp.title}`);
            form.append('body', `I would like to discuss this opportunity.\n\n${opp.title}\n${opp.body || ''}`.trim());
            await axiosInstance.post('/api/pagewise/esf/messages', form);
        } catch {
            // Deliberately quiet — see above.
        }
        navigate(MESSAGES_PATH);
    }, [navigate]);

    return (
        <div className="bb-con w-full flex flex-col gap-5 p-3">

            <p className="m-0 text-[0.875rem] leading-[1.6]" style={{ color: '#9AA4B2' }}>
                Upside that is available on your account but not being worked on yet. Nothing here is urgent, and nothing here is behind.
                {data?.syncedAt && (
                    <span style={{ color: '#6F7887' }}> Updated {relativeTime(data.syncedAt)}.</span>
                )}
            </p>

            {/* Hidden until there is something true to put in it. */}
            {!loading && !loadError && total > 0 && (
                <section className="bb-con-card flex flex-col md:flex-row md:items-end gap-6 md:gap-12" style={{ padding: '18px 20px 18px' }}>
                    <div className="flex-none flex flex-col gap-2.5">
                        <span className="esfc-stat-label">Identified upside</span>
                        <span className="esfc-stat-value">
                            {money(total, currencyCode)}
                            {heroSuffix && <span className="text-[1rem]" style={{ color: '#9AA4B2', fontWeight: 500 }}>{heroSuffix}</span>}
                        </span>
                        <span className="esfc-stat-sub">
                            Across {all.length} opportunit{all.length === 1 ? 'y' : 'ies'}
                        </span>
                    </div>
                    <div className="flex-1 min-w-0 flex flex-col gap-3 pb-1">
                        <div className="esfc-bar">
                            {segments.map((s) => (
                                <span key={s.id} style={{ width: `${s.width}%`, background: s.color }} />
                            ))}
                        </div>
                        <div className="esfc-legend">
                            {segments.map((s) => (
                                <span key={s.id} className="esfc-legend-item">
                                    <i style={{ background: s.color }} />
                                    <span className="truncate max-w-[198px]">{s.label}</span>
                                    <span style={{ color: '#6F7887' }}>{money(s.amount, currencyCode)}</span>
                                </span>
                            ))}
                        </div>
                    </div>
                </section>
            )}

            <OpportunitySection
                section="within"
                items={within}
                currencyCode={currencyCode}
                loading={loading}
                error={loadError}
                linked={Boolean(data?.linked)}
                onDiscuss={discuss}
            />

            <OpportunitySection
                section="off"
                items={off}
                currencyCode={currencyCode}
                loading={loading}
                error={loadError}
                linked={Boolean(data?.linked)}
                onDiscuss={discuss}
            />

        </div>
    );
};

export default Untapped;
