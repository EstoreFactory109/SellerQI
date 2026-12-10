/**
 * tasksExport.js
 *
 * The Tasks export for the worker: the same CSV as GET /api/pagewise/tasks/export.csv (same columns,
 * same order, same filters), written by the same TaskPageService.writeCsv, but into the export's file
 * stream instead of an HTTP response. writeCsv streams a batch at a time, so nothing is held in memory.
 */

const FILTER_KEYS = ['status', 'category', 'type', 'asin', 'q', 'highlight', 'strict'];
const MAX_FILTER_CHARS = 200;

/** Only the Tasks page's own filters, as short strings. Anything else is ignored. */
const normalizeTasksParams = (params = {}) => {
    const source = (params && params.filters && typeof params.filters === 'object') ? params.filters : {};
    const query = {};
    for (const key of FILTER_KEYS) {
        const value = source[key];
        if (value === undefined || value === null || value === '') continue;
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
        query[key] = String(value).slice(0, MAX_FILTER_CHARS);
    }
    return query;
};

/**
 * @param {object} args
 * @param {string} args.userId
 * @param {string} args.country
 * @param {string} args.region
 * @param {object} args.params          { filters }
 * @param {import('stream').Writable} args.out
 * @param {(p:{stage:string, rowsDone:number}) => void} [args.onProgress]
 * @param {object} [args.service]       test seam for TaskPageService
 * @returns {Promise<{ rows: number }>}
 */
const buildTasksExport = async ({ userId, country, region, params, out, onProgress = () => {}, service }) => {
    // eslint-disable-next-line global-require
    const TaskPageService = service || require('../../Calculations/TaskPageService.js');
    const query = normalizeTasksParams(params);

    // writeCsv only needs write() and once('drain'); count the lines passing through for progress.
    let lines = 0;
    let lastReport = 0;
    const counted = {
        write(chunk) {
            const text = typeof chunk === 'string' ? chunk : chunk.toString();
            for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) lines += 1;
            const now = Date.now();
            if (now - lastReport > 1500) {
                lastReport = now;
                onProgress({ stage: 'Tasks', rowsDone: Math.max(0, lines - 1) });
            }
            return out.write(chunk);
        },
        once: (...args) => out.once(...args),
    };

    onProgress({ stage: 'Tasks', rowsDone: 0 });
    await TaskPageService.writeCsv(userId, country, region, query, counted);
    const rows = Math.max(0, lines - 1); // minus the header line
    onProgress({ stage: 'Tasks', rowsDone: rows });
    return { rows };
};

module.exports = { buildTasksExport, normalizeTasksParams, FILTER_KEYS };
