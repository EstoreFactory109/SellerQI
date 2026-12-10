const ReviewOrder = require("../../models/review/ReviewOrderModel");
const ReviewOrderItem = require("../../models/review/ReviewOrderItemModel");
const User = require("../../models/user-auth/userModel");

const DAY_MS = 24 * 60 * 60 * 1000;
// No delivery date is stored, so the request window (5-30 days after delivery) is
// placed from the order date: it has closed for an order about 35 days old.
const WINDOW_CLOSED_AFTER_DAYS = 35;
// Eligibility goes stale as the window moves; only a recent check counts as "now".
const ELIGIBILITY_FRESH_DAYS = 3;

// The window the sender works in (Services/review/orders.js), by order age.
const { ORDER_CONFIG } = require("../../Services/review/orders.js");
const { isPermanentRefusal } = require("../../Services/review/reviewRequestEligibility.js");

/**
 * Pure: what SellerQI knows about whether a request can be sent, as three states:
 * - "eligible":   Amazon said a request can be sent
 * - "ineligible": Amazon was asked and said no (or answered with an error)
 * - "unchecked":  Amazon has not been asked about this order yet
 * `canRequestReview` alone cannot tell the last two apart (both are falsy), which made
 * never-checked orders look like "Amazon said no".
 * @param {Object} order - ReviewOrder fields
 * @returns {"eligible"|"ineligible"|"unchecked"}
 */
function reviewEligibilityState(order) {
  if (order?.canRequestReview === true) return "eligible";
  if (order?.eligibilityLastCheckedAt) return "ineligible";
  return "unchecked";
}

/**
 * Pure: the item count to show for an order, or null when it is not known yet.
 * `itemCount` starts at 0 and is filled in later by the item backfill (a capped, best-effort
 * pass), so 0 with no `itemsFetchedAt` means "not loaded", not "no items". Showing it as 0
 * was wrong: an order always has at least one item. A positive count is always real (the
 * older ingestion path stored it without `itemsFetchedAt`).
 * @param {Object} order - ReviewOrder fields (itemCount, itemsFetchedAt)
 * @returns {number|null}
 */
function reviewItemCount(order) {
  const n = Number(order?.itemCount);
  if (Number.isFinite(n) && n > 0) return n;
  return order?.itemsFetchedAt ? 0 : null;
}

/**
 * Pure: has the request window closed for this order for good? True when the order is older
 * than the sender's age ceiling and nothing was sent or can be. Used to say "Window closed"
 * instead of "Not eligible yet", which wrongly suggests it will become eligible later.
 * @param {Object} order - ReviewOrder fields
 * @param {{now?: Date}} [ctx]
 * @returns {boolean}
 */
function reviewWindowClosed(order, { now = new Date() } = {}) {
  if (!order?.purchaseDate) return false;
  if (order.canRequestReview === true || order.reviewRequestStatus === "sent") return false;
  const ageDays = (now.getTime() - new Date(order.purchaseDate).getTime()) / DAY_MS;
  return ageDays > ORDER_CONFIG.maxOrderAgeDays;
}

/** Statuses of an order no request has gone out for. */
const NEVER_SENT = ["not_requested", "queued", "failed"];

/**
 * Mongo criteria for "Eligible right now": Amazon allows a request (a recent check) and none
 * was sent. The one definition behind both the "Eligible right now" box and the "Can be sent"
 * list, so the number on the box is the number of rows the list shows.
 * @param {Date} now
 * @returns {Object}
 */
function eligibleNowCriteria(now) {
  return {
    purchaseDate: { $gte: new Date(now.getTime() - 45 * DAY_MS) },
    canRequestReview: true,
    reviewRequestStatus: { $in: NEVER_SENT },
    eligibilityLastCheckedAt: { $gte: new Date(now.getTime() - ELIGIBILITY_FRESH_DAYS * DAY_MS) },
  };
}

/**
 * Pure: why a review request can't be sent for this order, in the seller's words, or
 * null when it can. Amazon gives a reason only for some orders (as an error on the
 * eligibility check); otherwise the reason comes from what SellerQI knows: the order's
 * age and whether it was checked with Amazon (eligibility is checked daily for orders
 * 5-45 days old, whether or not auto-send is on; only the sending needs auto-send).
 * @param {Object} order - ReviewOrder fields
 * @param {{now?: Date, autoSend?: boolean}} [ctx]
 * @returns {string|null}
 */
