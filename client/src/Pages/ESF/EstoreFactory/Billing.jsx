import { useCallback, useEffect, useState } from 'react';
import axiosInstance from '../../../config/axios.config.js';
import { Badge, ConCard, EmptyState, ErrorBox } from '../../Admin/bbConsole.jsx';
import '../../Admin/bbConsole.css';
import './esfClientCards.css';

/**
 * Estore Factory > Billing — the client's real invoices and the card we bill.
 *
 * Reads GET /api/pagewise/esf/billing, which serves the nightly Zoho Billing sync
 * (server/Services/Zoho/ZohoBillingSync.js) — never Zoho directly, so the page is a
 * database read and survives Zoho being slow.
 *
 * Shows the plan's renewal state as well as invoices: an active plan shows when it
 * next charges, a cancelled one says so plainly along with what it is paid up to.
 * A client is entitled to see that rather than infer it from invoices quietly
 * stopping. No pricing or term history is sent — only what answers "am I still on
 * this, and when am I next billed".
 *
 * ONE THING THE MOCK SHOWED THAT REAL DATA CANNOT SUPPORT, removed rather than
 * faked:
 *   - a card BRAND ("VISA"). Zoho exposes no network/brand for a saved card on this
 *     account — `funding` comes back empty — so the badge shows the last four only.
 *
 * Invoice PDFs ARE available — Zoho renders them from the same invoices.READ scope
 * via ?accept=pdf, so each row downloads the real document.
 */
const STATUS_TONE = { Paid: 'success', Due: 'warning' };

/**
 * How a plan's state reads to the client.
 *
 * Zoho's own vocabulary is live/cancelled/expired/paused; only "cancelled" is a word
 * a client would use unprompted, so the rest are relabelled. A cancelled or expired
 * plan is shown in amber rather than red — it is a fact to notice, not an error.
 */
const PLAN_STATUS = {
    live: { label: 'Active', tone: 'success' },
    cancelled: { label: 'Cancelled', tone: 'warning' },
    expired: { label: 'Ended', tone: 'warning' },
    paused: { label: 'Paused', tone: 'muted' },
};
const planStatusOf = (status) => PLAN_STATUS[status]
    || { label: status || 'Unknown', tone: 'muted' };

const money = (amount, currencyCode = 'USD') => {
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency: currencyCode || 'USD' }).format(amount);
    } catch {
        return `${Number(amount).toFixed(2)}`;
    }
};

const shortDate = (value) => {
    if (!value) return '-';
    const d = new Date(value);
    return Number.isNaN(d.getTime())
        ? '-'
        : d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
};

/** "11 / 2030", and flagged once the card is actually past it. */
const expiry = (month, year) => {
    if (!month || !year) return null;
    const expired = new Date(year, month, 0) < new Date();
    return { label: `${String(month).padStart(2, '0')} / ${year}`, expired };
};

