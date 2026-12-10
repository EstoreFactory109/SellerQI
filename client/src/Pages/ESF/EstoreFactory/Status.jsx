import { useCallback, useEffect, useMemo, useState } from 'react';
import { PALETTE, dividerStyle } from '../../../Components/ESF/estoreFactoryTheme.js';
import axiosInstance from '../../../config/axios.config.js';
import { useDeliverableActions, DeliverableList, DeliverablesBar, DeliverableCount, dayLabelOf } from '../../../Components/ESF/TaskDeliverables.jsx';
import AttachmentPicker from '../../../Components/ESF/AttachmentPicker.jsx';

/**
 * Estore Factory > Status — recreates deploy/status.html exactly.
 *
 * Every interaction here (expand a task, post a comment, stage a file,
 * approve a budget, request a task) is local UI state only, exactly matching
 * the mock's own Component class — a plain in-memory object with no API
 * calls. There is no staff task-queue, ticket-comment, or approval-request
 * model on the backend yet (see the data-reality note in
 * ClientDashboard.jsx), so nothing here persists past a page refresh, same as
 * the source design.
 */
/**
 * How a request reads while it waits, and after a decision.
 *
 * Accepted requests keep showing here until the Zoho sync picks the real task up, at
 * which point it appears in the table below as ordinary work. Dropping the row the
 * instant it was accepted would leave a gap where the client's request used to be.
 */
const REQUEST_BADGE = {
    pending: {
        rail: 'Pending', label: 'Requested by you', note: 'Awaiting confirm',
        bg: 'rgba(229, 72, 77,.12)', color: '#F2686C',
    },
    accepted: {
        rail: 'Accepted', label: 'Accepted', note: 'Being added to your plan',
        bg: 'rgba(18, 183, 106,.12)', color: '#32D583',
    },
    rejected: {
        rail: 'Declined', label: 'Not taken on', note: 'See the note',
        bg: 'rgba(255,255,255,.06)', color: '#9AA4B2',
    },
};

const relativeRequestTime = (value) => {
    if (!value) return 'Just now';
    const then = new Date(value);
    if (Number.isNaN(then.getTime())) return 'Just now';
    const minutes = Math.floor((Date.now() - then.getTime()) / 60000);
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
    return then.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const inputStyle = { background: PALETTE.input, border: `1px solid ${PALETTE.borderHover}`, color: PALETTE.textBody };

/**
 * One thing the team is blocked on, and the form to clear it.
 *
 * What the client types and attaches is posted straight onto the Zoho task, so
 * the team sees it in the thread they already work in rather than in a second
 * inbox. See Services/AI/ZohoTaskSummaryService.js for how these asks are found.
 */
const ASK_LABEL = {
    photos: 'Photos needed',
    video: 'Video needed',
    approval: 'Approval needed',
    information: 'Information needed',
    content: 'Content needed',
    access: 'Access needed',
    other: 'Needs your input',
};

/**
 * Marketplace-local money. The currency travels with the amount from the audit rather
 * than being assumed, so a EU seller's figures are not rendered in dollars.
 */
const money = (amount, currencyCode = 'USD') => {
    try {
        return new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency: currencyCode || 'USD',
            maximumFractionDigits: 0,
        }).format(amount);
    } catch {
        // An unrecognised currency code must not blank the row.
        return `${Math.round(amount).toLocaleString('en-US')}`;
    }
};

const waitingSince = (value) => {
    if (!value) return null;
    const days = Math.floor((Date.now() - new Date(value).getTime()) / 86400000);
    if (Number.isNaN(days)) return null;
    if (days <= 0) return 'Asked today';
    if (days === 1) return 'Waiting 1 day';
    return `Waiting ${days} days`;
};

/** What this kind of ask is usually answered with, used to label the file picker. */
const ASK_ACCEPT = {
    photos: 'image/*',
    video: 'video/*,image/*',
};

const MAX_REPLY_FILES = 5;
const MAX_REPLY_FILE_MB = 50;