function reviewIneligibleReason(order, { now = new Date(), autoSend = false } = {}) {
  if (!order) return null;
  if (order.reviewRequestStatus === "sent") {
    const at = order.reviewRequestLastSentAt ? new Date(order.reviewRequestLastSentAt) : null;
    return at ? `Already requested on ${at.toISOString().slice(0, 10)}` : "Already requested";
  }
  if (order.reviewRequestStatus === "failed") {
    return `Sending failed${order.reviewRequestError ? `: ${String(order.reviewRequestError).slice(0, 140)}` : ""}`;
  }
  if (order.canRequestReview === true) return null;

  const error = String(order.eligibilityResponse?.errors?.[0]?.message || "");
  if (isPermanentRefusal(order.eligibilityResponse)) return "Multi-channel order: Amazon doesn't allow review requests";
  if (/denied|unauthori[sz]ed/i.test(error)) return "Amazon refused access for this account";
  if (error) return `Amazon said: ${error.slice(0, 140)}`;

  const ageDays = order.purchaseDate ? (now.getTime() - new Date(order.purchaseDate).getTime()) / DAY_MS : null;
  if (ageDays !== null && ageDays < ORDER_CONFIG.minOrderAgeDays) return "Too early: requests open 5 days after delivery";
  if (ageDays !== null && ageDays > ORDER_CONFIG.maxOrderAgeDays) return "Past the request window (Amazon closes it 30 days after delivery)";
  if (order.eligibilityLastCheckedAt) {
    return "Amazon allows no request for this order right now (already requested in Seller Central, or not delivered yet)";
  }
  return autoSend
    ? "Waiting for SellerQI's next check with Amazon"
    : "Waiting for SellerQI's next check with Amazon. Turn on Auto review requests to have eligible orders sent automatically";
}

/**
 * Pure: new ratings between two weekly snapshots.
 * - Variations share one rating count, so each (before, after) pair counts once
 *   (seen live: 30 variations all 180 -> 193 is 13 new ratings, not 390).
 * - A product missing from either snapshot, or at 0 before, is skipped (unknown).
 * - A jump no real listing makes in a month (to over 1.5x + 50) is a scrape of a
 *   different listing (seen live: 214 -> 32,887) and is skipped.
 * @returns {number}
 */
function newRatingsBetween(base, latest) {
  const before = new Map((base?.Products || []).map((p) => [p.asin, Number(p.product_num_ratings)]));
  const pairs = new Set();
  for (const p of latest?.Products || []) {
    const now = Number(p?.product_num_ratings);
    const was = before.get(p?.asin);
    if (!Number.isFinite(now) || !Number.isFinite(was) || !(was > 0) || !(now > was)) continue;
    if (now > was * 1.5 + 50) continue;
    pairs.add(`${was}>${now}`);
  }
  let total = 0;
  for (const pair of pairs) {
    const [was, now] = pair.split('>').map(Number);
    total += now - was;
  }
  return total;
}

/**
 * GET /api/review/recent-orders
 * Query params: page, limit
 *
 * Returns paginated recent orders for the current user with minimal fields.
 * Assumes auth + location middleware have set:
 * - req.userId
 * - req.country
 * - req.region
 */
const getRecentOrders = async (req, res) => {
  try {
    const userId = req.userId;
    const { country, region } = req;

    if (!userId || !country || !region) {
      return res.status(400).json({
        success: false,
        error: "Missing user context (userId, country, region).",
      });
    }

    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
    const skip = (page - 1) * limit;

    const baseFilter = {
      User: userId,
      country,
      region,
      isArchived: false,
    };
    // `filter=eligible`: only orders a request can be sent for now, oldest first so the ones
    // whose window closes soonest come first. Otherwise every order, newest first.
    const onlyEligible = req.query.filter === "eligible";
    const now = new Date();
    const filter = onlyEligible ? { ...baseFilter, ...eligibleNowCriteria(now) } : baseFilter;

    const [rawOrders, total, owner] = await Promise.all([
      // Order date only: the { User, country, region, purchaseDate } index serves it.
      // A createdAt tie-breaker forced an in-memory sort of every order (14 s on a
      // 615k-order account; 52 ms without it).
      ReviewOrder.find(filter)
        .sort({ purchaseDate: onlyEligible ? 1 : -1 })
        .skip(skip)
        .limit(limit)
        .select({
          amazonOrderId: 1,
          purchaseDate: 1,
          orderStatus: 1,
          orderTotalAmount: 1,
          orderTotalCurrencyCode: 1,
          itemCount: 1,
          itemsFetchedAt: 1,
          canRequestReview: 1,
          reviewRequestStatus: 1,
          reviewRequestLastSentAt: 1,
          reviewRequestError: 1,
          eligibilityLastCheckedAt: 1,
          "eligibilityResponse.errors": 1,
        })
        .lean(),
      ReviewOrder.countDocuments(filter),
      User.findById(userId).select({ reviewRequestAuthStatus: 1 }).lean(),
    ]);

    // Each order carries why it can't be sent (null when it can); the raw Amazon
    // answer stays on the server.
    const autoSend = !!owner?.reviewRequestAuthStatus;
    const orders = rawOrders.map(({ eligibilityResponse, eligibilityLastCheckedAt, reviewRequestError, itemsFetchedAt, ...o }) => ({
      ...o,
      // null = not loaded yet (shown as "—"), never a made-up 0
      itemCount: reviewItemCount({ itemCount: o.itemCount, itemsFetchedAt }),
      windowClosed: reviewWindowClosed(o, { now }),
      eligibilityState: reviewEligibilityState({ ...o, eligibilityLastCheckedAt }),
      notEligibleReason: reviewIneligibleReason(
        { ...o, eligibilityResponse, eligibilityLastCheckedAt, reviewRequestError },
        { now, autoSend }
      ),
    }));

    const totalPages = Math.ceil(total / limit) || 1;

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
      orders,
    });
  } catch (error) {
    console.error("❌ Error in getRecentOrders:", error.message);
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to fetch recent orders",
    });
  }
};

