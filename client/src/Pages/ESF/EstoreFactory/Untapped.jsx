import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axiosInstance from '../../../config/axios.config.js';
import { PALETTE, dividerStyle } from '../../../Components/ESF/estoreFactoryTheme.js';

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
const BAR_COLORS = [PALETTE.accent, '#8992d4', '#6F7887', '#3A4352', '#3A4352', '#3A4352'];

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

const SectionEmpty = ({ children }) => (
    <div className="py-8 text-center text-[0.8125rem]" style={{ color: PALETTE.textMuted }}>{children}</div>
);

const CardShell = ({ children, background, borderColor }) => (
    <div
        className="rounded-[10px] flex flex-col gap-4 transition-all"
        style={{ background, border: `1px solid ${borderColor}`, padding: '19.8px 19.8px 16.2px' }}
        onMouseEnter={(e) => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 10px 30px rgba(0,0,0,.35)'; e.currentTarget.style.borderColor = PALETTE.borderHover; }}
        onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = 'none'; e.currentTarget.style.borderColor = borderColor; }}
    >
        {children}
    </div>
);

const OpportunityCard = ({ opp, eyebrow, raised, onDiscuss }) => {
    const background = raised ? PALETTE.surfaceRaised : PALETTE.surface;
    const borderColor = raised ? PALETTE.borderRaised : PALETTE.border;
    const suffix = periodSuffix(opp.period);

    return (
        <CardShell background={background} borderColor={borderColor}>
            <div className="flex-1 min-h-0 flex flex-col gap-3.5">
                <span className="self-start text-[0.6563rem]" style={{ color: PALETTE.textFaint }}>{eyebrow}</span>
                <span className="text-[1.0313rem] font-semibold leading-[1.35] tracking-[-0.01em]" style={{ color: PALETTE.textPrimary }}>{opp.title}</span>

                {/*
                    A card with no figure still earns its place. The agency wrote the
                    explanation; only the price line failed to parse, and showing the
                    words without a number beats dropping the opportunity entirely.
                */}
                {opp.amount !== null && (
                    <div className="flex flex-col gap-1">
                        <span className="text-[1.9375rem] font-semibold tracking-[-0.025em] leading-none" style={{ color: '#FFFFFF' }}>
                            {money(opp.amount, opp.currencyCode)}
                            {suffix && <span className="text-[0.9375rem] font-medium" style={{ color: PALETTE.textSecondary }}>{suffix}</span>}
                        </span>
                        {opp.amountLabel && (
                            <span className="text-[0.7188rem]" style={{ color: PALETTE.textMuted }}>{opp.amountLabel}</span>
                        )}
                    </div>
                )}

                <p className="m-0 text-[0.8125rem] leading-[1.65] whitespace-pre-wrap" style={{ color: PALETTE.textTertiary }}>{opp.body}</p>
            </div>

            <div className="flex items-center gap-4 pt-3.5" style={dividerStyle()}>
                <button
                    type="button"
                    onClick={() => onDiscuss(opp)}
                    className="text-[0.7813rem] font-medium px-4 py-[8.1px] rounded-lg"
                    style={{ color: PALETTE.textBody, border: `1px solid ${PALETTE.borderHover}` }}
                >
                    Discuss this
                </button>
            </div>
        </CardShell>
    );
};

