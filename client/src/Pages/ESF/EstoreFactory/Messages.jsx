import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { Search, Send, Check, CheckCheck, Clock, Paperclip, ChevronDown, ArrowLeft } from 'lucide-react';
import axiosInstance from '../../../config/axios.config.js';
import downloadFile from '../../../utils/downloadFile.js';
import { PALETTE } from '../../../Components/ESF/estoreFactoryTheme.js';
import AttachmentPicker from '../../../Components/ESF/AttachmentPicker.jsx';
import useAutoGrow from '../../../Components/ESF/useAutoGrow.js';
import useConversationPolling from '../../../Components/ESF/useConversationPolling.js';
import useConversationScroll from '../../../Components/ESF/useConversationScroll.js';
import { Badge, ConCard, ErrorBox, LoadingBlock, EmptyState } from '../../Admin/bbConsole.jsx';
import './Messages.css';

/**
 * Estore Factory > Messages — the client's own conversations.
 *
 * Real email, not the mock this replaced. A client emails the shared ESF inbox and the
 * exchange appears here; replying from this page joins the same Gmail thread, so their
 * own mail client and this page show the same conversation.
 *
 * ── NO INDIVIDUAL IS EVER NAMED ──
 * Replies are attributed to "eStore Factory", never to the staff member who wrote them —
 * the same rule the Status page applies through redactNames. It is enforced by the API
 * (server/Services/Email/messagePresenter.js), not here.
 *
 * ── AND THE CLIENT SEES THEIR OWN WORDS REDACTED TOO ──
 * A body they wrote comes back with contact details removed, because ONE redacted copy
 * is stored and served to both sides. Keeping a second, raw copy for the client would
 * re-create exactly the unredacted field the design removed. It can look odd to see
 * your own phone number as "[phone]", so the page says why rather than leaving them to
 * wonder whether something went wrong.
 *
 * Laid out like the staff inbox (client/src/Pages/ESF/EsfMessages.jsx) so the two
 * surfaces behave the same way, in this section's own palette. The borrowing is
 * structural, not visual.
 *
 * ── ONE DELIBERATE DIVERGENCE FROM THE STAFF LIST ──
 * A staff row is avatar + CLIENT NAME over subject, because each row is a different
 * client and the name is what tells them apart. Here every conversation is with the
 * same counterparty, so a name line would read "eStore Factory" on every row and carry
 * no information. The subject takes the name slot instead, and the avatar is keyed on
 * the subject for the same reason — the conversation, not the correspondent, is what
 * distinguishes one row from another on this side.
 *
 * The Overview card's open-conversation count used to be exported from here and
 * computed over the mock array. It now comes from the dashboard API as
 * `openMessageCount`, so that card and this page cannot disagree by counting
 * differently.
 */

/** Badge tone per conversation status (Bid Bison pills). */
const STATUS_TONE = {
    'Awaiting your reply': 'warning',
    Open: 'success',
    Resolved: 'muted',
};

const listTime = (value) => {
    if (!value) return '';
    const then = new Date(value);
    if (Number.isNaN(then.getTime())) return '';
    const days = Math.floor((Date.now() - then.getTime()) / 86400000);
    if (days === 0) return then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    if (days === 1) return 'Yesterday';
    if (days < 7) return then.toLocaleDateString('en-US', { weekday: 'short' });
    return then.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
};

const bubbleTime = (value) => {
    const then = new Date(value);
    return Number.isNaN(then.getTime())
        ? ''
        : then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
};

const dayLabel = (value) => {
    const then = new Date(value);
    if (Number.isNaN(then.getTime())) return '';
    const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOfDay(new Date()) - startOfDay(then)) / 86400000);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return then.toLocaleDateString('en-US', { weekday: 'long' });
    return then.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' });
};

/**
 * The status of a message the CLIENT sent.
 *
 * They had none before: their own messages showed a time and nothing else, so there was
 * no difference on screen between sent, delivered and read. Only their own side gets
 * one — a tick on the agency's message would be telling them whether they themselves
 * had read it.
 */