const repliedWhen = (value) => {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) return '';
    const days = Math.floor((Date.now() - at.getTime()) / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const WaitingItem = ({ item, isFirst, onReplied, canAttachFiles }) => {
    const [open, setOpen] = useState(false);
    const [message, setMessage] = useState('');
    const [files, setFiles] = useState([]);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState('');
    const [note, setNote] = useState('');

    const replies = item.yourReplies || [];
    const nothingToSend = !message.trim() && files.length === 0;

    const pickFiles = (event) => {
        setError('');
        const chosen = Array.from(event.target.files || []);
        const tooBig = chosen.find((f) => f.size > MAX_REPLY_FILE_MB * 1024 * 1024);

        // Caught here as well as on the server so a client on a slow connection is not
        // told about the size limit only after uploading the whole file.
        if (tooBig) {
            setError(`"${tooBig.name}" is larger than ${MAX_REPLY_FILE_MB}MB`);
            return;
        }
        if (chosen.length + files.length > MAX_REPLY_FILES) {
            setError(`Please attach at most ${MAX_REPLY_FILES} files`);
            return;
        }
        setFiles((current) => [...current, ...chosen]);
        event.target.value = '';
    };

    const send = async () => {
        if (nothingToSend || sending) return;

        setSending(true);
        setError('');
        setNote('');

        try {
            const payload = new FormData();
            if (message.trim()) payload.append('message', message.trim());
            files.forEach((file) => payload.append('files', file));

            const res = await axiosInstance.post(
                `/api/pagewise/esf/project-status/tasks/${encodeURIComponent(item.taskId)}/reply`,
                payload
            );

            const data = res.data?.data || {};
            const failed = data.attachmentsFailed || [];

            // The GET is cached for 300s, so refetching here could show a board that
            // predates this reply. The reply is folded into local state instead.
            onReplied(item.taskId, {
                text: message.trim(),
                at: data.respondedAt || new Date().toISOString(),
                attachments: data.attachmentsSent || [],
            });

            setMessage('');
            setFiles([]);
            if (failed.length > 0) {
                setNote(`Your reply was sent, but we could not upload: ${failed.join(', ')}`);
            } else {
                setOpen(false);
            }
        } catch (err) {
            setError(err.response?.data?.message || 'We could not send your reply. Please try again.');
        } finally {
            setSending(false);
        }
    };

    return (
        <div
            className="flex flex-col gap-3 py-4"
            style={isFirst ? undefined : { borderTop: '1px solid rgba(247, 144, 9,.16)' }}
        >
            <div className="flex flex-wrap items-start gap-x-5 gap-y-2">
                <div className="flex-1 min-w-[234px] flex flex-col gap-1.5">
                    <span className="text-[0.7188rem] font-semibold tracking-[.04em]" style={{ color: '#d8b349' }}>
                        {(ASK_LABEL[item.kind] || ASK_LABEL.other).toUpperCase()}
                    </span>
                    <span className="text-sm font-semibold" style={{ color: PALETTE.textPrimary }}>{item.ask}</span>
                    <span className="text-[0.7813rem]" style={{ color: '#d8b349' }}>
                        Blocking: {String(item.taskName || '').replace(/\s+/g, ' ').trim()}
                        {item.team ? ` · ${item.team}` : ''}
                    </span>
                </div>
                <div className="flex-none flex items-center gap-3 pt-1">
                    {waitingSince(item.since) && (
                        <span className="text-[0.7813rem]" style={{ color: PALETTE.amberSub }}>
                            {waitingSince(item.since)}
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={() => { setOpen((v) => !v); setError(''); setNote(''); }}
                        className="text-[0.7813rem] font-semibold rounded-md px-3 py-1.5 transition-colors"
                        style={{ background: open ? 'transparent' : PALETTE.accent, color: open ? PALETTE.amberSub : PALETTE.onAccentText, border: open ? `1px solid ${PALETTE.amberBorder}` : 'none' }}
                    >
                        {open ? 'Cancel' : replies.length > 0 ? 'Send more' : 'Respond'}
                    </button>
                </div>
            </div>

            {/* Their own earlier replies. Shown because the ask itself stays put until
                the next nightly sync re-reads the thread, and without this the page
                would keep asking for something they already sent. */}
            {replies.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-md px-3 py-2.5" style={{ background: 'rgba(255,255,255,.03)' }}>
                    {replies.map((reply, i) => (
                        <div key={i} className="flex flex-col gap-0.5">
                            <span className="text-[0.7188rem] font-semibold" style={{ color: PALETTE.good }}>
                                You replied {repliedWhen(reply.at)}
                            </span>
                            {reply.text && (
                                <span className="text-[0.7813rem] whitespace-pre-wrap" style={{ color: PALETTE.textSecondary }}>{reply.text}</span>
                            )}
                            {reply.attachments?.length > 0 && (
                                <span className="text-[0.7188rem]" style={{ color: PALETTE.textMuted }}>
                                    Sent: {reply.attachments.join(', ')}
                                </span>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {open && (
                <div className="flex flex-col gap-2.5">
                    <textarea
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        rows={3}
                        placeholder="Add anything your team should know…"
                        className="w-full rounded-md px-3 py-2.5 text-[0.8125rem] outline-none resize-y"
                        style={inputStyle}
                    />

                    {files.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {files.map((file, i) => (
                                <span
                                    key={`${file.name}-${i}`}
                                    className="flex items-center gap-2 text-[0.7188rem] rounded-md px-2.5 py-1"
                                    style={{ background: PALETTE.input, color: PALETTE.textSecondary, border: `1px solid ${PALETTE.border}` }}
                                >
                                    {file.name}
                                    <button
                                        type="button"
                                        aria-label={`Remove ${file.name}`}
                                        onClick={() => setFiles((current) => current.filter((_, idx) => idx !== i))}
                                        style={{ color: PALETTE.textMuted }}
                                    >
                                        ×
                                    </button>
                                </span>
                            ))}
                        </div>
                    )}

                    <div className="flex flex-wrap items-center gap-3">
                        {/* Hidden while Zoho is not provisioned for API uploads — a picker
                            that always fails is worse than no picker. Server-driven, so
                            enabling uploads needs no release. */}
                        {canAttachFiles && (
                            <label
                                className="text-[0.7813rem] font-medium rounded-md px-3 py-1.5 cursor-pointer"
                                style={{ border: `1px solid ${PALETTE.borderHover}`, color: PALETTE.textSecondary }}
                            >
                                Attach files
                                <input
                                    type="file"
                                    multiple
                                    accept={ASK_ACCEPT[item.kind] || undefined}
                                    onChange={pickFiles}
                                    className="hidden"
                                />
                            </label>
                        )}
                        <button
                            type="button"
                            onClick={send}
                            disabled={nothingToSend || sending}
                            className="text-[0.7813rem] font-semibold rounded-md px-4 py-1.5 transition-opacity"
                            style={{
                                background: PALETTE.accent,
                                color: PALETTE.onAccentText,
                                opacity: nothingToSend || sending ? 0.5 : 1,
                                cursor: nothingToSend || sending ? 'not-allowed' : 'pointer',
                            }}
                        >
                            {sending ? 'Sending…' : 'Send to team'}
                        </button>
                        <span className="text-[0.7188rem]" style={{ color: PALETTE.textMuted }}>
                            {canAttachFiles
                                ? 'Goes straight onto this task in your project.'
                                : 'Goes straight onto this task. To send files, reply to your account manager.'}
                        </span>
                    </div>

                    {error && <span className="text-[0.75rem]" style={{ color: '#F2686C' }}>{error}</span>}
                    {note && <span className="text-[0.75rem]" style={{ color: PALETTE.amberSub }}>{note}</span>}
                </div>
            )}
        </div>
    );
};

/** Zoho portals name their own statuses (this one uses Open/Content/Design), so
 *  the badge falls back to neutral for anything not explicitly mapped rather
 *  than crashing on an unknown key. */
const NEUTRAL_BADGE = { bg: 'rgba(255,255,255,.06)', color: PALETTE.textTertiary };
const PRIORITY_STYLE = {
    none: NEUTRAL_BADGE,
    low: { bg: 'rgba(255,255,255,.035)', color: PALETTE.textMuted },
    medium: NEUTRAL_BADGE,
    high: { bg: 'rgba(247, 144, 9,.13)', color: PALETTE.amberValue },
};
const badgeFor = (map, value) => map[String(value || '').toLowerCase()] || NEUTRAL_BADGE;

const GRID_COLS = '96px minmax(0,1fr) 96px 120px 150px 110px 20px';

/**
 * Coming up carries neither a start date nor a team.
 *
 * A task leaves this list the moment it starts, so "starts" only ever says "later"
 * and the team that will pick it up is not settled until then — both columns were
 * a dash or a guess. The audit recommendations below have neither by definition.
 */
const COMING_UP_COLS = '110px minmax(0,1fr) 140px';

/** "2 hours ago" / "Yesterday" / "Aug 24" — matching the mock's relative style. */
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

const shortDate = (value) => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? null
        : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

/** A day label the server can produce — "3 Feb" / "13 Sept", or "Undated". */
const DAY_LABEL_RE = /^(\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept|Oct|Nov|Dec)|Undated): (.*)$/;
/** The trailing "(N) earlier day(s)..." note appended when the thread is windowed down — never itself a day's update. */
const EARLIER_NOTE_RE = /^\d+ earlier days? with activity not shown\.$/;

/**
 * `task.summary` is a flat string, one dated line per day (see
 * ZohoTaskSummaryService's day-wise contract) — plain text was readable but
 * ran every day into the next with nothing to anchor the eye on. This turns
 * it back into a structured `{ label, text }[]` so the detail panel can
 * render an actual timeline instead of a wall of text.
 *
 * Returns null for anything that isn't day-wise shaped — the two fixed
 * "no updates" phrases, most notably — so the caller can fall back to
 * plain-text rendering rather than mangling them.
 */
const parseDayWiseSummary = (text) => {
    if (!text) return null;
    const lines = text.split('\n');
    if (!DAY_LABEL_RE.test(lines[0])) return null;

    const days = [];
    let note = null;
    for (const line of lines) {
        if (EARLIER_NOTE_RE.test(line)) { note = line; continue; }
        const match = line.match(DAY_LABEL_RE);
        if (match) {
            days.push({ label: match[1], text: match[2] });
        } else if (days.length) {
            // The model's "1-2 short sentences" is almost always one line, but
            // isn't guaranteed to be — keep a stray continuation with the day
            // it belongs to rather than dropping or misreading it as its own row.
            days[days.length - 1].text += ` ${line}`;
        }
    }
    return days.length ? { days, note } : null;
};

/**
 * A task's detail: the day-by-day summary with each day's delivered files under it, then the
 * remaining files and "Download all". Shared by In progress rows and Completed rows.
 */
/** A Fix it task carries the seller's tasks as subtasks: "12 of 30 done". */
const FixItProgressPill = ({ fixIt }) => (fixIt && fixIt.total > 0 ? (
    <span
        className="flex-none text-[0.6563rem] font-semibold rounded px-[6.3px] py-[2px] whitespace-nowrap"
        style={{ background: 'rgba(229, 72, 77,.14)', color: PALETTE.accentLight }}
        title="Your tasks from SellerQI that the team is fixing under this package"
    >
        {fixIt.done} of {fixIt.total} done
    </span>
) : null);

/** The seller's tasks under a Fix it task, open ones first. */
const FixItSubtaskList = ({ fixIt }) => (fixIt && fixIt.subtasks?.length ? (
    <div className="rounded-lg p-3" style={{ background: 'rgba(255,255,255,.02)', border: `1px solid ${PALETTE.dividerFaint}` }}>
        <p className="m-0 mb-2 text-[0.6875rem] font-semibold uppercase tracking-wider" style={{ color: PALETTE.textMuted }}>
            Your tasks in this package — {fixIt.done} of {fixIt.total} done
        </p>
        <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
            {fixIt.subtasks.map((sub) => (
                <li key={sub.id} className="flex items-start gap-2 text-[0.7813rem]" style={{ color: sub.done ? PALETTE.textMuted : PALETTE.textBody }}>
                    <span aria-hidden="true" style={{ color: sub.done ? PALETTE.good : PALETTE.textFaint }}>{sub.done ? '✓' : '○'}</span>
                    <span style={sub.done ? { textDecoration: 'line-through' } : undefined}>{sub.name}</span>
                </li>
            ))}
        </ul>
    </div>
) : null);

const TaskDetail = ({ task, canManage, onDeliverableChange }) => {
    const dayWise = task.summary ? parseDayWiseSummary(task.summary) : null;
    const deliverables = task.deliverables || [];
    const actions = useDeliverableActions({ onChanged: (key, visibility) => onDeliverableChange?.(task.id, key, visibility) });

    // Shown files sit under the day they were delivered; anything else (no matching day,
    // or hidden from the client — staff only) goes in the list below the timeline.
    const dayLabels = new Set((dayWise?.days || []).map((d) => d.label));
    const placed = (item) => item.shown !== false && dayLabels.has(dayLabelOf(item.addedAt));
    const forDay = (label) => deliverables.filter((item) => placed(item) && dayLabelOf(item.addedAt) === label);
    const rest = deliverables.filter((item) => !placed(item));

    return (
        <div className="flex flex-col gap-3">
            <FixItSubtaskList fixIt={task.fixIt} />
            {dayWise ? (
                <div className="max-w-[80ch]">
                    {dayWise.days.map((day, i) => {
                        const isLatest = i === dayWise.days.length - 1;
                        return (
                            <div key={i} className="flex gap-3">
                                <div className="flex-none w-[8.1px] flex flex-col items-center">
                                    <span
                                        className="w-[8.1px] h-[8.1px] rounded-full flex-none mt-[4.5px]"
                                        style={{
                                            background: isLatest ? PALETTE.accent : PALETTE.borderHover,
                                            boxShadow: isLatest ? '0 0 0 3px rgba(229, 72, 77,.18)' : 'none',
                                        }}
                                    />
                                    {!isLatest && <span className="flex-1 w-px mt-1" style={{ background: PALETTE.dividerFaint, minHeight: 9 }} />}
                                </div>
                                <div className="flex-1 min-w-0 pb-3">
                                    <div className="flex items-baseline gap-2 flex-wrap">
                                        <span className="text-[0.6875rem] font-semibold tracking-wide" style={{ color: isLatest ? PALETTE.accentLight : PALETTE.textMuted }}>
                                            {day.label}
                                        </span>
                                        {isLatest && (
                                            <span className="text-[0.5938rem] font-semibold uppercase tracking-wider rounded px-[5.4px] py-[1px]" style={{ background: 'rgba(229, 72, 77,.14)', color: PALETTE.accentLight }}>
                                                Latest
                                            </span>
                                        )}
                                    </div>
                                    <p className="m-0 mt-[2.7px] text-[0.8125rem] leading-[1.6]" style={{ color: isLatest ? PALETTE.textBody : '#9AA4B2' }}>
                                        {day.text}
                                    </p>
                                    <DeliverableList items={forDay(day.label)} canManage={canManage} actions={actions} compact />
                                </div>
                            </div>
                        );
                    })}
                    {dayWise.note && (
                        <p className="m-0 pl-5 pt-1 text-[0.7188rem] italic" style={{ color: PALETTE.textFaint }}>{dayWise.note}</p>
                    )}
                </div>
            ) : task.summary ? (
                <p className="m-0 text-[0.8125rem] leading-[1.65] max-w-[80ch] whitespace-pre-line" style={{ color: '#D5DAE1' }}>
                    {task.summary}
                </p>
            ) : deliverables.length === 0 ? (
                <p className="m-0 text-[0.7813rem]" style={{ color: PALETTE.textMuted }}>No updates on this task yet.</p>
            ) : null}

            {deliverables.length > 0 && (
                <div className="flex flex-col gap-2.5 rounded-lg p-3" style={{ background: 'rgba(255,255,255,.02)', border: `1px solid ${PALETTE.dividerFaint}` }}>
                    <DeliverablesBar task={task} items={deliverables} actions={actions} />
                    <DeliverableList items={rest} canManage={canManage} actions={actions} />
                    {rest.length === 0 && (
                        <span className="text-xs" style={{ color: PALETTE.textMuted }}>Each file is shown under the day it was delivered.</span>
                    )}
                </div>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" style={{ color: PALETTE.textMuted }}>
                {task.updateCount > 0 && (
                    <span>
                        Summarised from {task.updateCount} update{task.updateCount === 1 ? '' : 's'}
                        {task.lastUpdateAt ? `, latest ${shortDate(task.lastUpdateAt)}` : ''}
                    </span>
                )}
                {task.endDate && <span>Due {shortDate(task.endDate)}</span>}
                {task.hasAttachments && deliverables.length === 0 && <span>Has attachments in Zoho</span>}
            </div>
            {actions.overlay}
        </div>
    );
};

/** A completed task: one line, expanding to its summary and what was delivered. */
const CompletedRow = ({ task, isFirst, canManage, onDeliverableChange }) => {
    const [open, setOpen] = useState(false);
    const deliverables = task.deliverables || [];
    const expandable = Boolean(task.summary) || deliverables.length > 0;
    return (
        <div style={isFirst ? undefined : dividerStyle('rgba(255,255,255,.04)')}>
            <div
                role={expandable ? 'button' : undefined}
                tabIndex={expandable ? 0 : undefined}
                onClick={() => expandable && setOpen((v) => !v)}
                onKeyDown={(e) => { if (expandable && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen((v) => !v); } }}
                className={`flex items-center gap-4 py-[12.6px] ${expandable ? 'cursor-pointer' : ''}`}
            >
                <span className="flex-1 flex items-center gap-2 min-w-0">
                    <span className="text-[0.8125rem] min-w-0 truncate" style={{ color: PALETTE.textTertiary }} title={task.name}>{task.name}</span>
                    <DeliverableCount items={deliverables} />
                </span>
                {task.team && (
                    <span className="flex-none text-xs" style={{ color: PALETTE.textDim }}>{task.team}</span>
                )}
                <span className="flex-none text-xs" style={{ color: PALETTE.textMuted }}>Completed {shortDate(task.updatedAt) || '-'}</span>
                <span className="flex-none w-3 text-[0.625rem] text-right" style={{ color: PALETTE.textFaint, transform: open ? 'rotate(0deg)' : 'rotate(-90deg)' }}>
                    {expandable ? '▾' : ''}
                </span>
            </div>
            {open && (
                <div className="pb-4">
                    <TaskDetail task={task} canManage={canManage} onDeliverableChange={onDeliverableChange} />
                </div>
            )}
        </div>
    );
};

/**
 * One task row, expanding to the AI progress summary of its Zoho discussion.
 *
 * The raw thread is never sent to the browser — it is the agency's internal
 * chatter. The server ships a summary generated at sync time plus a count, so
 * the client sees what happened without reading how it was discussed.
 */
const TaskRow = ({ task, isFirst, canManage, onDeliverableChange }) => {
    const [open, setOpen] = useState(false);
    const priority = badgeFor(PRIORITY_STYLE, task.priority);
    const deliverables = task.deliverables || [];
    const hasDetail = Boolean(task.summary) || task.updateCount > 0 || deliverables.length > 0;

    return (
        <>
            <div
                role="button"
                tabIndex={0}
                onClick={() => setOpen((v) => !v)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((v) => !v); } }}
                className="grid items-center gap-[16.2px] py-4 cursor-pointer"
                style={{ gridTemplateColumns: GRID_COLS, ...(isFirst ? undefined : dividerStyle()) }}
            >
                {/* Zoho task ids are 19-digit numbers — useless in a narrow column.
                    The task list ("Meta", "TikTok", "Google") is the short, real,
                    meaningful identifier in this portal. */}
                <span className="text-xs truncate" style={{ color: PALETTE.textMuted }}>{task.tasklist || '-'}</span>
                <span className="flex items-center gap-2 min-w-0">
                    <span className="text-[0.8438rem] min-w-0 truncate" style={{ color: PALETTE.textBody }} title={task.name}>{task.name}</span>
                    <FixItProgressPill fixIt={task.fixIt} />
                    <DeliverableCount items={deliverables} />
                </span>
                <span className="justify-self-start text-[0.7188rem] font-semibold rounded-md px-[9px] py-1" style={{ background: priority.bg, color: priority.color }}>
                    {task.priority || 'Normal'}
                </span>
                <span className="justify-self-start text-[0.7188rem] font-semibold rounded-md px-[9px] py-1 truncate max-w-full" style={{ background: NEUTRAL_BADGE.bg, color: PALETTE.good }}>
                    {task.status || '-'}
                </span>
                {/* The team handling it, never the individual — see the note on
                    ZohoProjectTaskModel.team. */}
                <span className="flex items-center gap-2 min-w-0">
                    <span className="w-[19.8px] h-[19.8px] flex-none rounded-full" style={{ background: 'repeating-linear-gradient(135deg, #1B202A 0 4px, #2E3542 4px 8px)', border: '1px solid rgba(255,255,255,.09)' }} />
                    <span className="text-[0.7813rem] truncate" style={{ color: PALETTE.textTertiary }}>
                        {task.team || '-'}
                    </span>
                </span>
                <span className="text-xs text-right" style={{ color: PALETTE.textMuted }}>{relativeTime(task.updatedAt)}</span>
                <span className="text-[0.625rem] text-right" style={{ color: PALETTE.textFaint, transform: open ? 'rotate(0deg)' : 'rotate(-90deg)' }}>
                    {hasDetail ? '▾' : ''}
                </span>
            </div>

            {open && (
                <div className="pb-5" style={dividerStyle()}>
                    <TaskDetail task={task} canManage={canManage} onDeliverableChange={onDeliverableChange} />
                </div>
            )}
        </>
    );
};

const SectionEmpty = ({ children }) => (
    <div className="py-8 text-center text-[0.8125rem]" style={{ color: PALETTE.textMuted }}>{children}</div>
);

const TableHeader = ({ dim }) => (
    <div
        className="grid items-center gap-[16.2px] py-[13.5px] pb-[9.9px] text-[0.6875rem] tracking-[.09em]"
        style={{ gridTemplateColumns: GRID_COLS, borderBottom: `1px solid ${dim ? PALETTE.dividerFaint : PALETTE.borderHover}`, color: dim ? PALETTE.textDim : PALETTE.textMuted }}
    >
        <span>LIST</span><span>TASK</span><span>PRIORITY</span><span>STATUS</span><span>TEAM</span><span className="text-right">UPDATED</span><span />
    </div>
);

const Status = () => {
    // Tasks come from the nightly Zoho sync (server/Services/Zoho/ZohoTaskSync.js),
    // never from Zoho on page load — walking a project's comments is one API call
    // per task and would put Zoho's rate limiter in front of this page.
    const [board, setBoard] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');

    const loadBoard = useCallback(async () => {
        try {
            setLoading(true);
            setLoadError('');
            const res = await axiosInstance.get('/api/pagewise/esf/project-status');
            setBoard(res.data?.data || null);
        } catch (err) {
            setLoadError(err.response?.data?.message || 'Could not load your project status');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { loadBoard(); }, [loadBoard]);

    const [formOpen, setFormOpen] = useState(false);
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [due, setDue] = useState('');
    const [reqFiles, setReqFiles] = useState([]);
    const [sendingRequest, setSendingRequest] = useState(false);
    const [requestError, setRequestError] = useState('');
    const [extraRequests, setExtraRequests] = useState([]);
    const [doneOpen, setDoneOpen] = useState(false);

    /**
     * Fold a just-sent reply into the board in place.
     *
     * Not a refetch: the GET is cached for 300s server-side, so re-reading it here
     * would very often return a board captured before this reply existed and the
     * client's own message would appear to vanish.
     */
    const recordReply = useCallback((taskId, reply) => {
        setBoard((current) => {
            if (!current) return current;
            const append = (task) => (task.taskId === taskId || task.id === taskId
                ? { ...task, yourReplies: [...(task.yourReplies || []), reply] }
                : task);

            return {
                ...current,
                waitingOnYou: (current.waitingOnYou || []).map(append),
                inProgress: (current.inProgress || []).map(append),
                comingUp: (current.comingUp || []).map(append),
            };
        });
    }, []);

    const waitingOnYou = board?.waitingOnYou || [];
    // Staff (logged in as the client) can show / hide a file the AI judged; reflect it at once.
    const canManage = Boolean(board?.canManageDeliverables);
    const updateDeliverable = useCallback((taskId, key, visibility) => {
        const apply = (tasks = []) => tasks.map((t) => (t.id !== taskId ? t : {
            ...t,
            deliverables: (t.deliverables || []).map((d) => (d.key !== key ? d : {
                ...d,
                override: visibility === 'auto' ? null : visibility,
                shown: visibility === 'auto' ? d.aiDecision === 'yes' : visibility === 'show',
            })),
        }));
        setBoard((current) => (current ? {
            ...current,
            inProgress: apply(current.inProgress),
            completed: apply(current.completed),
        } : current));
    }, []);

    const inProgress = board?.inProgress || [];
    const comingUp = board?.comingUp || [];
    const completed = board?.completed || [];

    /**
     * Send a task request.
     *
     * multipart because it may carry documents. Content-Type is left to the browser:
     * setting it by hand drops the boundary and the server sees no files at all.
     */
    const addTask = async () => {
        const trimmed = name.trim();
        const detail = description.trim();
        if (!trimmed || !detail || sendingRequest) return;

        setSendingRequest(true);
        setRequestError('');
        try {
            const form = new FormData();
            form.append('title', trimmed);
            form.append('description', detail);
            if (due) form.append('neededBy', due);
            reqFiles.forEach((file) => form.append('files', file));

            const res = await axiosInstance.post('/api/pagewise/esf/task-requests', form);

            /**
             * Folded in locally rather than refetched, for the same reason recordReply
             * does it: this GET is cached 300s server-side, so re-reading it would very
             * often return a board captured before this request existed and it would
             * appear to have vanished.
             */
            setExtraRequests((r) => [res.data?.data, ...r].filter(Boolean));
            setName('');
            setDescription('');
            setDue('');
            setReqFiles([]);
            setFormOpen(false);
        } catch (err) {
            // The server's 4xx messages describe our own rules ("you already have 10
            // awaiting a decision") and are worth showing verbatim.
            setRequestError(err.response?.data?.message || 'Could not send that request');
        } finally {
            setSendingRequest(false);
        }
    };

    /** Just-submitted requests first, then whatever the cached board already knew about. */
    const requests = useMemo(() => {
        const fromBoard = board?.taskRequests || [];
        const seen = new Set(extraRequests.map((r) => r.id));
        return [...extraRequests, ...fromBoard.filter((r) => !seen.has(r.id))];
    }, [board, extraRequests]);

    return (
        /* flex-1 rather than min-h-full: a percentage min-height against an auto-height
           parent resolves to nothing, which is why the background used to stop partway
           down an empty page. The layout marks this route as filling the viewport, so
           the parent is a flex column and this grows into it. */
        <div className="flex w-full flex-1 flex-col" style={{ background: PALETTE.bg, color: PALETTE.textPrimary, fontFamily: "Inter, Helvetica, sans-serif" }}>
            {/* w-full because mx-auto on a flex item cancels the default stretch, which
                left this sized to its content once the parent became a flex column. */}
            <div className="w-full max-w-[1053px] mx-auto flex flex-col gap-[23.4px] px-4 sm:px-8 md:px-10 py-9 md:py-11">

                <header className="flex flex-col gap-[6.3px]">
                    <h1 className="m-0 text-[1.8125rem] font-semibold tracking-[-0.02em]">Status</h1>
                    <p className="m-0 text-[0.8438rem]" style={{ color: PALETTE.textSecondary }}>
                        Everything your eStore Factory team is working on
                        {board?.projectName ? ` in ${board.projectName}` : ''}.
                        {/* Said out loud because this is a nightly sync — showing day-old
                            work as if it were live would be worse than admitting the lag. */}
                        {board?.syncedAt && (
                            <span style={{ color: PALETTE.textMuted }}> Updated {relativeTime(board.syncedAt)}.</span>
                        )}
                    </p>
                </header>

                {board?.readOnly && (
                    <p role="status" className="m-0 rounded-lg px-4 py-3 text-[0.8125rem]" style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.dividerFaint}`, color: PALETTE.textSecondary }}>
                        Your Fix it package has ended. This is the record of what the team did for you — buy a package again from the Tasks page to have them pick up more.
                    </p>
                )}

                {/* Only rendered when something is actually outstanding — an
                    empty amber "Waiting on you" banner reads as a warning about
                    nothing. */}
                {waitingOnYou.length > 0 && !board?.readOnly && (
                    <section className="rounded-[10px]" style={{ background: PALETTE.amberBg, border: `1px solid ${PALETTE.amberBorder}`, padding: '18px 21.6px 7.2px' }}>
                        <div className="flex items-center gap-2.5 pb-1.5 flex-wrap">
                            <span className="w-[6.3px] h-[6.3px] rounded-full" style={{ background: PALETTE.amberValue }} />
                            <h2 className="m-0 text-[0.9375rem] font-bold tracking-[-0.01em]" style={{ color: '#FEC84B' }}>Waiting on you</h2>
                            <span className="text-xs" style={{ color: PALETTE.amberSub }}>
                                {waitingOnYou.length === 1
                                    ? 'Work is paused until this comes back'
                                    : `Work is paused on ${waitingOnYou.length} items until these come back`}
                            </span>
                        </div>
                        <div style={{ borderTop: '1px solid rgba(247, 144, 9,.16)' }}>
                            {waitingOnYou.map((item, i) => (
                                <WaitingItem
                                    key={`${item.taskId}-${i}`}
                                    item={item}
                                    isFirst={i === 0}
                                    onReplied={recordReply}
                                    canAttachFiles={Boolean(board?.canAttachFiles)}
                                />
                            ))}
                        </div>
                        {/* The ask stays listed until the next nightly sync re-reads the
                            thread and decides it is satisfied — said out loud so a client
                            who just replied does not think it failed to register. */}
                        <p className="m-0 pb-4 pt-1 text-xs" style={{ color: PALETTE.amberSub }}>
                            Replies go straight to your team on the task. Items clear from this list after tonight&apos;s update.
                        </p>
                    </section>
                )}

                <section className="flex flex-col gap-3">
                    <div className="flex items-center gap-2.5 flex-wrap">
                        <h2 className="m-0 text-base font-bold tracking-[-0.01em]">In progress</h2>
                        <span className="flex-1 text-[0.7813rem]" style={{ color: PALETTE.textMuted }}>
                            {loading ? 'Loading…' : `${inProgress.length} task${inProgress.length === 1 ? '' : 's'} · your team is handling these`}
                        </span>
                        {!board?.readOnly && (
                            <button
                                type="button"
                                onClick={() => setFormOpen((v) => !v)}
                                className="flex-none text-[0.7813rem] font-bold px-[13.5px] py-2.5 rounded-lg"
                                style={{ background: PALETTE.accent, color: PALETTE.onAccentText }}
                            >
                                ＋ Request a task
                            </button>
                        )}
                    </div>

                    {formOpen && (
                        <div className="rounded-[10px] flex flex-col gap-3.5" style={{ background: PALETTE.surface, border: '1px solid rgba(229, 72, 77,.24)', padding: '18px 21.6px' }}>
                            <div className="flex flex-col gap-1">
                                <span className="text-sm font-semibold">Request a task</span>
                                <span className="text-[0.7813rem]" style={{ color: PALETTE.textSecondary }}>Your account manager reviews requests and confirms the timeline.</span>
                            </div>
                            <div className="flex flex-col md:flex-row gap-3">
                                <label className="flex-1 flex flex-col gap-1.5">
                                    <span className="text-[0.7188rem] tracking-[.04em]" style={{ color: PALETTE.textMuted }}>WHAT DO YOU NEED</span>
                                    <input
                                        value={name}
                                        disabled={sendingRequest}
                                        maxLength={150}
                                        onChange={(e) => setName(e.target.value)}
                                        placeholder="e.g. Add a size chart to the mixing bowl listing"
                                        className="rounded-lg px-3 py-2.5 text-[0.8125rem] outline-none disabled:opacity-50"
                                        style={inputStyle}
                                    />
                                </label>
                                <label className="md:flex-none md:w-[162px] flex flex-col gap-1.5">
                                    <span className="text-[0.7188rem] tracking-[.04em]" style={{ color: PALETTE.textMuted }}>NEEDED BY</span>
                                    <input
                                        type="date"
                                        value={due}
                                        disabled={sendingRequest}
                                        onChange={(e) => setDue(e.target.value)}
                                        className="rounded-lg px-3 py-2.5 text-[0.8125rem] outline-none disabled:opacity-50"
                                        style={{ ...inputStyle, colorScheme: 'dark' }}
                                    />
                                </label>
                            </div>

                            <label className="flex flex-col gap-1.5">
                                <span className="text-[0.7188rem] tracking-[.04em]" style={{ color: PALETTE.textMuted }}>DETAILS</span>
                                <textarea
                                    rows={4}
                                    value={description}
                                    disabled={sendingRequest}
                                    maxLength={5000}
                                    onChange={(e) => setDescription(e.target.value)}
                                    placeholder="What needs doing, which products or ASINs it affects, and anything your team should know before starting."
                                    className="rounded-lg px-3 py-2.5 text-[0.8125rem] leading-relaxed outline-none resize-none disabled:opacity-50"
                                    style={inputStyle}
                                />
                            </label>

                            <div className="flex flex-col gap-1.5">
                                <span className="text-[0.7188rem] tracking-[.04em]" style={{ color: PALETTE.textMuted }}>DOCUMENTS (OPTIONAL)</span>
                                <AttachmentPicker
                                    files={reqFiles}
                                    onChange={setReqFiles}
                                    disabled={sendingRequest}
                                    tone="client"
                                    label="Choose documents"
                                />
                            </div>

                            {requestError && (
                                <p className="m-0 text-[0.7813rem]" style={{ color: PALETTE.amberValue }}>{requestError}</p>
                            )}

                            <div className="flex gap-3 items-center">
                                <button
                                    type="button"
                                    onClick={addTask}
                                    disabled={sendingRequest || !name.trim() || !description.trim()}
                                    className="flex-none text-[0.7813rem] font-bold px-[16.2px] py-2.5 rounded-lg disabled:opacity-40"
                                    style={{ background: PALETTE.accent, color: PALETTE.onAccentText }}
                                >
                                    {sendingRequest ? 'Sending…' : 'Send request'}
                                </button>
                                <button type="button" disabled={sendingRequest} onClick={() => setFormOpen(false)} className="flex-none text-[0.7813rem] px-4 py-2.5 rounded-lg disabled:opacity-40" style={{ color: PALETTE.textSecondary, border: `1px solid ${PALETTE.border}` }}>Cancel</button>
                            </div>
                        </div>
                    )}

                    {requests.length > 0 && (
                        <div className="rounded-[10px]" style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.border}`, padding: '3.6px 21.6px 5.4px' }}>
                            {/* GRID_COLS needs ~700px; without this it overflows a phone
                                silently, the same reason the task table below scrolls. */}
                            <div className="overflow-x-auto">
                            {requests.map((r, i) => {
                                const badge = REQUEST_BADGE[r.status] || REQUEST_BADGE.pending;
                                return (
                                    <div key={r.id || i} className="grid min-w-[630px] items-center gap-[16.2px] py-[13.5px]" style={{ gridTemplateColumns: GRID_COLS, ...(i > 0 ? dividerStyle() : undefined) }}>
                                        <span className="text-xs" style={{ color: PALETTE.textDim, fontFamily: 'ui-monospace, Menlo, monospace' }}>{badge.rail}</span>
                                        <span className="flex flex-col gap-[2.7px] min-w-0">
                                            <span className="text-[0.8438rem]" style={{ color: PALETTE.textBody }}>{r.title}</span>
                                            <span className="text-xs" style={{ color: PALETTE.textMuted }}>
                                                {r.neededBy
                                                    ? `Needed ${new Date(r.neededBy).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
                                                    : 'No date'}
                                                {r.attachmentCount > 0 ? ` · ${r.attachmentCount} file${r.attachmentCount === 1 ? '' : 's'}` : ''}
                                            </span>
                                            {/*
                                                Shown in full rather than truncated. A client told
                                                "no" with no explanation re-submits the same
                                                request or sends a message asking why.
                                            */}
                                            {r.status === 'rejected' && r.rejectionReason && (
                                                <span className="text-xs mt-0.5" style={{ color: PALETTE.amberValue }}>
                                                    {r.rejectionReason}
                                                </span>
                                            )}
                                        </span>
                                        <span />
                                        <span className="justify-self-start text-[0.7188rem] font-semibold rounded-md px-[9px] py-1" style={{ background: badge.bg, color: badge.color }}>{badge.label}</span>
                                        <span className="text-[0.7813rem]" style={{ color: PALETTE.textMuted }}>{badge.note}</span>
                                        <span className="text-xs text-right" style={{ color: PALETTE.textMuted }}>{relativeRequestTime(r.requestedAt)}</span>
                                        <span />
                                    </div>
                                );
                            })}
                            </div>
                        </div>
                    )}

                    <div className="rounded-[10px]" style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.border}`, padding: '3.6px 21.6px 5.4px' }}>
                        <div className="overflow-x-auto">
                            <div className="min-w-[684px]">
                                <TableHeader />
                                {loading ? (
                                    <SectionEmpty>Loading your team&rsquo;s work…</SectionEmpty>
                                ) : loadError ? (
                                    <SectionEmpty>{loadError}</SectionEmpty>
                                ) : !board?.linked ? (
                                    <SectionEmpty>
                                        No Zoho project is connected to your account yet — your account manager connects one from the portal.
                                    </SectionEmpty>
                                ) : inProgress.length === 0 ? (
                                    <SectionEmpty>Nothing is in progress right now.</SectionEmpty>
                                ) : (
                                    inProgress.map((task, i) => (
                                        <TaskRow key={task.id} task={task} isFirst={i === 0} canManage={canManage} onDeliverableChange={updateDeliverable} />
                                    ))
                                )}
                            </div>
                        </div>
                    </div>
                </section>

                <section className="flex flex-col gap-3">
                    <div className="flex items-baseline gap-2.5">
                        <h2 className="m-0 text-[0.9063rem] font-semibold tracking-[-0.01em]" style={{ color: PALETTE.textTertiary }}>Coming up</h2>
                        <span className="text-[0.7813rem]" style={{ color: PALETTE.textDim }}>
                            {(() => {
                                if (!comingUp.length) return 'Not started yet';
                                const recommended = comingUp.filter((t) => t.source === 'suggested').length;
                                if (recommended === 0) return 'Scheduled to start later';
                                if (recommended === comingUp.length) return 'Found in your audit, not scheduled yet';
                                return `Scheduled work, plus ${recommended} found in your audit`;
                            })()}
                        </span>
                    </div>
                    <div className="rounded-lg overflow-x-auto" style={{ border: `1px solid ${PALETTE.dividerFaint}`, background: 'rgba(255,255,255,.012)', padding: '2px 21.6px 3.6px' }}>
                        <div className="min-w-[396px]">
                            <div className="grid items-center gap-[16.2px] py-[11.7px] pb-[9px] text-[0.6875rem] tracking-[.09em]" style={{ gridTemplateColumns: COMING_UP_COLS, borderBottom: `1px solid ${PALETTE.dividerFaint}`, color: PALETTE.textDim }}>
                                <span>LIST</span><span>TASK</span><span>PRIORITY</span>
                            </div>
                            {comingUp.length === 0 ? (
                                <SectionEmpty>{board?.linked ? 'Nothing scheduled to start yet.' : ' '}</SectionEmpty>
                            ) : (
                                comingUp.map((t, i) => {
                                    const priority = badgeFor(PRIORITY_STYLE, t.priority);
                                    const suggested = t.source === 'suggested';

                                    return (
                                        <div key={t.id} className="grid items-center gap-[16.2px] py-[12.6px]" style={{ gridTemplateColumns: COMING_UP_COLS, ...(i > 0 ? dividerStyle('rgba(255,255,255,.04)') : undefined) }}>
                                            <span className="text-xs truncate" style={{ color: suggested ? PALETTE.accentLight : PALETTE.textDim }}>
                                                {suggested ? 'Recommended' : (t.tasklist || '-')}
                                            </span>
                                            <span className="text-[0.8125rem] min-w-0 truncate" style={{ color: PALETTE.textTertiary }} title={t.action || t.name}>
                                                {t.name}
                                                {/* The money is why this is worth doing — the same figure the
                                                    Dashboard already shows, so the two cannot disagree. */}
                                                {suggested && t.amount > 0 && (
                                                    <span style={{ color: PALETTE.good }}> · {money(t.amount, t.currencyCode)}</span>
                                                )}
                                            </span>
                                            {suggested ? (
                                                <span className="justify-self-start text-[0.7188rem] font-semibold rounded-md px-[9px] py-1" style={{ background: 'rgba(229, 72, 77,.13)', color: PALETTE.accentLight }}>
                                                    From your audit
                                                </span>
                                            ) : (
                                                <span className="justify-self-start text-[0.7188rem] font-semibold rounded-md px-[9px] py-1" style={{ background: priority.bg, color: priority.color }}>{t.priority || 'Normal'}</span>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </section>

                <div>
                    <button
                        type="button"
                        onClick={() => setDoneOpen((v) => !v)}
                        className="w-full flex items-center gap-3 rounded-lg cursor-pointer"
                        style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.border}`, padding: '15.3px 21.6px' }}
                    >
                        <span className="flex-1 text-left text-[0.8438rem] font-semibold" style={{ color: PALETTE.textBody }}>Completed, last 30 days</span>
                        <span className="flex-none text-[0.7813rem]" style={{ color: PALETTE.textSecondary }}>
                            {completed.length} task{completed.length === 1 ? '' : 's'}
                        </span>
                        <span className="flex-none text-[0.625rem]" style={{ color: PALETTE.textFaint, transform: doneOpen ? 'rotate(0deg)' : 'rotate(-90deg)' }}>▾</span>
                    </button>
                </div>

                {doneOpen && (
                    <div className="rounded-[10px] -mt-4" style={{ background: PALETTE.surface, border: `1px solid ${PALETTE.border}`, padding: '3.6px 21.6px 5.4px' }}>
                        {completed.length === 0 ? (
                            <SectionEmpty>Nothing was completed in the last 30 days.</SectionEmpty>
                        ) : (
                            completed.map((c, i) => (
                                <CompletedRow key={c.id} task={c} isFirst={i === 0} canManage={canManage} onDeliverableChange={updateDeliverable} />
                            ))
                        )}
                    </div>
                )}

            </div>
        </div>
    );
};

export default Status;