const OpportunitySection = ({ section, items, currencyCode, loading, error, linked, onDiscuss }) => {
    const meta = SECTIONS[section];
    return (
        <section className="flex flex-col gap-4">
            <div className="flex flex-col gap-[4.5px]">
                <h2 className="m-0 text-base font-bold tracking-[-0.01em]">{meta.heading}</h2>
                <span className="text-[0.7813rem]" style={{ color: PALETTE.textMuted }}>{meta.blurb}</span>
            </div>

            {loading ? (
                <SectionEmpty>Loading your opportunities…</SectionEmpty>
            ) : error ? (
                <SectionEmpty>{error}</SectionEmpty>
            ) : !linked ? (
                <SectionEmpty>
                    No Zoho project is connected to your account yet — your account manager connects one from the portal.
                </SectionEmpty>
            ) : items.length === 0 ? (
                <SectionEmpty>Nothing here yet. Your team adds opportunities as they spot them.</SectionEmpty>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-[16.2px] items-stretch">
                    {items.map((o) => (
                        <OpportunityCard
                            key={o.id}
                            opp={{ ...o, currencyCode }}
                            eyebrow={meta.eyebrow}
                            raised={section === 'off'}
                            onDiscuss={onDiscuss}
                        />
                    ))}
                </div>
            )}
        </section>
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
        <div className="flex w-full flex-1 flex-col" style={{ background: PALETTE.bg, color: PALETTE.textPrimary, fontFamily: "Inter, Helvetica, sans-serif" }}>
            <div className="w-full max-w-[1053px] mx-auto flex flex-col gap-[30.6px] px-4 sm:px-8 md:px-10 py-9 md:py-11">

                <header className="flex flex-col gap-2">
                    <h1 className="m-0 text-[1.8125rem] font-semibold tracking-[-0.02em]">Untapped</h1>
                    <p className="m-0 text-[0.8438rem] leading-[1.6] max-w-[648px]" style={{ color: PALETTE.textSecondary }}>
                        Upside that is available on your account but not being worked on yet. Nothing here is urgent, and nothing here is behind.
                        {data?.syncedAt && (
                            <span style={{ color: PALETTE.textMuted }}> Updated {relativeTime(data.syncedAt)}.</span>
                        )}
                    </p>
                </header>

                {/* Hidden until there is something true to put in it. */}
                {!loading && !loadError && total > 0 && (
                    <section
                        className="rounded-[10px] flex flex-col md:flex-row md:items-end gap-[46.8px]"
                        style={{ background: `radial-gradient(120% 180% at 0% 0%, rgba(229, 72, 77,.08) 0%, rgba(14, 17, 22,0) 55%), ${PALETTE.surface}`, border: `1px solid ${PALETTE.borderHover}`, padding: '23.4px 25.2px 21.6px' }}
                    >
                        <div className="flex-none flex flex-col gap-[6.3px]">
                            <span className="text-[0.7188rem] tracking-[.06em]" style={{ color: PALETTE.textMuted }}>IDENTIFIED UPSIDE</span>
                            <span className="text-[2.875rem] font-semibold tracking-[-0.03em] leading-none tabular-nums" style={{ color: '#FFFFFF' }}>
                                {money(total, currencyCode)}
                                {heroSuffix && <span className="text-[1.0625rem] font-medium" style={{ color: PALETTE.textSecondary }}>{heroSuffix}</span>}
                            </span>
                            <span className="text-[0.7813rem]" style={{ color: PALETTE.textSecondary }}>
                                Across {all.length} opportunit{all.length === 1 ? 'y' : 'ies'}
                            </span>
                        </div>
                        <div className="flex-1 flex flex-col gap-3 pb-1">
                            <div className="flex gap-[2.7px] h-2 rounded-full overflow-hidden">
                                {segments.map((s) => (
                                    <span key={s.id} style={{ width: `${s.width}%`, background: s.color, borderRadius: 99 }} />
                                ))}
                            </div>
                            <div className="flex flex-wrap gap-x-[19.8px] gap-y-2">
                                {segments.map((s) => (
                                    <span key={s.id} className="flex items-center gap-[6.3px] text-xs" style={{ color: PALETTE.textTertiary }}>
                                        <span className="w-[6.3px] h-[6.3px] rounded-[1.8px] shrink-0" style={{ background: s.color }} />
                                        <span className="truncate max-w-[198px]">{s.label}</span>
                                        <span style={{ color: PALETTE.textMuted }}>{money(s.amount, currencyCode)}</span>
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
        </div>
    );
};

export default Untapped;
