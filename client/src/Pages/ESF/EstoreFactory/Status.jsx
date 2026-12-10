import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Plus } from 'lucide-react';
import axiosInstance from '../../../config/axios.config.js';
import { useDeliverableActions, DeliverableList, DeliverablesBar, DeliverableCount, dayLabelOf } from '../../../Components/ESF/TaskDeliverables.jsx';
import AttachmentPicker from '../../../Components/ESF/AttachmentPicker.jsx';
import { Badge, ConCard, LoadingBlock, ErrorBox, EmptyState } from '../../Admin/bbConsole.jsx';
import './status.css';

/**
 * Estore Factory > Status — the client-side counterpart of a task board, in Bid Bison's look
 * (the shared `bb-con` console styling: cards with a dashed-rule head, raised table headers,
 * dashed row rules, tinted badges).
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
    pending: { rail: 'Pending', label: 'Requested by you', note: 'Awaiting confirm', tone: 'primary' },
    accepted: { rail: 'Accepted', label: 'Accepted', note: 'Being added to your plan', tone: 'success' },
    rejected: { rail: 'Declined', label: 'Not taken on', note: 'See the note', tone: 'muted' },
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
        <div className={`flex flex-col gap-3 py-4 ${isFirst ? '' : 'border-t border-dashed border-[#3A4352]'}`}>
            <div className="flex flex-wrap items-start gap-x-5 gap-y-2">
                <div className="flex-1 min-w-[234px] flex flex-col gap-1.5">
                    <span><Badge tone="warning">{ASK_LABEL[item.kind] || ASK_LABEL.other}</Badge></span>
                    <span className="text-sm font-semibold text-[#F8FAFC]">{item.ask}</span>
                    <span className="text-[0.8125rem] text-[#9AA4B2]">
                        Blocking: {String(item.taskName || '').replace(/\s+/g, ' ').trim()}
                        {item.team ? ` · ${item.team}` : ''}
                    </span>
                </div>
                <div className="flex-none flex items-center gap-3">
                    {waitingSince(item.since) && (
                        <span className="text-[0.8125rem] text-[#F5A524]">
                            {waitingSince(item.since)}
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={() => { setOpen((v) => !v); setError(''); setNote(''); }}
                        className={open ? 'bb-btn-gray px-3.5 py-1.5 text-[0.8125rem]' : 'bb-btn-light'}
                    >
                        {open ? 'Cancel' : replies.length > 0 ? 'Send more' : 'Respond'}
                    </button>
                </div>
            </div>

            {/* Their own earlier replies. Shown because the ask itself stays put until
                the next nightly sync re-reads the thread, and without this the page
                would keep asking for something they already sent. */}
            {replies.length > 0 && (
                <div className="bb-con-box flex flex-col gap-2 px-4 py-3">
                    {replies.map((reply, i) => (
                        <div key={i} className="flex flex-col gap-0.5">
                            <span className="text-[0.8125rem] font-semibold text-[#12B76A]">
                                You replied {repliedWhen(reply.at)}
                            </span>
                            {reply.text && (
                                <span className="text-sm whitespace-pre-wrap text-[#D5DAE1]">{reply.text}</span>
                            )}
                            {reply.attachments?.length > 0 && (
                                <span className="text-[0.8125rem] text-[#6F7887]">
                                    Sent: {reply.attachments.join(', ')}
                                </span>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {open && (
                <div className="flex flex-col gap-3">
                    <textarea
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        rows={3}
                        placeholder="Add anything your team should know…"
                        className="w-full px-3 py-2.5 resize-y"
                    />

                    {files.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {files.map((file, i) => (
                                <span
                                    key={`${file.name}-${i}`}
                                    className="bb-con-box flex items-center gap-2 text-[0.8125rem] px-2.5 py-1 text-[#D5DAE1]"
                                >
                                    {file.name}
                                    <button
                                        type="button"
                                        aria-label={`Remove ${file.name}`}
                                        onClick={() => setFiles((current) => current.filter((_, idx) => idx !== i))}
                                        className="text-[#9AA4B2] hover:text-[#F8FAFC]"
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
                            <label className="bb-btn-gray px-3.5 py-2 text-[0.8125rem] cursor-pointer inline-flex items-center">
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
                            className="bb-btn-primary"
                        >
                            {sending ? 'Sending…' : 'Send to team'}
                        </button>
                        <span className="text-[0.8125rem] text-[#6F7887]">
                            {canAttachFiles
                                ? 'Goes straight onto this task in your project.'
                                : 'Goes straight onto this task. To send files, reply to your account manager.'}
                        </span>
                    </div>

                    {error && <span className="text-sm text-[#F2686C]">{error}</span>}
                    {note && <span className="text-sm text-[#F5A524]">{note}</span>}
                </div>
            )}
        </div>
    );
};

/** Zoho portals name their own statuses (this one uses Open/Content/Design), so
 *  the badge falls back to neutral for anything not explicitly mapped rather
 *  than crashing on an unknown key. */
const PRIORITY_TONE = {
    none: 'muted',
    low: 'muted',
    medium: 'muted',
    high: 'warning',
};
const toneFor = (map, value) => map[String(value || '').toLowerCase()] || 'muted';

/** Task tables: list, task, priority, status, team, updated, open arrow. */
const TASK_COLS = 7;

/**
 * Coming up carries neither a start date nor a team.
 *
 * A task leaves this list the moment it starts, so "starts" only ever says "later"
 * and the team that will pick it up is not settled until then — both columns were
 * a dash or a guess. The audit recommendations below have neither by definition.
 */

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
    <Badge
        tone="primary"
        className="flex-none"
        title="Your tasks from SellerQI that the team is fixing under this package"
    >
        {fixIt.done} of {fixIt.total} done
    </Badge>
) : null);

/** The seller's tasks under a Fix it task, open ones first. */
const FixItSubtaskList = ({ fixIt }) => (fixIt && fixIt.subtasks?.length ? (
    <div className="bb-con-box p-4">
        <p className="m-0 mb-2.5 text-sm font-semibold text-[#F8FAFC]">
            Your tasks in this package — {fixIt.done} of {fixIt.total} done
        </p>
        <ul className="m-0 p-0 list-none flex flex-col gap-2">
            {fixIt.subtasks.map((sub) => (
                <li key={sub.id} className={`flex items-start gap-2 text-sm ${sub.done ? 'text-[#6F7887]' : 'text-[#D5DAE1]'}`}>
                    <span aria-hidden="true" className={sub.done ? 'text-[#12B76A]' : 'text-[#6F7887]'}>{sub.done ? '✓' : '○'}</span>
                    <span className={sub.done ? 'line-through' : ''}>{sub.name}</span>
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
        <div className="flex flex-col gap-4">
            <FixItSubtaskList fixIt={task.fixIt} />
            {dayWise ? (
                <div className="bb-con-box p-4">
                    {dayWise.days.map((day, i) => {
                        const isLatest = i === dayWise.days.length - 1;
                        return (
                            <div key={i} className="flex gap-3">
                                <div className="flex-none w-[8.1px] flex flex-col items-center">
                                    <span className={`esf-day-dot ${isLatest ? 'esf-day-dot--latest' : ''}`} />
                                    {!isLatest && <span className="esf-day-line" />}
                                </div>
                                <div className={`flex-1 min-w-0 ${isLatest ? '' : 'pb-4'}`}>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <span className={`text-sm font-semibold ${isLatest ? 'text-[#F2686C]' : 'text-[#9AA4B2]'}`}>
                                            {day.label}
                                        </span>
                                        {isLatest && <Badge tone="primary">Latest</Badge>}
                                    </div>
                                    <p className={`m-0 mt-1 text-sm leading-[1.6] ${isLatest ? 'text-[#F8FAFC]' : 'text-[#9AA4B2]'}`}>
                                        {day.text}
                                    </p>
                                    <DeliverableList items={forDay(day.label)} canManage={canManage} actions={actions} compact />
                                </div>
                            </div>
                        );
                    })}
                    {dayWise.note && (
                        <p className="m-0 pl-5 pt-2 text-[0.8125rem] italic text-[#6F7887]">{dayWise.note}</p>
                    )}
                </div>
            ) : task.summary ? (
                <div className="bb-con-box p-4">
                    <p className="m-0 text-sm leading-[1.65] whitespace-pre-line text-[#D5DAE1]">
                        {task.summary}
                    </p>
                </div>
            ) : deliverables.length === 0 ? (
                <p className="m-0 text-sm text-[#6F7887]">No updates on this task yet.</p>
            ) : null}

            {deliverables.length > 0 && (
                <div className="bb-con-box flex flex-col gap-3 p-4">
                    <DeliverablesBar task={task} items={deliverables} actions={actions} />
                    <DeliverableList items={rest} canManage={canManage} actions={actions} />
                    {rest.length === 0 && (
                        <span className="text-[0.8125rem] text-[#6F7887]">Each file is shown under the day it was delivered.</span>
                    )}
                </div>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.8125rem] text-[#6F7887]">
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

const Chevron = ({ open }) => (
    <ChevronDown className={`esf-chevron h-4 w-4 ${open ? '' : 'esf-chevron--closed'}`} aria-hidden="true" />
);

/** Opens/closes on Enter or Space as well as click, so a row is as usable by keyboard as by mouse. */
const rowToggle = (setOpen, enabled = true) => ({
    role: enabled ? 'button' : undefined,
    tabIndex: enabled ? 0 : undefined,
    onClick: () => enabled && setOpen((v) => !v),
    onKeyDown: (e) => { if (enabled && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen((v) => !v); } },
});

/** A completed task: one line, expanding to its summary and what was delivered. */
const CompletedRow = ({ task, canManage, onDeliverableChange }) => {
    const [open, setOpen] = useState(false);
    const deliverables = task.deliverables || [];
    const expandable = Boolean(task.summary) || deliverables.length > 0;
    return (
        <>
            <tr {...rowToggle(setOpen, expandable)}>
                <td>
                    <span className="flex items-center gap-2 min-w-0">
                        <span className="min-w-0 truncate text-sm text-[#D5DAE1]" title={task.name}>{task.name}</span>
                        <DeliverableCount items={deliverables} />
                    </span>
                </td>
                <td className="text-sm text-[#9AA4B2]">{task.team || ''}</td>
                <td className="text-sm text-[#9AA4B2] whitespace-nowrap">Completed {shortDate(task.updatedAt) || '-'}</td>
                <td className="w-8 text-right">{expandable ? <Chevron open={open} /> : null}</td>
            </tr>
            {open && (
                <tr className="esf-detail">
                    <td colSpan={4}>
                        <TaskDetail task={task} canManage={canManage} onDeliverableChange={onDeliverableChange} />
                    </td>
                </tr>
            )}
        </>
    );
};

/**
 * One task row, expanding to the AI progress summary of its Zoho discussion.
 *
 * The raw thread is never sent to the browser — it is the agency's internal
 * chatter. The server ships a summary generated at sync time plus a count, so
 * the client sees what happened without reading how it was discussed.
 */
const TaskRow = ({ task, canManage, onDeliverableChange }) => {
    const [open, setOpen] = useState(false);
    const deliverables = task.deliverables || [];
    const hasDetail = Boolean(task.summary) || task.updateCount > 0 || deliverables.length > 0;

    return (
        <>
            <tr {...rowToggle(setOpen)}>
                {/* Zoho task ids are 19-digit numbers — useless in a narrow column.
                    The task list ("Meta", "TikTok", "Google") is the short, real,
                    meaningful identifier in this portal. */}
                <td className="text-sm text-[#9AA4B2] whitespace-nowrap">{task.tasklist || '-'}</td>
                <td>
                    <span className="flex items-center gap-2 min-w-0">
                        <span className="min-w-0 truncate text-sm text-[#F8FAFC]" title={task.name}>{task.name}</span>
                        <FixItProgressPill fixIt={task.fixIt} />
                        <DeliverableCount items={deliverables} />
                    </span>
                </td>
                <td><Badge tone={toneFor(PRIORITY_TONE, task.priority)}>{task.priority || 'Normal'}</Badge></td>
                <td><Badge tone="success" className="max-w-full truncate">{task.status || '-'}</Badge></td>
                {/* The team handling it, never the individual — see the note on
                    ZohoProjectTaskModel.team. */}
                <td>
                    <span className="flex items-center gap-2 min-w-0">
                        <span className="esf-team-dot" />
                        <span className="text-sm truncate text-[#D5DAE1]">{task.team || '-'}</span>
                    </span>
                </td>
                <td className="text-sm text-[#9AA4B2] whitespace-nowrap text-right">{relativeTime(task.updatedAt)}</td>
                <td className="w-8 text-right">{hasDetail ? <Chevron open={open} /> : null}</td>
            </tr>

            {open && (
                <tr className="esf-detail">
                    <td colSpan={TASK_COLS}>
                        <TaskDetail task={task} canManage={canManage} onDeliverableChange={onDeliverableChange} />
                    </td>
                </tr>
            )}
        </>
    );
};

const Metric = ({ label, value, sub }) => (
    <div className="bb-con-card esf-metric">
        <p className="esf-metric-label">{label}</p>
        <p className="esf-metric-value">{value}</p>
        <p className="esf-metric-sub">{sub}</p>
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

    const comingUpNote = (() => {
        if (!comingUp.length) return 'Not started yet';
        const recommended = comingUp.filter((t) => t.source === 'suggested').length;
        if (recommended === 0) return 'Scheduled to start later';
        if (recommended === comingUp.length) return 'Found in your audit, not scheduled yet';
        return `Scheduled work, plus ${recommended} found in your audit`;
    })();

    const showMetrics = !loading && !loadError && Boolean(board?.linked);

    return (
        /* flex-1 rather than min-h-full: a percentage min-height against an auto-height
           parent resolves to nothing, which is why the background used to stop partway
           down an empty page. The layout marks this route as filling the viewport, so
           the parent is a flex column and this grows into it. The page title lives in the
           top bar, so this opens with a compact muted line rather than a heading. */
        <div className="bb-con esf-status flex w-full flex-1 flex-col gap-5 p-3">
            <p className="m-0 text-sm text-[#9AA4B2]">
                Everything your eStore Factory team is working on
                {board?.projectName ? ` in ${board.projectName}` : ''}.
                {/* Said out loud because this is a nightly sync — showing day-old
                    work as if it were live would be worse than admitting the lag. */}
                {board?.syncedAt && (
                    <span className="text-[#6F7887]"> Updated {relativeTime(board.syncedAt)}.</span>
                )}
            </p>

            {board?.readOnly && (
                <div role="status" className="bb-con-box px-4 py-3 text-sm text-[#D5DAE1]">
                    Your Fix it package has ended. This is the record of what the team did for you — buy a package again from the Tasks page to have them pick up more.
                </div>
            )}

            {showMetrics && (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                    <Metric
                        label="In progress"
                        value={inProgress.length}
                        sub={`task${inProgress.length === 1 ? '' : 's'} your team is handling`}
                    />
                    <Metric label="Coming up" value={comingUp.length} sub={comingUpNote} />
                    <Metric
                        label="Waiting on you"
                        value={board?.readOnly ? 0 : waitingOnYou.length}
                        sub={!board?.readOnly && waitingOnYou.length > 0 ? 'Work is paused until these come back' : 'Nothing needed from you'}
                    />
                    <Metric label="Completed" value={completed.length} sub="in the last 30 days" />
                </div>
            )}

            {/* Only rendered when something is actually outstanding — an
                empty "Waiting on you" card reads as a warning about
                nothing. */}
            {waitingOnYou.length > 0 && !board?.readOnly && (
                <ConCard
                    title="Waiting on you"
                    subtitle={waitingOnYou.length === 1
                        ? 'Work is paused until this comes back'
                        : `Work is paused on ${waitingOnYou.length} items until these come back`}
                    right={<Badge tone="warning">{waitingOnYou.length} open</Badge>}
                    bodyClassName="px-5 pb-1"
                >
                    {waitingOnYou.map((item, i) => (
                        <WaitingItem
                            key={`${item.taskId}-${i}`}
                            item={item}
                            isFirst={i === 0}
                            onReplied={recordReply}
                            canAttachFiles={Boolean(board?.canAttachFiles)}
                        />
                    ))}
                    {/* The ask stays listed until the next nightly sync re-reads the
                        thread and decides it is satisfied — said out loud so a client
                        who just replied does not think it failed to register. */}
                    <p className="m-0 border-t border-dashed border-[#3A4352] py-4 text-[0.8125rem] text-[#6F7887]">
                        Replies go straight to your team on the task. Items clear from this list after tonight&apos;s update.
                    </p>
                </ConCard>
            )}

            <ConCard
                title="In progress"
                subtitle={loading ? 'Loading…' : `${inProgress.length} task${inProgress.length === 1 ? '' : 's'} · your team is handling these`}
                right={!board?.readOnly ? (
                    <button type="button" onClick={() => setFormOpen((v) => !v)} className="bb-btn-primary">
                        <Plus className="h-4 w-4" aria-hidden="true" /> Request a task
                    </button>
                ) : null}
                bodyClassName="px-5 py-3"
            >
                {loading ? (
                    <LoadingBlock label="Loading your team’s work…" />
                ) : loadError ? (
                    <ErrorBox message={loadError} onRetry={loadBoard} className="my-3" />
                ) : !board?.linked ? (
                    <EmptyState className="my-3">
                        No Zoho project is connected to your account yet — your account manager connects one from the portal.
                    </EmptyState>
                ) : inProgress.length === 0 ? (
                    <EmptyState className="my-3">Nothing is in progress right now.</EmptyState>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[720px]">
                            <thead>
                                <tr>
                                    <th className="text-left">List</th>
                                    <th className="text-left">Task</th>
                                    <th className="text-left">Priority</th>
                                    <th className="text-left">Status</th>
                                    <th className="text-left">Team</th>
                                    <th className="text-right">Updated</th>
                                    <th />
                                </tr>
                            </thead>
                            <tbody>
                                {inProgress.map((task) => (
                                    <TaskRow key={task.id} task={task} canManage={canManage} onDeliverableChange={updateDeliverable} />
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </ConCard>

            {formOpen && (
                <ConCard
                    title="Request a task"
                    subtitle="Your account manager reviews requests and confirms the timeline."
                    bodyClassName="flex flex-col gap-4 p-5"
                >
                    <div className="flex flex-col md:flex-row gap-4">
                        <label className="flex-1 flex flex-col gap-1.5">
                            <span className="text-sm font-semibold text-[#F8FAFC]">What do you need</span>
                            <input
                                value={name}
                                disabled={sendingRequest}
                                maxLength={150}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. Add a size chart to the mixing bowl listing"
                                className="w-full h-10 px-3"
                            />
                        </label>
                        <label className="md:flex-none md:w-[198px] flex flex-col gap-1.5">
                            <span className="text-sm font-semibold text-[#F8FAFC]">Needed by</span>
                            <input
                                type="date"
                                value={due}
                                disabled={sendingRequest}
                                onChange={(e) => setDue(e.target.value)}
                                className="w-full h-10 px-3"
                                style={{ colorScheme: 'dark' }}
                            />
                        </label>
                    </div>

                    <label className="flex flex-col gap-1.5">
                        <span className="text-sm font-semibold text-[#F8FAFC]">Details</span>
                        <textarea
                            rows={4}
                            value={description}
                            disabled={sendingRequest}
                            maxLength={5000}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="What needs doing, which products or ASINs it affects, and anything your team should know before starting."
                            className="w-full px-3 py-2.5 leading-relaxed resize-none"
                        />
                    </label>

                    <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-semibold text-[#F8FAFC]">Documents (optional)</span>
                        <AttachmentPicker
                            files={reqFiles}
                            onChange={setReqFiles}
                            disabled={sendingRequest}
                            tone="client"
                            label="Choose documents"
                        />
                    </div>

                    {requestError && <div className="bb-alert" role="alert">{requestError}</div>}

                    <div className="flex gap-3 items-center">
                        <button
                            type="button"
                            onClick={addTask}
                            disabled={sendingRequest || !name.trim() || !description.trim()}
                            className="bb-btn-primary"
                        >
                            {sendingRequest ? 'Sending…' : 'Send request'}
                        </button>
                        <button
                            type="button"
                            disabled={sendingRequest}
                            onClick={() => setFormOpen(false)}
                            className="bb-btn-gray px-4 py-2 text-sm disabled:opacity-40"
                        >
                            Cancel
                        </button>
                    </div>
                </ConCard>
            )}

            {requests.length > 0 && (
                <ConCard title="Your requests" subtitle="Tasks you asked the team to take on" bodyClassName="px-5 py-3">
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[720px]">
                            <thead>
                                <tr>
                                    <th className="text-left">Status</th>
                                    <th className="text-left">Request</th>
                                    <th className="text-left">Decision</th>
                                    <th className="text-left">Note</th>
                                    <th className="text-right">Requested</th>
                                </tr>
                            </thead>
                            <tbody>
                                {requests.map((r, i) => {
                                    const badge = REQUEST_BADGE[r.status] || REQUEST_BADGE.pending;
                                    return (
                                        <tr key={r.id || i}>
                                            <td className="text-sm text-[#9AA4B2] whitespace-nowrap">{badge.rail}</td>
                                            <td>
                                                <span className="flex flex-col gap-0.5 min-w-0">
                                                    <span className="text-sm font-semibold text-[#F8FAFC]">{r.title}</span>
                                                    <span className="text-[0.8125rem] text-[#6F7887]">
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
                                                        <span className="text-[0.8125rem] mt-0.5 text-[#F5A524]">
                                                            {r.rejectionReason}
                                                        </span>
                                                    )}
                                                </span>
                                            </td>
                                            <td><Badge tone={badge.tone}>{badge.label}</Badge></td>
                                            <td className="text-sm text-[#9AA4B2]">{badge.note}</td>
                                            <td className="text-sm text-[#9AA4B2] whitespace-nowrap text-right">{relativeRequestTime(r.requestedAt)}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </ConCard>
            )}

            {/* Nothing to say about the queue until a project is connected. */}
            {board?.linked && (
            <ConCard title="Coming up" subtitle={comingUpNote} bodyClassName="px-5 py-3">
                {comingUp.length === 0 ? (
                    <EmptyState className="my-3">Nothing scheduled to start yet.</EmptyState>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[480px]">
                            <thead>
                                <tr>
                                    <th className="text-left">List</th>
                                    <th className="text-left">Task</th>
                                    <th className="text-left">Priority</th>
                                </tr>
                            </thead>
                            <tbody>
                                {comingUp.map((t) => {
                                    const suggested = t.source === 'suggested';

                                    return (
                                        <tr key={t.id}>
                                            <td className={`text-sm whitespace-nowrap ${suggested ? 'text-[#F2686C]' : 'text-[#9AA4B2]'}`}>
                                                {suggested ? 'Recommended' : (t.tasklist || '-')}
                                            </td>
                                            <td className="text-sm text-[#D5DAE1]" title={t.action || t.name}>
                                                {t.name}
                                                {/* The money is why this is worth doing — the same figure the
                                                    Dashboard already shows, so the two cannot disagree. */}
                                                {suggested && t.amount > 0 && (
                                                    <span className="text-[#12B76A]"> · {money(t.amount, t.currencyCode)}</span>
                                                )}
                                            </td>
                                            <td>
                                                {suggested ? (
                                                    <Badge tone="primary">From your audit</Badge>
                                                ) : (
                                                    <Badge tone={toneFor(PRIORITY_TONE, t.priority)}>{t.priority || 'Normal'}</Badge>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </ConCard>
            )}

            <section className="bb-con-card">
                <button
                    type="button"
                    onClick={() => setDoneOpen((v) => !v)}
                    aria-expanded={doneOpen}
                    className="esf-card-toggle"
                >
                    <span className="flex-1 min-w-0">
                        <span className="bb-con-title block">Completed, last 30 days</span>
                    </span>
                    <Badge tone="muted">
                        {completed.length} task{completed.length === 1 ? '' : 's'}
                    </Badge>
                    <Chevron open={doneOpen} />
                </button>

                {doneOpen && (
                    <div className="px-5 pb-3 pt-1 border-t border-dashed border-[#3A4352]">
                        {completed.length === 0 ? (
                            <EmptyState className="my-3">Nothing was completed in the last 30 days.</EmptyState>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full min-w-[480px]">
                                    <thead>
                                        <tr>
                                            <th className="text-left">Task</th>
                                            <th className="text-left">Team</th>
                                            <th className="text-left">Completed</th>
                                            <th />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {completed.map((c) => (
                                            <CompletedRow key={c.id} task={c} canManage={canManage} onDeliverableChange={updateDeliverable} />
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}
            </section>
        </div>
    );
};

export default Status;
