import { useEffect, useState } from 'react';
import { Paperclip, Image as ImageIcon, FileText, FileSpreadsheet, X } from 'lucide-react';

/**
 * Choosing files, with visible proof that they were chosen.
 *
 * ── WHY THIS EXISTS AS ONE COMPONENT ──
 * The same picker was written four times by hand — both Messages composers, the ticket
 * modal and the task request form — and all four carried the identical bug: they read
 * `e.target.files` INSIDE a setState updater and cleared `e.target.value` on the next
 * line. React runs that updater later, during render, by which point the input has been
 * cleared and `files` is empty. Nothing was ever attached, and because clearing the
 * input also wipes the native "1 file selected" text, there was no feedback of any kind
 * to suggest otherwise.
 *
 * Fixed structurally rather than four times over: this component owns the input and
 * hands the caller an already-resolved array, so there is no updater for anyone to read
 * a cleared FileList inside.
 *
 * The previews are the other half, and not decoration. Clearing the input also wipes the
 * native "1 file selected" text, so the broken version gave no feedback of any kind —
 * which is exactly why it shipped. A thumbnail is the difference between a failed upload
 * you notice and one you do not.
 */

const formatBytes = (bytes) => {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
};

/** A lucide glyph for things that cannot be shown as a picture. */
const iconFor = (type = '') => {
    if (type.startsWith('image/')) return ImageIcon;
    if (type === 'application/pdf') return FileText;
    if (type.includes('sheet') || type.includes('excel') || type === 'text/csv') return FileSpreadsheet;
    if (type.includes('word') || type.includes('document')) return FileText;
    return Paperclip;
};

/**
 * Bid Bison look: a dashed upload zone (raised #1B202A, dashed #3A4352, 7.2px corners,
 * red on hover) and grey chips for what was chosen. Colours are literals so the picker
 * looks the same wherever it is mounted, inside `.bb-con` or not. `tone` is kept for the
 * callers that pass it; both tones share the one palette now.
 */
const SHARED_TONE = {
    wrap: 'border-[#3A4352] bg-[#242A35]',
    name: 'text-[#F8FAFC]',
    meta: 'text-[#9AA4B2]',
    remove: 'text-[#9AA4B2] hover:text-[#E5484D]',
    trigger: 'border-[#3A4352] bg-[#1B202A] text-[#D5DAE1] hover:border-[#E5484D] hover:text-[#F2686C]',
};
const TONES = {
    dark: SHARED_TONE,
    client: SHARED_TONE,
};

const AttachmentPicker = ({
    files = [],
    onChange,
    disabled = false,
    max = 5,
    tone = 'dark',
    label = 'Attach files',
}) => {
    const styles = TONES[tone] || TONES.dark;
    const [previews, setPreviews] = useState([]);

    /**
     * Object URLs must be revoked, or every image a client previews stays in memory for
     * the lifetime of the page — and on a form people retry, that adds up quickly.
     * Rebuilt whenever the list changes, and torn down on unmount.
     */
    useEffect(() => {
        const urls = files.map((file) => (
            file?.type?.startsWith('image/') ? URL.createObjectURL(file) : null
        ));
        setPreviews(urls);
        return () => urls.forEach((url) => url && URL.revokeObjectURL(url));
    }, [files]);

    const pick = (event) => {
        /**
         * Resolved to a concrete array HERE, and handed to the caller already resolved.
         *
         * That is what actually fixes the original bug rather than the line order below.
         * Every call site used to do `setFiles(prev => [...prev, ...Array.from(
         * e.target.files)])` and clear the input on the next line — and React runs an
         * updater during a later render, by which point the input had been cleared and
         * `files` was empty. Owning the input here means no caller gets the chance to
         * defer that read.
         */
        const picked = Array.from(event.target.files || []);
        // Cleared so choosing the SAME file twice still fires a change event.
        event.target.value = '';
        if (picked.length === 0) return;
        onChange([...files, ...picked].slice(0, max));
    };

    const removeAt = (index) => onChange(files.filter((_, i) => i !== index));
    const atLimit = files.length >= max;

    return (
        <div className="flex flex-col gap-2">
            <label
                className={`flex w-full cursor-pointer items-center gap-2 rounded-[7.2px] border border-dashed px-3 py-2 text-[0.8125rem] font-semibold transition-colors ${styles.trigger} ${
                    disabled || atLimit ? 'pointer-events-none opacity-50' : ''
                }`}
            >
                <Paperclip className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
                <input type="file" multiple hidden disabled={disabled || atLimit} onChange={pick} />
                {/* Said plainly so the limit is known before it is hit, not after. */}
                <span className={`ml-auto text-[0.75rem] font-normal ${styles.meta}`}>
                    {files.length > 0 ? `${files.length} of ${max}` : `Up to ${max} files`}
                </span>
            </label>

            {files.length > 0 && (
                <div className="flex flex-wrap gap-2">
                    {files.map((file, i) => {
                        const FileIcon = iconFor(file.type);
                        return (
                            <div
                                key={`${file.name}-${file.size}-${i}`}
                                className={`flex items-center gap-2 rounded-[7.2px] border px-2 py-1.5 ${styles.wrap}`}
                            >
                                {previews[i] ? (
                                    // The actual picture. The point of the whole component:
                                    // seeing the file is what proves it was attached.
                                    <img
                                        src={previews[i]}
                                        alt=""
                                        className="h-9 w-9 shrink-0 rounded-md object-cover"
                                    />
                                ) : (
                                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#1B202A] text-[#9AA4B2]">
                                        <FileIcon className="h-4 w-4" aria-hidden="true" />
                                    </span>
                                )}

                                <span className="flex min-w-0 flex-col">
                                    <span className={`max-w-[153px] truncate text-[0.8125rem] ${styles.name}`} title={file.name}>
                                        {file.name}
                                    </span>
                                    <span className={`text-[0.75rem] ${styles.meta}`}>{formatBytes(file.size)}</span>
                                </span>

                                <button
                                    type="button"
                                    disabled={disabled}
                                    onClick={() => removeAt(i)}
                                    title="Remove"
                                    aria-label="Remove"
                                    className={`shrink-0 rounded-md p-1 leading-none transition-colors ${styles.remove} disabled:opacity-40`}
                                >
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default AttachmentPicker;