const Billing = () => {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');

    const load = useCallback(async () => {
        try {
            const res = await axiosInstance.get('/api/pagewise/esf/billing');
            setData(res.data?.data || null);
        } catch (err) {
            setLoadError(err.response?.data?.message || 'Could not load your billing');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    const [downloading, setDownloading] = useState(null);
    const [downloadError, setDownloadError] = useState('');

    /**
     * Fetched through axios rather than a plain <a href>, because the endpoint is
     * cookie-authenticated and a bare link would not reliably carry credentials
     * cross-origin. The blob is handed to a throwaway anchor, then revoked.
     */
    const download = useCallback(async (invoiceNumber) => {
        setDownloading(invoiceNumber);
        setDownloadError('');
        try {
            const res = await axiosInstance.get(
                `/api/pagewise/esf/billing/invoices/${encodeURIComponent(invoiceNumber)}/pdf`,
                { responseType: 'blob' }
            );

            const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = `${invoiceNumber}.pdf`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.URL.revokeObjectURL(url);
        } catch {
            setDownloadError(`Could not download ${invoiceNumber}. Please try again.`);
        } finally {
            setDownloading(null);
        }
    }, []);

    const linked = Boolean(data?.linked);
    const invoices = data?.invoices || [];
    const card = data?.card || null;
    const billedTo = data?.billedTo || null;
    const cardExpiry = card ? expiry(card.expiryMonth, card.expiryYear) : null;
    const plan = data?.plan || null;

    return (
    <div className="bb-con w-full flex flex-col gap-5 p-3">

        <p className="m-0 text-[0.875rem]" style={{ color: '#9AA4B2' }}>
            Your invoices and the card we bill. Anything about your plan itself goes through your account manager.
        </p>

        <ConCard title="Payment method" bodyClassName="esfc-pad">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start">
                <div className="flex items-center gap-3">
                    {card ? (
                        <>
                            {/* No brand badge: Zoho exposes no card network for this
                                account, and guessing one on a real payment method is a
                                claim the client cannot check. */}
                            <span className="esfc-cardchip">CARD</span>
                            <div className="flex flex-col gap-1">
                                <span className="text-[0.875rem] font-semibold esfc-num" style={{ color: '#F8FAFC' }}>
                                    •••• •••• •••• {card.lastFour}
                                </span>
                                {cardExpiry && (
                                    <span className="text-[0.8125rem]" style={{ color: cardExpiry.expired ? '#F5A524' : '#9AA4B2' }}>
                                        {cardExpiry.expired ? 'Expired ' : 'Expires '}{cardExpiry.label}
                                    </span>
                                )}
                            </div>
                        </>
                    ) : (
                        <span className="text-[0.875rem]" style={{ color: '#6F7887' }}>
                            {loading ? 'Loading…' : 'No card on file.'}
                        </span>
                    )}
                </div>

                <div className="flex flex-col gap-1">
                    <span className="esfc-label">Billed to</span>
                    {billedTo ? (
                        <>
                            <span className="text-[0.875rem]" style={{ color: '#F8FAFC' }}>{billedTo.companyName || '-'}</span>
                            {billedTo.address && (
                                <span className="text-[0.8125rem] leading-[1.55]" style={{ color: '#9AA4B2' }}>
                                    {[billedTo.address.street, billedTo.address.street2].filter(Boolean).join(', ')}
                                    <br />
                                    {[billedTo.address.city, billedTo.address.state, billedTo.address.zip].filter(Boolean).join(', ')}
                                </span>
                            )}
                        </>
                    ) : (
                        <span className="text-[0.875rem]" style={{ color: '#6F7887' }}>{loading ? 'Loading…' : '-'}</span>
                    )}
                </div>

                <div className="flex flex-col gap-1">
                    <span className="esfc-label">Plan</span>
                    {plan ? (
                        <>
                            <span className="flex items-center gap-2 flex-wrap">
                                {plan.name && (
                                    <span className="text-[0.875rem]" style={{ color: '#F8FAFC' }}>{plan.name}</span>
                                )}
                                <Badge tone={planStatusOf(plan.status).tone}>{planStatusOf(plan.status).label}</Badge>
                            </span>
                            {/* An active plan gets its next charge date. A cancelled one
                                gets the date it was cancelled AND what it is paid up to —
                                "cancelled" alone leaves a client wondering whether they
                                still have cover. */}
                            <span className="text-[0.8125rem] leading-[1.55]" style={{ color: '#9AA4B2' }}>
                                {plan.renewsOn && !plan.ended
                                    ? `Renews ${shortDate(plan.renewsOn)}`
                                    : plan.cancelledOn
                                        ? `Cancelled ${shortDate(plan.cancelledOn)}`
                                        : 'No renewal scheduled'}
                                {plan.ended && plan.coveredUntil && (
                                    <>
                                        <br />
                                        Covered until {shortDate(plan.coveredUntil)}
                                    </>
                                )}
                            </span>
                        </>
                    ) : (
                        <span className="text-[0.875rem]" style={{ color: '#6F7887' }}>
                            {loading ? 'Loading…' : 'No plan on file.'}
                        </span>
                    )}
                    {data?.outstanding > 0 && (
                        <span className="text-[0.8125rem] font-semibold pt-1" style={{ color: '#F5A524' }}>
                            {money(data.outstanding, data.currencyCode)} outstanding
                        </span>
                    )}
                </div>
            </div>

            {/* Prose, not a button: there is no payment portal wired up, and a dead
                "Update payment method" link is worse than naming who can change it. */}
            <p className="m-0 mt-5 pt-4 text-[0.8125rem]" style={{ color: '#6F7887', borderTop: '1px dashed #3A4352' }}>
                To change the card we bill or your plan, message your account manager.
            </p>
        </ConCard>

        <ConCard
            title="Invoice history"
            subtitle={loading ? 'Loading…' : `${invoices.length} invoice${invoices.length === 1 ? '' : 's'}`}
            className="bb-con-card--flat"
            right={data?.syncedAt ? (
                <span className="text-[0.8125rem] self-center" style={{ color: '#6F7887' }}>
                    Updated {shortDate(data.syncedAt)}
                </span>
            ) : null}
        >
            {(loadError || downloadError || (!loading && !loadError && !linked) || (linked && invoices.length === 0)) && (
                <div className="esfc-pad flex flex-col gap-3" style={{ paddingTop: 20 }}>
                    {loadError && <ErrorBox message={loadError} />}
                    {downloadError && <ErrorBox message={downloadError} />}

                    {!loading && !loadError && !linked && (
                        <EmptyState>No billing account is connected yet. Your account manager can set this up.</EmptyState>
                    )}

                    {linked && invoices.length === 0 && (
                        <EmptyState>No invoices yet.</EmptyState>
                    )}
                </div>
            )}

            {invoices.length > 0 && (
                <div className="overflow-x-auto">
                    <table className="esfc-table" style={{ minWidth: 640 }}>
                        <thead>
                            <tr>
                                <th>Invoice</th>
                                <th>Date</th>
                                <th>Description</th>
                                <th className="esfc-right">Amount</th>
                                <th>Status</th>
                                <th style={{ width: 56 }} />
                            </tr>
                        </thead>
                        <tbody>
                            {invoices.map((inv) => {
                                // Driven by the BALANCE, not Zoho's status string: that can
                                // read "sent" for something still owed, which tells a client
                                // nothing about whether they need to pay it.
                                const label = inv.paid ? 'Paid' : 'Due';
                                return (
                                    <tr key={inv.number}>
                                        <td className="esfc-mid esfc-num">{inv.number}</td>
                                        <td className="esfc-mid" style={{ whiteSpace: 'nowrap', color: '#D5DAE1' }}>{shortDate(inv.date)}</td>
                                        <td className="esfc-mid" style={{ maxWidth: 320 }}>
                                            <div className="truncate" title={inv.description || ''}>{inv.description || '-'}</div>
                                        </td>
                                        <td className="esfc-mid esfc-right esfc-num">{money(inv.total, inv.currencyCode)}</td>
                                        <td className="esfc-mid"><Badge tone={STATUS_TONE[label]}>{label}</Badge></td>
                                        <td className="esfc-mid esfc-right">
                                            <button
                                                type="button"
                                                onClick={() => download(inv.number)}
                                                disabled={downloading === inv.number}
                                                title={`Download ${inv.number}`}
                                                aria-label={`Download invoice ${inv.number}`}
                                                className="bb-icon-btn"
                                                style={downloading === inv.number ? { cursor: 'wait' } : undefined}
                                            >
                                                {downloading === inv.number ? '…' : '↓'}
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </ConCard>

    </div>
    );
};

export default Billing;