/**
 * GET /api/review/order-items/:amazonOrderId
 * Query params: page, limit
 *
 * Returns paginated items for a specific order.
 * Only fetches essential display fields.
 */
const getOrderItems = async (req, res) => {
  try {
    const userId = req.userId;
    const { amazonOrderId } = req.params;

    if (!userId || !amazonOrderId) {
      return res.status(400).json({
        success: false,
        error: "Missing userId or amazonOrderId.",
      });
    }

    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
    const skip = (page - 1) * limit;

    const filter = {
      User: userId,
      amazonOrderId,
    };

    const [items, total, order] = await Promise.all([
      ReviewOrderItem.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .select({
          asin: 1,
          sellerSKU: 1,
          title: 1,
          quantityOrdered: 1,
          quantityShipped: 1,
          itemPrice: 1,
        })
        .lean(),
      ReviewOrderItem.countDocuments(filter),
      ReviewOrder.findOne({ User: userId, amazonOrderId })
        .select({ itemsFetchedAt: 1 })
        .lean(),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    return res.status(200).json({
      success: true,
      amazonOrderId,
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
      items,
      // Lets the UI distinguish "this order genuinely has no items" from "item detail has not
      // been pulled for this order yet". Item enrichment is a capped best-effort backfill
      // prioritising the 5-30 day solicitation window, so an empty list is expected for
      // orders outside it. Without this flag an empty list looks like a data bug.
      itemsFetched: !!order?.itemsFetchedAt,
    });
  } catch (error) {
    console.error("❌ Error in getOrderItems:", error.message);
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to fetch order items",
    });
  }
};

/**
 * GET /api/review/review-auth-status
 * Returns the current reviewRequestAuthStatus for the logged-in user.
 */
const getReviewAuthStatus = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) {
      return res.status(400).json({ success: false, error: "Missing userId." });
    }

    const user = await User.findById(userId)
      .select({ reviewRequestAuthStatus: 1 })
      .lean();

    if (!user) {
      return res.status(404).json({ success: false, error: "User not found." });
    }

    return res.status(200).json({
      success: true,
      reviewRequestAuthStatus: !!user.reviewRequestAuthStatus,
    });
  } catch (error) {
    console.error("Error in getReviewAuthStatus:", error.message);
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to fetch review auth status",
    });
  }
};

/**
 * PATCH /api/review/review-auth-status
 * Body: { enabled: boolean }
 * Toggles reviewRequestAuthStatus for the logged-in user.
 */
const toggleReviewAuthStatus = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) {
      return res.status(400).json({ success: false, error: "Missing userId." });
    }

    const { enabled } = req.body;
    if (typeof enabled !== "boolean") {
      return res.status(400).json({
        success: false,
        error: "'enabled' must be a boolean (true or false).",
      });
    }

    const user = await User.findById(userId).select({
      packageType: 1,
      subscriptionStatus: 1,
      isInTrialPeriod: 1,
    });

    if (!user) {
      return res.status(404).json({ success: false, error: "User not found." });
    }

    // ===== PAYMENT DISABLED - free PRO for all users =====
    // The LITE gate below used to block automatic review requests. Uncomment to restore.

    // if (
      // enabled &&
      // user.packageType === "LITE" &&
      // !user.isInTrialPeriod
    // ) {
      // return res.status(403).json({
        // success: false,
        // error: "Upgrade to PRO to enable automatic review requests.",
      // });
    // }

    await User.findByIdAndUpdate(userId, {
      reviewRequestAuthStatus: enabled,
    });

    return res.status(200).json({
      success: true,
      reviewRequestAuthStatus: enabled,
    });
  } catch (error) {
    console.error("Error in toggleReviewAuthStatus:", error.message);
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to update review auth status",
    });
  }
};

