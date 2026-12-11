// Small in-memory fixed-window limiter. Per-process: fine for a single instance; use a shared store (Redis) if you scale out.
const rateLimit = ({ windowMs, max, keyFrom, message }) => {
    const hits = new Map();
    const sweep = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of hits)
            if (entry.resetAt <= now)
                hits.delete(key);
    }, Math.min(windowMs, 60_000));
    sweep.unref();
    return (req, res, next) => {
        const key = `${req.ip}|${keyFrom?.(req) ?? ''}`;
        const now = Date.now();
        const entry = hits.get(key);
        if (!entry || entry.resetAt <= now) {
            hits.set(key, { count: 1, resetAt: now + windowMs });
            next();
            return;
        }
        entry.count += 1;
        if (entry.count > max) {
            res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
            res.status(429).json({ error: message || 'Too many attempts. Please wait a few minutes and try again.' });
            return;
        }
        next();
    };
};
const emailFromBody = (req) => {
    const email = req.body?.email;
    return typeof email === 'string' ? email.trim().toLowerCase().slice(0, 255) : undefined;
};

module.exports = { rateLimit, emailFromBody };
