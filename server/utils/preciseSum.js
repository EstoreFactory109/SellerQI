/**
 * Sum of doubles with compensation (Neumaier), close to Mongo's $sum (double-double summation), so sums done in
 * Node over the same days match the pipeline's to the last digit instead of drifting by float order.
 */
const preciseSum = (values) => {
    let sum = 0;
    let comp = 0;
    for (const raw of values) {
        const v = Number(raw) || 0;
        const t = sum + v;
        comp += Math.abs(sum) >= Math.abs(v) ? (sum - t) + v : (v - t) + sum;
        sum = t;
    }
    return sum + comp;
};

module.exports = { preciseSum };
