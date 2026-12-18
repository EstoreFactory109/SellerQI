/**
 * Mongo's $round on a double: rounds the double's exact decimal value, and only an exact half goes to the even digit
 * (0.385 is stored just above .385 and rounds up; 0.495 just below and rounds down). value * 100 would lose that,
 * so the exact expansion from toFixed (which uses the exact binary value) decides.
 */
const mongoRound = (value, places) => {
    if (!Number.isFinite(value) || value === 0) return value;
    const sign = value < 0 ? -1 : 1;
    const digits = Math.min(100, places + 60);
    const exact = Math.abs(value).toFixed(digits);
    const dot = exact.indexOf('.');
    const kept = exact.slice(0, dot + 1 + places);
    const rest = exact.slice(dot + 1 + places);
    const half = '5' + '0'.repeat(rest.length - 1);
    const lastDigit = Number(kept.replace('.', '').slice(-1));
    const up = rest > half || (rest === half && lastDigit % 2 === 1);
    const base = Number(kept);
    const rounded = up ? Number((base + 10 ** -places).toFixed(places)) : base;
    return sign * rounded;
};

module.exports = { mongoRound };
