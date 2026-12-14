const fs = require("fs");
const path = require("path");

function loadJson(relativePath, fallback) {
  try {
    const fullPath = path.join(__dirname, "..", "config", relativePath);
    const raw = fs.readFileSync(fullPath, "utf8");
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

const metricsConfig = loadJson("metrics.json", { metrics: [] });
const dimensionsConfig = loadJson("dimensions.json", { dimensions: [] });

const METRICS = new Set((metricsConfig.metrics || []).map((m) => m.toLowerCase()));
const DIMENSIONS = new Set((dimensionsConfig.dimensions || []).map((d) => d.toLowerCase()));
const METRIC_ALIASES = {
  sales: "revenue",
  "total sales": "revenue",
  "gross profit": "profit",
  "net profit": "profit",
  profit: "profit",
  "ad spend": "ppc spend",
  "ppc sales": "revenue",
  "money wasted": "wasted spend",
  expenses: "expenses",
  expense: "expenses",
  expences: "expenses",
  expence: "expenses",
  "total expenses": "expenses",
  "amazon fees": "expenses",
  refunds: "refunds",
  "fba fees": "fba fees",
  "storage fees": "storage fees",
  reimbursement: "reimbursement",
  recoverable: "recoverable reimbursement"
};

function normalize(text) {
  return (text || "").toLowerCase();
}

// ── Absolute dates typed in the question ──
// The dates a seller types ("for 1 Nov 2026 to 30 Nov 2026", "Nov 1 - 30, 2026",
// "between 2026-11-01 and 2026-11-30", "for November 2026") must win over the
// Dashboard's date range. If they are not recognised here, QMate silently answers
// for the page's range, so every common way of writing a date is covered, and a
// date that is not real (31 Nov) or a range that runs backwards gives null
// rather than a guess.

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12
};
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?";
const ORD = "(?:st|nd|rd|th)?";
const YEAR = "(?:\\s*,?\\s*(\\d{4}))?";
// One date, in any of the forms below. Each form's groups are read by readDate().
const DATE_FORMS = [
  { re: `(\\d{4})-(\\d{1,2})-(\\d{1,2})`, read: (g) => [g[0], g[1], g[2]] },                // 2026-11-01
  { re: `(\\d{1,2})(?!\\d)${ORD}\\s+(?:of\\s+)?${MONTH}${YEAR}`, read: (g) => [g[2], g[1], g[0]] }, // 1 Nov 2026
  { re: `${MONTH}\\s+(\\d{1,2})(?!\\d)${ORD}${YEAR}`, read: (g) => [g[2], g[0], g[1]] },            // Nov 1, 2026
  { re: `(\\d{1,2})/(\\d{1,2})/(\\d{4})`, read: (g) => slashDate(g) }                         // 11/30/2026 (only when unambiguous)
];
const DATE = `(?:${DATE_FORMS.map((f) => f.re.replace(/\((?!\?)/g, "(?:")).join("|")})`;
const RANGE_SEP = "\\s*(?:to|until|till|through|thru|and|-)\\s*";

function pad2(n) {
  return String(n).padStart(2, "0");
}

// 11/30/2026 is clear; 11/10/2026 could be either way round, so it is not read.
function slashDate(g) {
  const a = Number(g[0]);
  const b = Number(g[1]);
  if (a > 12 && b <= 12) return [g[2], b, a];
  if (b > 12 && a <= 12) return [g[2], a, b];
  return null;
}

function monthNumber(token) {
  if (token == null) return null;
  if (/^\d+$/.test(String(token))) return Number(token);
  const key = String(token).replace(/\.$/, "").toLowerCase();
  return MONTHS[key] || MONTHS[key.slice(0, 3)] || null;
}

/** Parse one date token → { y|null, m, d } or null. */
function readDate(text) {
  const t = String(text || "").trim();
  for (const form of DATE_FORMS) {
    const m = t.match(new RegExp(`^${form.re}$`));
    if (!m) continue;
    const parts = form.read(m.slice(1));
    if (!parts) return null;
    const [y, mon, d] = parts;
    const month = monthNumber(mon);
    const day = Number(d);
    if (!month || !day) return null;
    return { y: y ? Number(y) : null, m: month, d: day };
  }
  return null;
}

function isRealDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function todayYmd(now) {
  return now.toISOString().slice(0, 10);
}

/**
 * Give a year to a date typed without one: the other end of the range's year,
 * else this year, or last year when that would put the date in the future
 * ("for November" asked in March means last November).
 */
function withYear(date, fallbackYear, now) {
  if (date.y) return date.y;
  if (fallbackYear) return fallbackYear;
  const y = now.getUTCFullYear();
  const candidate = `${y}-${pad2(date.m)}-${pad2(date.d)}`;
  return candidate > todayYmd(now) ? y - 1 : y;
}

function buildRange(start, end, raw, now) {
  const endYear = withYear(end, start.y, now);
  const startYear = withYear(start, end.y || (start.y ? null : endYear), now);
  if (!isRealDate(startYear, start.m, start.d) || !isRealDate(endYear, end.m, end.d)) return null;
  const startDate = `${startYear}-${pad2(start.m)}-${pad2(start.d)}`;
  const endDate = `${endYear}-${pad2(end.m)}-${pad2(end.d)}`;
  if (endDate < startDate) return null;
  return { type: "absolute_range", startDate, endDate, raw: raw.trim() };
}

function lastDayOfMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Find an absolute date range in free text. Returns
 * { type: 'absolute_range', startDate, endDate, raw } or null.
 * Exported so the LLM classifier's free-text range ("1 Nov 2026 to 30 Nov 2026")
 * goes through the same parser.
 */
function parseAbsoluteRange(text, now = new Date()) {
  const p = normalize(text).replace(/[–—]/g, "-");
  if (!p) return null;

  // 1. Two full dates: "[from|for|between] <date> <to|-|and|until> <date>".
  const full = p.match(new RegExp(`\\b(${DATE})${RANGE_SEP}(${DATE})(?!\\d)`));
  if (full) {
    const a = readDate(full[1]);
    const b = readDate(full[2]);
    if (a && b) {
      const r = buildRange(a, b, full[0], now);
      if (r) return r;
    }
  }

  // 2. Shared month: "1-30 Nov 2026", "1 to 30 November".
  const dayDayMonth = p.match(new RegExp(`\\b(\\d{1,2})${ORD}${RANGE_SEP}(\\d{1,2})${ORD}\\s+${MONTH}${YEAR}`));
  if (dayDayMonth) {
    const m = monthNumber(dayDayMonth[3]);
    const y = dayDayMonth[4] ? Number(dayDayMonth[4]) : null;
    const r = buildRange({ y, m, d: Number(dayDayMonth[1]) }, { y, m, d: Number(dayDayMonth[2]) }, dayDayMonth[0], now);
    if (r) return r;
  }
  // "Nov 1 - 30, 2026", "November 1 to 30".
  const monthDayDay = p.match(new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?!\\d)${ORD}${RANGE_SEP}(\\d{1,2})(?!\\d)${ORD}${YEAR}(?![\\d/-])`));
  if (monthDayDay) {
    const m = monthNumber(monthDayDay[1]);
    const y = monthDayDay[4] ? Number(monthDayDay[4]) : null;
    const r = buildRange({ y, m, d: Number(monthDayDay[2]) }, { y, m, d: Number(monthDayDay[3]) }, monthDayDay[0], now);
    if (r) return r;
  }

  // 3. "since 1 Nov 2026" → that day to today (engines cap the end at the last day of data).
  const since = p.match(new RegExp(`\\bsince\\s+(${DATE})`));
  if (since) {
    const a = readDate(since[1]);
    if (a) {
      const t = todayYmd(now);
      const [ty, tm, td] = t.split("-").map(Number);
      const r = buildRange(a, { y: ty, m: tm, d: td }, since[0], now);
      if (r) return r;
    }
  }

  // 4. One day: "on 5 Nov 2026", "for Nov 5".
  const single = p.match(new RegExp(`\\b(?:on|for)\\s+(${DATE})(?!\\s*(?:to|until|till|through|thru|-))`));
  if (single) {
    const a = readDate(single[1]);
    if (a) {
      const r = buildRange(a, { ...a }, single[0], now);
      if (r) return r;
    }
  }

  // 4b. A full date with its year, written on its own: "sales 1 Nov 2026".
  const bare = p.match(new RegExp(`\\b(${DATE})(?!\\s*(?:to|until|till|through|thru|-))`));
  if (bare) {
    const a = readDate(bare[1]);
    if (a && a.y) {
      const r = buildRange(a, { ...a }, bare[0], now);
      if (r) return r;
    }
  }

  // 5. Whole month: "November 2026", "for November", "in Nov 2026".
  const monthYear = p.match(new RegExp(`(?<!\\d(?:st|nd|rd|th)?\\s{0,3}(?:of\\s+)?)\\b(?:(?:in|for|during|of)\\s+(?:the\\s+month\\s+of\\s+)?)?${MONTH}\\s*,?\\s*(\\d{4})\\b`));
  const monthOnly = !monthYear && p.match(new RegExp(`\\b(?:in|for|during|month\\s+of)\\s+${MONTH}(?!\\s*\\d)`));
  const wm = monthYear || monthOnly;
  if (wm) {
    const m = monthNumber(wm[1]);
    if (m) {
      const y = wm[2] ? Number(wm[2]) : withYear({ y: null, m, d: 1 }, null, now);
      return {
        type: "absolute_range",
        startDate: `${y}-${pad2(m)}-01`,
        endDate: `${y}-${pad2(m)}-${pad2(lastDayOfMonth(y, m))}`,
        raw: wm[0].trim()
      };
    }
  }

  return null;
}

function extractTimeRange(prompt) {
  const p = normalize(prompt);

  const absolute = parseAbsoluteRange(p);
  if (absolute) return absolute;

  if (p.includes("today")) {
    return { type: "relative", value: "today", raw: "today" };
  }
  if (p.includes("yesterday")) {
    return { type: "relative", value: "yesterday", raw: "yesterday" };
  }
  const lastXDaysMatch = p.match(/last\s+(\d+)\s+days?/);
  if (lastXDaysMatch) {
    return {
      type: "relative",
      value: `last_${lastXDaysMatch[1]}_days`,
      raw: lastXDaysMatch[0]
    };
  }
  if (p.includes("last week")) {
    return { type: "relative", value: "last_7_days", raw: "last week" };
  }
  if (p.includes("last month")) {
    return { type: "relative", value: "last_30_days", raw: "last month" };
  }
  if (p.includes("this month")) {
    return { type: "relative", value: "this_month", raw: "this month" };
  }

  // Default: backend can decide the actual window; we still record raw phrase if any.
  return null;
}

function extractMetrics(prompt) {
  const p = normalize(prompt);
  const found = new Set();
  METRICS.forEach((metric) => {
    if (p.includes(metric)) {
      found.add(metric);
    }
  });
  Object.entries(METRIC_ALIASES).forEach(([phrase, metric]) => {
    if (p.includes(phrase)) found.add(metric);
  });
  return Array.from(found);
}

function extractDimensions(prompt) {
  const p = normalize(prompt);
  const found = [];
  DIMENSIONS.forEach((dim) => {
    if (p.includes(dim)) {
      found.push(dim);
    }
  });
  return found;
}

function extractFilters(prompt) {
  const p = normalize(prompt);
  const filters = {};

  if (p.includes("us marketplace") || p.includes("marketplace us") || p.includes("us market")) {
    filters.marketplace = "US";
  } else if (p.includes("uk marketplace") || p.includes("marketplace uk") || p.includes("uk market")) {
    filters.marketplace = "UK";
  }

  return filters;
}

function extractAsins(prompt) {
  const matches = String(prompt || "").match(/\bB0[A-Z0-9]{8,9}\b/gi) || [];
  return [...new Set(matches.map((m) => m.toUpperCase()))];
}

/**
 * Campaign-level entity extraction (QMate Ads Category C, #24-34).
 * Recognizes a campaign ID, a quoted campaign name, or an auto/manual type
 * filter. Returns `{ campaign?, campaignType? }` to merge into entities.
 */
function extractCampaign(prompt) {
  const p = String(prompt || "");
  const result = {};

  // Campaign ID pattern (10+ digit number after "campaign" keyword).
  const campaignIdMatch = p.match(/campaign\s*(?:id[:\s]*)?\s*(\d{10,})/i);
  if (campaignIdMatch) {
    result.campaign = { type: "id", campaignId: campaignIdMatch[1] };
  }

  // Quoted campaign name — either order: `campaign "Name"` or `"Name" campaign`.
  const quotedCampaignMatch =
    p.match(/(?:campaign|camp)\s+['"]([^'"]+)['"]/i) ||
    p.match(/['"]([^'"]+)['"]\s+campaign\b/i);
  if (!result.campaign && quotedCampaignMatch) {
    result.campaign = { type: "name", campaignName: quotedCampaignMatch[1] };
  }

  // Campaign type filter (auto / manual).
  const campaignTypeMatch = p.match(/\b(auto|manual)\s+campaigns?/i);
  if (!result.campaign && campaignTypeMatch) {
    result.campaignType = campaignTypeMatch[1].toLowerCase();
  }

  return result;
}

/**
 * Keyword-level entity extraction (QMate Ads Category E, #44/#45). Captures a
 * quoted keyword in a keyword/match-type context. The "keyword …", "match type
 * … 'X'", and "works best for 'X'" cues keep this from grabbing quoted campaign
 * names (which carry their own "campaign" cue).
 */
function extractKeywordText(prompt) {
  const p = String(prompt || "");
  const m =
    p.match(/keyword\s+['"]([^'"]+)['"]/i) ||
    p.match(/match\s*type\b[^'"]*['"]([^'"]+)['"]/i) ||
    p.match(/works?\s+best\s+for\s+['"]([^'"]+)['"]/i);
  return m ? m[1] : undefined;
}

const WORD_NUMBERS = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, fifty: 50, hundred: 100,
};

function parseTopN(p) {
  const digitMatch = p.match(/\btop\s+(\d+)\b/);
  if (digitMatch) return Math.max(1, Math.min(100, Number(digitMatch[1])));
  const wordMatch = p.match(/\btop\s+([a-z]+)\b/);
  if (wordMatch && WORD_NUMBERS[wordMatch[1]]) return WORD_NUMBERS[wordMatch[1]];
  return null;
}

function extractProductQuery(prompt) {
  const p = normalize(prompt);
  const asksTopSelling =
    /\b(top|best)\s+(selling|seller)\b/.test(p) ||
    /\btop\s+\d+\s+(selling|products?)\b/.test(p) ||
    /\btop\s+selling\s+products?\b/.test(p);

  const asksTopProducts =
    /\btop\s+products?\b/.test(p) ||
    /\bbest\s+products?\b/.test(p) ||
    /\bhighest\s+selling\s+products?\b/.test(p) ||
    /\bhighest\s+sales\s+products?\b/.test(p);

  // Profit-oriented rankings
  const asksMostProfitableSingle =
    /\bmost\s+profit(able)?\b/.test(p) ||
    /\bhighest\s+profit\b/.test(p) ||
    /\bbest\s+profit\b/.test(p) ||
    /\bhighest\s+grossing\s+product\b/.test(p) ||
    /\bwhich\s+product.*profit/.test(p);

  const asksTopProfitProducts =
    /\btop\s+\w+\s+(most\s+)?profit(able)?\s+products?\b/.test(p) ||
    /\btop\s+\w+\s+highest\s+profit\s+products?\b/.test(p) ||
    /\btop\s+\w+\s+grossing\s+products?\b/.test(p) ||
    /\b(highest|best)\s+profit\s+products?\b/.test(p) ||
    /\bmost\s+profitable\s+products?\b/.test(p);

  const topN = parseTopN(p);
  const asins = extractAsins(prompt);

  if (asksTopProfitProducts) {
    const limit = topN || 10;
    return { type: "top_n_products", metric: "profit", limit };
  }
  if (asksMostProfitableSingle) {
    return { type: "best_selling_product", metric: "profit", limit: 1 };
  }

  if (asksTopSelling || asksTopProducts) {
    const limit = topN || (asksTopProducts ? 10 : 1);
    const type = topN || asksTopProducts ? "top_n_products" : "best_selling_product";
    return {
      type,
      metric: "sales",
      limit
    };
  }

  if (asins.length > 0 && /\bsales?|revenue|profit|acos|roas\b/.test(p)) {
    return {
      type: "asin_metric_lookup",
      metric: /\bprofit\b/.test(p) ? "profit" : "sales",
      asins
    };
  }

  if (asins.length >= 2 && /\b(compare|comparison|vs|versus)\b/.test(p)) {
    return {
      type: "asin_compare",
      metric: /\bprofit\b/.test(p) ? "profit" : "sales",
      asins: asins.slice(0, 5)
    };
  }

  return null;
}

function extractQueryShape(prompt, productQuery) {
  const p = normalize(prompt);
  if (productQuery?.type) return productQuery.type;
  if (/\b(compare|comparison|vs|versus)\b/.test(p)) return "comparison";
  if (/\b(top|best)\b/.test(p)) return "ranking";
  if (/\bwhy|reason|root cause|how does\b/.test(p)) return "explanation";
  if (/\b(block|pause|disable|negative|add as negative|stop bidding)\b/.test(p)) return "action";
  if (/\bhow much|what is|tell me|give me\b/.test(p)) return "single_metric_lookup";
  return "generic";
}

function extract(prompt, classification) {
  const timeRange = extractTimeRange(prompt);
  const metrics = extractMetrics(prompt);
  const dimensions = extractDimensions(prompt);
  const filters = extractFilters(prompt);
  const asins = extractAsins(prompt);
  const { campaign, campaignType } = extractCampaign(prompt);
  const keywordText = extractKeywordText(prompt);
  const productQuery = extractProductQuery(prompt);
  const queryShape = extractQueryShape(prompt, productQuery);

  const entities = {
    metrics,
    dimensions,
    asins: asins.length ? asins : undefined,
    campaign: campaign || undefined,
    campaignType: campaignType || undefined,
    keywordText: keywordText || undefined,
    productQuery: productQuery || undefined,
    queryShape,
    filters: Object.keys(filters).length ? filters : undefined,
    timeRange: timeRange || undefined
  };

  return entities;
}

module.exports = {
  extract,
  parseAbsoluteRange
};