const ClientReceipt = ({ seen, pending = false }) => {
    /**
     * Real icons rather than the "✓✓" / "🕐" text this used to render. Emoji tick marks
     * pick up the platform's own font, so they sat on a different baseline from the
     * timestamp beside them and rendered at a different weight on Windows — the staff
     * inbox has used lucide icons since it was laid out as a chat client, and the two
     * surfaces showing the same state in two different alphabets is the tell that only
     * one of them was ever finished.
     */
    if (pending) {
        return <Clock className="h-3.5 w-3.5 shrink-0" style={{ color: PALETTE.textMuted }} aria-label="Sending" />;
    }
    if (seen === null || seen === undefined) return null;
    // Two ticks once the team has opened the conversation. A single tick is not proof
    // they have not — it is the absence of evidence either way.
    return seen ? (
        <CheckCheck className="h-3.5 w-3.5 shrink-0" style={{ color: PALETTE.accentLight }} aria-label="Seen by your team" />
    ) : (
        <Check className="h-3.5 w-3.5 shrink-0" style={{ color: PALETTE.textMuted }} aria-label="Sent" />
    );
};

/**
 * Initials and a stable tint for the conversation avatar.
 *
 * Keyed on the SUBJECT, not on a correspondent — see the divergence note in the header.
 * The tint is a hash so a conversation keeps the same colour between loads; it means
 * nothing on its own, it just makes the list scannable at a glance.
 */