/**
 * GET /api/review/summary
 *
 * The four numbers at the top of the Review Requests page, for this marketplace:
 * - eligibleNow: Amazon allows a request (recent eligibility check) and none was sent
 * - inWindowUnchecked: orders inside the order-age window (ORDER_CONFIG, 5-45 days old)
 *   that were never checked with Amazon yet, shown as "may be eligible", never as
 *   confirmed
 * - requestedThisMonth: requests sent since the 1st (UTC)
 * - ratingsThisMonth: new ratings on the seller's products since the 1st, from the
 *   weekly ratings snapshots (Amazon does not link a review to an order); null when
 *   there is no snapshot from this month and one from before it
 * - windowClosedThisMonth: orders whose window closed this month with no request,
 *   leaving out orders Amazon never allows (eligibility answered with an error)
 */
const getReviewSummary = async (req, res) => {
  try {
    const userId = req.userId;
    const { country, region } = req;
    if (!userId || !country || !region) {
      return res.status(400).json({ success: false, error: "Missing user context (userId, country, region)." });
    }
    const NumberOfProductReviews = require("../../models/seller-performance/NumberOfProductReviewsModel.js");
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const base = { User: userId, country, region, isArchived: false };
    const neverSent = { $in: NEVER_SENT };

    const [eligibleNow, inWindowUnchecked, requestedThisMonth, windowClosedThisMonth, latestSnap, baseSnap] = await Promise.all([
      ReviewOrder.countDocuments({ ...base, ...eligibleNowCriteria(now) }),
      ReviewOrder.countDocuments({
        ...base,
        purchaseDate: {
          $gte: new Date(now.getTime() - ORDER_CONFIG.maxOrderAgeDays * DAY_MS),
          $lt: new Date(now.getTime() - ORDER_CONFIG.minOrderAgeDays * DAY_MS),
        },
        reviewRequestStatus: neverSent,
        eligibilityLastCheckedAt: null,
      }),
      ReviewOrder.countDocuments({
        ...base,
        purchaseDate: { $gte: new Date(monthStart.getTime() - 60 * DAY_MS) },
        reviewRequestStatus: "sent",
        reviewRequestLastSentAt: { $gte: monthStart },
      }),
      ReviewOrder.countDocuments({
        ...base,
        purchaseDate: {
          $gte: new Date(monthStart.getTime() - WINDOW_CLOSED_AFTER_DAYS * DAY_MS),
          $lt: new Date(now.getTime() - WINDOW_CLOSED_AFTER_DAYS * DAY_MS),
        },
        reviewRequestStatus: neverSent,
        "eligibilityResponse.errors.0": { $exists: false },
      }),
      NumberOfProductReviews.findOne({ User: userId, country, region, createdAt: { $gte: monthStart } })
        .sort({ createdAt: -1 }).select({ createdAt: 1, "Products.asin": 1, "Products.product_num_ratings": 1 }).lean(),
      NumberOfProductReviews.findOne({ User: userId, country, region, createdAt: { $lt: monthStart, $gte: new Date(monthStart.getTime() - 14 * DAY_MS) } })
        .sort({ createdAt: -1 }).select({ createdAt: 1, "Products.asin": 1, "Products.product_num_ratings": 1 }).lean(),
    ]);

    return res.status(200).json({
      success: true,
      monthStart,
      eligibleNow,
      inWindowUnchecked,
      requestedThisMonth,
      windowClosedThisMonth,
      ratingsThisMonth: latestSnap && baseSnap
        ? { count: newRatingsBetween(baseSnap, latestSnap), asOf: latestSnap.createdAt }
        : null,
    });
  } catch (error) {
    console.error("❌ Error in getReviewSummary:", error.message);
    return res.status(500).json({ success: false, error: error.message || "Failed to fetch review summary" });
  }
};

module.exports = {
  getReviewSummary,
  reviewIneligibleReason,
  reviewEligibilityState,
  reviewItemCount,
  reviewWindowClosed,
  eligibleNowCriteria,
  newRatingsBetween,
  getRecentOrders,
  getOrderItems,
  getReviewAuthStatus,
  toggleReviewAuthStatus,
};