const initialsOf = (subject = '') => {
    const words = String(subject).replace(/[^\w\s-]/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return '-';
    return (words[0][0] + (words[1]?.[0] || '')).toUpperCase();
};

const AVATAR_TINTS = [
    { bg: 'rgba(229, 72, 77,.20)', color: '#F2686C' },
    { bg: 'rgba(18, 183, 106,.20)', color: '#6CE9A6' },
    { bg: 'rgba(139,92,246,.20)', color: '#8992d4' },
    { bg: 'rgba(247, 144, 9,.20)', color: '#FEC84B' },
    { bg: 'rgba(229, 72, 77,.20)', color: '#ca8787' },
    { bg: 'rgba(46, 144, 250,.20)', color: '#53B1FD' },
];
const tintFor = (key = '') => {
    let hash = 0;
    for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    return AVATAR_TINTS[hash % AVATAR_TINTS.length];
};

const Avatar = ({ subject }) => {
    const tint = tintFor(subject || '');
    return (
        <span
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[0.8125rem] font-semibold"
            style={{ background: tint.bg, color: tint.color }}
        >
            {initialsOf(subject)}
        </span>
    );
};

const groupByDay = (messages) => {
    const groups = [];
    messages.forEach((message) => {
        const key = new Date(message.sentAt).toDateString();
        const last = groups[groups.length - 1];
        if (last && last.key === key) last.messages.push(message);
        else groups.push({ key, day: dayLabel(message.sentAt), messages: [message] });
    });
    return groups;
};

const Messages = () => {
    const [threads, setThreads] = useState([]);
    const [search, setSearch] = useState('');
    const [inboxAddress, setInboxAddress] = useState(null);
    const [openId, setOpenId] = useState(null);
    /** The thread the reader is actually on, readable from inside an async callback. */
    const openIdRef = useRef(null);
    const [conversation, setConversation] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [draft, setDraft] = useState('');
    const [sending, setSending] = useState(false);
    const [files, setFiles] = useState([]);
    const composerRef = useAutoGrow(draft);
    const [ticketFiles, setTicketFiles] = useState([]);
    const [ticketOpen, setTicketOpen] = useState(false);
    const [ticketSubject, setTicketSubject] = useState('');
    const [ticketBody, setTicketBody] = useState('');
    const [raising, setRaising] = useState(false);

    const loadThreads = useCallback(async () => {
        try {
            setLoading(true);
            const res = await axiosInstance.get('/api/pagewise/esf/messages');
            setThreads(res.data?.data?.threads || []);
            setInboxAddress(res.data?.data?.inboxAddress || null);
        } catch (err) {
            setError(err.response?.data?.message || 'Could not load your messages');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { loadThreads(); }, [loadThreads]);

    const openThread = useCallback(async (id) => {
        /*
         * Written synchronously alongside the state, not derived in an effect, because
         * the check that matters happens AFTER an await and an effect has not
         * necessarily run by then.
         */
        openIdRef.current = id;
        setOpenId(id);
        setConversation(null);
        setDraft('');
        setFiles([]);
        try {
            const res = await axiosInstance.get(`/api/pagewise/esf/messages/${id}`);
            // Clicking B while A is still in flight used to let A's response land and
            // paint B's header over A's messages until the next poll corrected it.
            if (openIdRef.current !== id) return;
            setConversation(res.data?.data || null);
            // The count goes with the flag — the badge reads unreadCount, so clearing
            // only `unread` would leave a stale "3" behind on the next render that
            // happens to check the count instead.
            setThreads((current) => current.map((t) => (
                t.id === id ? { ...t, unread: false, unreadCount: 0 } : t
            )));
        } catch (err) {
            setError(err.response?.data?.message || 'Could not open that conversation');
        }
    }, []);

    const sendReply = useCallback(async () => {
        const text = draft.trim();
        if (!text || sending || !openId) return;

        setSending(true);

        // Shown immediately, marked pending. Waiting for the round trip left the
        // composer empty and the conversation unchanged, which reads as a failed send.
        const pendingId = `pending-${Date.now()}`;
        setConversation((current) => (current ? {
            ...current,
            messages: [...current.messages, {
                id: pendingId,
                direction: 'inbound',
                author: 'You',
                body: text,
                sentAt: new Date().toISOString(),
                seenByTeam: false,
                pending: true,
                attachments: files.map((f) => ({ name: f.name })),
            }],
        } : current));

        try {
            // multipart, because the body may carry files. Content-Type is left to the
            // browser: setting it by hand drops the boundary and multer sees nothing.
            const form = new FormData();
            form.append('body', text);
            files.forEach((file) => form.append('files', file));
            await axiosInstance.post(`/api/pagewise/esf/messages/${openId}/reply`, form);
            // Cleared only once the request succeeds — clearing optimistically loses
            // what someone just wrote when the send fails, with nowhere to get it back.
            setDraft('');
            setFiles([]);
            const res = await axiosInstance.get(`/api/pagewise/esf/messages/${openId}`);
            setConversation(res.data?.data || null);
            loadThreads();
        } catch (err) {
            // Dropped rather than left on screen: a message that never sent, shown as
            // though it had, is worse than no message.
            setConversation((current) => (current ? {
                ...current,
                messages: current.messages.filter((m) => m.id !== pendingId),
            } : current));
            setError(err.response?.data?.message || 'Could not send that reply');
        } finally {
            setSending(false);
        }
    }, [draft, files, sending, openId, loadThreads]);

    const raiseTicket = useCallback(async () => {
        const subject = ticketSubject.trim();
        const body = ticketBody.trim();
        if (!subject || !body || raising) return;

        setRaising(true);
        setError('');
        try {
            const form = new FormData();
            form.append('subject', subject);
            form.append('body', body);
            ticketFiles.forEach((file) => form.append('files', file));
            const res = await axiosInstance.post('/api/pagewise/esf/messages', form);
            const newId = res.data?.data?.threadId;

            setTicketOpen(false);
            setTicketSubject('');
            setTicketBody('');
            setTicketFiles([]);
            await loadThreads();
            // Drop straight into the conversation they just started, so it is obviously
            // a conversation rather than a form that vanished.
            if (newId) openThread(newId);
        } catch (err) {
            // The server's 4xx messages describe our own rules ("too many open
            // conversations") and are worth showing verbatim.
            setError(err.response?.data?.message || 'Could not raise that ticket');
        } finally {
            setRaising(false);
        }
    }, [ticketSubject, ticketBody, ticketFiles, raising, loadThreads, openThread]);

    const markOpenThreadRead = useCallback(() => {
        if (!openId) return;
        axiosInstance.get(`/api/pagewise/esf/messages/${openId}`).catch(() => {});
    }, [openId]);

    const { containerRef, newCount, scrollToBottom, isAtBottom } = useConversationScroll({
        threadId: openId,
        messages: conversation?.messages,
        /*
         * INVERTED against the staff page, and this is the easy thing to get backwards.
         * On this side of the boundary `inbound` is the CLIENT's own message - the one
         * they just sent - exactly as toClientMessage documents. Reading it the staff
         * way makes the pane chase the agency's replies and ignore the reader's own.
         */
        isOwn: (message) => message.direction === 'inbound',
        onReachBottom: markOpenThreadRead,
    });

    // Same reasoning as the staff inbox: a reply from the team arrives by email and
    // lands in the database with nothing telling this page about it.
    // The mirror of the staff page's reasoning: letting this reject lets the shared
    // hook count it, rather than an empty catch hiding a session that has quietly died.
    const { stale: pollStale, lastError: pollError } = useConversationPolling(async () => {
        if (sending || raising) return;
        if (openId) {
            const pollingId = openIdRef.current;
            const res = await axiosInstance.get(`/api/pagewise/esf/messages/${pollingId}`, {
                params: { markRead: isAtBottom() ? '1' : '0' },
            });
            if (openIdRef.current !== pollingId) return;
            setConversation(res.data?.data || null);
        }
        const list = await axiosInstance.get('/api/pagewise/esf/messages');
        setThreads(list.data?.data?.threads || []);
    }, { enabled: true });

    const pollSessionExpired = [401, 403].includes(pollError?.response?.status);

    const open = conversation?.thread;
    const dayGroups = useMemo(() => groupByDay(conversation?.messages || []), [conversation]);

    /**
     * Subject only — there is no correspondent name to search on this side, and the
     * bodies are not in the list payload at all.
     */
    const visible = useMemo(() => {
        const needle = search.trim().toLowerCase();
        if (!needle) return threads;
        return threads.filter((t) => (t.subject || '').toLowerCase().includes(needle));
    }, [threads, search]);

    const muted = { color: PALETTE.textMuted };

    return (
        /*
            flex-1 within the layout's own column rather than a viewport calculation.
            MainPagesLayout marks this route as owning its scrolling, so the parent is a
            definite-height flex column and this simply fills it. The two cards below sit
            in a grid whose single row is minmax(0,1fr), so each scrolls on its own and the
            composer stays pinned to the bottom of the thread card.

            Bid Bison look: .bb-con on the root gives inputs, buttons and tables their
            console styling; the cards are the shared ConCard.
        */
        <div className="bb-con bb-msgs flex min-h-0 w-full flex-1 flex-col gap-5 p-3" style={{ background: PALETTE.bg }}>
            {error && <ErrorBox message={error} />}

            {pollSessionExpired && (
                <ErrorBox message="Your session has expired — reload the page to carry on." />
            )}

            <div className="grid min-h-0 w-full flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] gap-5 md:grid-cols-[300px_minmax(0,1fr)] lg:grid-cols-[360px_minmax(0,1fr)]">

                {/* Conversation list */}
                {/*
                    One pane at a time on a phone — two panes on a narrow screen leave a
                    conversation too thin to read.
                */}
                <ConCard
                    className={`${openId ? 'hidden md:flex' : 'flex'} min-h-0 flex-col overflow-hidden`}
                    bodyClassName="flex min-h-0 flex-1 flex-col"
                    title="Conversations"
                    right={(
                        <button
                            type="button"
                            onClick={() => setTicketOpen(true)}
                            className="bb-btn-primary !px-3 !py-1.5 !text-[0.8125rem]"
                        >
                            + Raise a ticket
                        </button>
                    )}
                >
                    <div className="px-5 py-3" style={{ borderBottom: '1px dashed #2E3542' }}>
                        {/*
                            Emailing in still works and always will — a ticket raised here
                            lands in the same inbox as a conversation. Worth saying, so
                            someone who already emailed does not think they used the wrong
                            channel.
                        */}
                        {inboxAddress && (
                            <p className="mb-3 text-[0.75rem]" style={muted}>
                                Or email {inboxAddress} — both arrive in the same place
                            </p>
                        )}
                        <div className="relative">
                            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" style={muted} />
                            <input
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="Search conversations"
                                className="h-10 w-full pl-9 pr-3"
                            />
                        </div>
                    </div>

                    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                        {loading && visible.length === 0 && <LoadingBlock />}

                        {!loading && visible.length === 0 && (
                            <div className="p-5">
                                <EmptyState>
                                    {search ? 'No conversations match.' : 'No conversations yet.'}
                                </EmptyState>
                            </div>
                        )}

                        {visible.map((thread) => (
                            <button
                                key={thread.id}
                                type="button"
                                onClick={() => openThread(thread.id)}
                                className={`bb-msgs-row ${openId === thread.id ? 'bb-msgs-row--active' : ''}`}
                            >
                                <Avatar subject={thread.subject} />

                                <span className="min-w-0 flex-1">
                                    <span className="flex items-baseline gap-2">
                                        <span
                                            className="min-w-0 flex-1 truncate text-[0.875rem]"
                                            style={{ color: PALETTE.textPrimary, fontWeight: thread.unread ? 600 : 400 }}
                                            title={thread.subject}
                                        >
                                            {thread.subject || '(no subject)'}
                                        </span>
                                        <span
                                            className="shrink-0 text-[0.75rem]"
                                            style={{ color: thread.unread ? PALETTE.accentLight : PALETTE.textMuted }}
                                        >
                                            {listTime(thread.lastMessageAt)}
                                        </span>
                                    </span>

                                    <span className="mt-1 flex items-center gap-1.5">
                                        {/* Only when THEY spoke last — the row tick describes
                                            their own message, exactly as the bubble tick does. */}
                                        <ClientReceipt seen={thread.lastSeenByTeam} />
                                        <Badge tone={STATUS_TONE[thread.status] || 'success'} className="min-w-0 truncate">
                                            {thread.status}
                                        </Badge>
                                        {thread.unread && (
                                            /* The count is UNREAD, not total — a "5" here on a
                                               thread with one new message would be a lie. */
                                            <Badge tone="primary" className="ml-auto min-w-[22px] shrink-0 justify-center !rounded-full !px-1.5">
                                                {thread.unreadCount > 99 ? '99+' : thread.unreadCount || 1}
                                            </Badge>
                                        )}
                                    </span>
                                </span>
                            </button>
                        ))}
                    </div>
                </ConCard>

                {/* Conversation */}
                <ConCard
                    className={`${openId ? 'flex' : 'hidden md:flex'} min-h-0 min-w-0 flex-col overflow-hidden`}
                    bodyClassName="flex min-h-0 flex-1 flex-col"
                    title={open ? (
                        <span className="[overflow-wrap:anywhere]">{open.subject || '(no subject)'}</span>
                    ) : undefined}
                    subtitle={open ? `${open.messageCount} message${open.messageCount === 1 ? '' : 's'}` : undefined}
                    right={open ? (
                        <div className="flex items-center gap-3">
                            {pollStale && !pollSessionExpired && (
                                <span className="flex shrink-0 items-center gap-1.5 text-[0.75rem]" style={muted}>
                                    <span className="h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: PALETTE.amberValue }} />
                                    Reconnecting…
                                </span>
                            )}
                            <Badge tone={STATUS_TONE[open.status] || 'muted'}>{open.status}</Badge>
                            <button
                                type="button"
                                onClick={() => { openIdRef.current = null; setOpenId(null); setConversation(null); }}
                                className="bb-icon-btn md:!hidden"
                                aria-label="Back to conversations"
                                title="Back to conversations"
                            >
                                <ArrowLeft className="h-4 w-4" />
                            </button>
                        </div>
                    ) : undefined}
                >
                    {!open && (
                        <div className="flex flex-1 items-center justify-center p-10 text-center">
                            <p className="max-w-sm text-[0.875rem]" style={{ color: PALETTE.textTertiary }}>
                                Choose a conversation to read it.
                            </p>
                        </div>
                    )}

                    {open && (
                        <>
                            {/* min-h-0: without it this flex child will not shrink and the
                                pane stops scrolling entirely. */}
                            <div className="relative flex min-h-0 flex-1 flex-col">
                                <div ref={containerRef} className="flex-1 space-y-1 overflow-y-auto px-5 py-4">
                                    {dayGroups.map((group) => (
                                        <div key={group.key} className="space-y-2">
                                            <div className="bb-msgs-day">
                                                <Badge tone="muted">{group.day}</Badge>
                                            </div>

                                            {group.messages.map((message) => {
                                                const mine = message.direction === 'inbound';
                                                return (
                                                    <div key={message.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                                                        <div className={`bb-msgs-bubble ${mine ? 'bb-msgs-bubble--mine' : ''}`}>
                                                            {/* "eStore Factory", never a person. */}
                                                            {!mine && (
                                                                <p className="mb-1 text-[0.75rem] font-semibold" style={{ color: PALETTE.textTertiary }}>
                                                                    {message.author}
                                                                </p>
                                                            )}
                                                            <p className="whitespace-pre-wrap break-words">{message.body}</p>

                                                            {message.attachments?.length > 0 && (
                                                                <div className="mt-2 flex flex-wrap gap-1.5">
                                                                    {message.attachments.map((file, i) => (
                                                                        <button
                                                                            key={file.id || `${file.name}-${i}`}
                                                                            type="button"
                                                                            onClick={() => downloadFile(`/api/pagewise/esf/messages/${open.id}/attachments/${message.id}/${i}`, file.name)}
                                                                            className="bb-msgs-chip"
                                                                        >
                                                                            <Paperclip className="h-3 w-3 shrink-0" aria-hidden="true" />
                                                                            {file.name || 'Attachment'}
                                                                        </button>
                                                                    ))}
                                                                </div>
                                                            )}

                                                            <span
                                                                className="mt-1 flex items-center justify-end gap-1.5 text-[0.75rem]"
                                                                style={muted}
                                                            >
                                                                {bubbleTime(message.sentAt)}
                                                                {mine && (
                                                                    <ClientReceipt seen={message.seenByTeam} pending={message.pending} />
                                                                )}
                                                            </span>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    ))}
                                </div>

                                {newCount > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => scrollToBottom()}
                                        className="bb-btn-primary absolute bottom-3 left-1/2 z-10 -translate-x-1/2 !rounded-full !px-3 !py-1.5 !text-[0.75rem] shadow-lg"
                                    >
                                        {newCount} new message{newCount === 1 ? '' : 's'}
                                        <ChevronDown className="h-3.5 w-3.5" />
                                    </button>
                                )}
                            </div>

                            <div className="px-5 py-4" style={{ borderTop: '1px dashed #3A4352' }}>
                                <label htmlFor="esf-msg-reply" className="bb-msgs-label">Reply</label>
                                <textarea
                                    id="esf-msg-reply"
                                    ref={composerRef}
                                    rows={1}
                                    value={draft}
                                    disabled={sending}
                                    onChange={(e) => setDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' && !e.shiftKey) {
                                            e.preventDefault();
                                            sendReply();
                                        }
                                    }}
                                    placeholder="Write a reply…"
                                    className="w-full resize-none px-3 py-2.5 leading-relaxed"
                                />
                                <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start">
                                    <div className="min-w-0 flex-1">
                                        <AttachmentPicker
                                            files={files}
                                            onChange={setFiles}
                                            disabled={sending}
                                            tone="client"
                                        />
                                    </div>
                                    <button
                                        type="button"
                                        onClick={sendReply}
                                        disabled={sending || !draft.trim()}
                                        title="Send"
                                        aria-label="Send"
                                        className="bb-btn-primary shrink-0"
                                    >
                                        <Send className="h-4 w-4" />
                                        Send
                                    </button>
                                </div>
                                {/*
                                    Said plainly: seeing your own phone number come back as
                                    "[phone]" looks like a bug unless you know why. One copy
                                    of each message is stored and served to both sides — a
                                    second raw copy for the client would re-create the
                                    unredacted field this design removed on purpose.
                                */}
                                <p className="mt-3 text-[0.75rem]" style={muted}>
                                    Contact details are removed from messages on both sides, so some of your
                                    own wording may appear shortened here.
                                </p>
                            </div>
                        </>
                    )}
                </ConCard>
            </div>

            {/* Raise a ticket */}
            {ticketOpen && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4"
                    style={{ background: 'rgba(0,0,0,.6)' }}
                    onClick={() => !raising && setTicketOpen(false)}
                >
                    <div
                        className="max-h-full w-full max-w-lg overflow-y-auto rounded-[10px]"
                        // Without this, a click anywhere inside the form bubbles up to the
                        // backdrop and closes the dialog mid-sentence.
                        onClick={(e) => e.stopPropagation()}
                    >
                        <ConCard
                            className="shadow-2xl"
                            title="Raise a ticket"
                            subtitle="This starts a conversation with your account team. It stays open until they resolve it, and you can keep replying in the meantime."
                            bodyClassName="px-5 py-5"
                        >
                            <label htmlFor="esf-ticket-subject" className="bb-msgs-label">Subject</label>
                            <input
                                id="esf-ticket-subject"
                                value={ticketSubject}
                                disabled={raising}
                                maxLength={150}
                                onChange={(e) => setTicketSubject(e.target.value)}
                                placeholder="Short summary of the issue"
                                className="h-10 w-full px-3"
                            />

                            <label htmlFor="esf-ticket-body" className="bb-msgs-label mt-4">What is happening?</label>
                            <textarea
                                id="esf-ticket-body"
                                rows={5}
                                value={ticketBody}
                                disabled={raising}
                                onChange={(e) => setTicketBody(e.target.value)}
                                placeholder="Describe the issue. Include ASINs or order IDs if they help."
                                className="w-full resize-none px-3 py-2.5 leading-relaxed"
                            />

                            <span className="bb-msgs-label mt-4">Attachments (optional)</span>
                            <AttachmentPicker
                                files={ticketFiles}
                                onChange={setTicketFiles}
                                disabled={raising}
                                tone="client"
                            />

                            {/*
                                Said before they type it rather than after: contact details get
                                stripped, so leaving a phone number here does not reach anyone.
                                Finding that out afterwards, having waited for a call, would be
                                considerably worse.
                            */}
                            <p className="mt-3 text-[0.75rem]" style={muted}>
                                Contact details are removed automatically — your team will reply in this
                                conversation and by email.
                            </p>

                            <div className="mt-5 flex justify-end gap-2">
                                <button
                                    type="button"
                                    disabled={raising}
                                    onClick={() => setTicketOpen(false)}
                                    className="bb-btn-gray inline-flex items-center px-4 py-2 text-[0.875rem]"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={raiseTicket}
                                    disabled={raising || !ticketSubject.trim() || !ticketBody.trim()}
                                    className="bb-btn-primary"
                                >
                                    {raising ? 'Sending…' : 'Raise ticket'}
                                </button>
                            </div>
                        </ConCard>
                    </div>
                </div>
            )}
        </div>
    );
};

export default Messages;
