const { ApiError } = require('../../utils/ApiError.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const asyncHandler = require('../../utils/AsyncHandler.js');
const logger = require('../../utils/Logger.js');
const {
    calculateShipmentDiscrepancy,
    calculateLostInventoryReimbursement,
    calculateDamagedInventoryReimbursement,
    calculateDisposedInventoryReimbursement,
    loadSellerPricing
} = require('../../Services/Calculations/Reimbursement.js');
const { loadOpenRefundCases } = require('../../Services/Calculations/RefundsNotReturned.js');
const RefunzoReimbursements = require('../../Services/Platform/RefunzoReimbursements.js');

// "limit=all" returns every row (up to this safety cap); otherwise 1-100, default 20.
const MAX_ALL_ROWS = 5000;
const resolveReimbursementLimit = (raw) => {
    if (String(raw).toLowerCase() === 'all') return MAX_ALL_ROWS;
    return Math.min(100, Math.max(1, parseInt(raw) || 20));
};

/**
 * The summary from Refunzo's findings (ESF_REFUNZO_REIMBURSEMENTS=true; Services/Platform/RefunzoReimbursements.js).
 *
 * The page shows Refunzo's summary with its button, then Refunzo's claim tables: without summaryOnly each block carries Refunzo's
 * claims (highest value first, paged; at most MAX_ITEMS per kind), with summaryOnly money only (the three biggest come from
 * GET /app/reimbursements/top). Same blocks the page reads (feeProtector.backendShipmentItems,
 * backendLostInventory, ...) plus backendMissingInventory and backendUnderpaid; no refundsNotReturned. Each block carries `days`
 * ({ day: [total, count, claimTotal] }, the day each claim happened) and `open` (claims with no day, counted in every window), so the
 * page and the Dashboard card add up the window they show. `refunzo` says whether there is anything to show (status ok / loading /
 * reconnect / not_connected / unavailable) and whether the seller already uses Refunzo (the button then reads "Open Refunzo").
 * Totals here cover Refunzo's whole answer (365 days); the page counts its own window.
 */
const summaryFromRefunzo = async (userId, country, page, limit, summaryOnly, category) => {
    const [{ status, answer }, usesRefunzo] = await Promise.all([
        RefunzoReimbursements.read(userId, country, { withItems: !summaryOnly }),
        RefunzoReimbursements.usesRefunzo(userId).catch(() => false),
    ]);
    const blocks = {};
    let total = 0;
    let count = 0;
    for (const c of RefunzoReimbursements.CATEGORIES) {
        const kind = answer?.kinds?.[c.kind] || { claimTotal: 0, count: 0, days: {}, open: [0, 0, 0], items: [], truncated: false };
        // The claim tables (page only): highest value first, as the tables say (Refunzo sends them that way too).
        const items = (Array.isArray(kind.items) ? kind.items : [])
            .slice().sort((a, b) => (Number(b.expectedAmount) || 0) - (Number(a.expectedAmount) || 0));
        const start = (page - 1) * limit;
        const show = !summaryOnly && (!category || category === c.key);
        const totalPages = Math.ceil(items.length / limit);
        blocks[c.key] = {
            data: show ? items.slice(start, start + limit) : [],
            count: kind.count || 0,
            itemCount: kind.count || 0,
            totalExpectedAmount: kind.claimTotal || 0,
            days: kind.days || {},
            open: kind.open || [0, 0, 0],
            truncated: Boolean(kind.truncated),
            pagination: { page, limit, totalItems: items.length, totalPages, hasMore: page < totalPages },
        };
        total += kind.claimTotal || 0;
        count += kind.count || 0;
    }
    return {
        source: 'refunzo',
        refunzo: { status, state: answer?.state || null, amazon: answer?.amazon || null, from: answer?.from || null, to: answer?.to || null, usesRefunzo: Boolean(usesRefunzo) },
        totalRecoverableMonth: total,
        totalRecoverable: total,
        discrepanciesFound: count,
        claimSuccessRate: 0,
        avgResolutionTime: 0,
        feeProtector: { backendShipmentItems: blocks.shipment },
        backendLostInventory: blocks.lost,
        backendDamagedInventory: blocks.damaged,
        backendDisposedInventory: blocks.disposed,
        backendMissingInventory: blocks.missing,
        backendUnderpaid: blocks.underpaid,
        pagination: { page, limit, ...(summaryOnly ? { summaryOnly: true } : {}) },
    };
};

/**
 * GET /app/reimbursements/top?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 * The three biggest claims Refunzo found for the window on screen (claims that happened in it, plus open balances), highest value
 * first. Only in Refunzo mode; with the switch off the list is empty.
 */
const getTopReimbursementClaims = asyncHandler(async (req, res) => {
    if (!RefunzoReimbursements.enabled()) {
        return res.status(200).json(new ApiResponse(200, { status: 'off', claims: [] }, 'Top claims fetched successfully'));
    }
    const valid = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d) : null);
    const startDate = valid(req.query.startDate);
    const endDate = valid(req.query.endDate);
    const window = RefunzoReimbursements.windowOf(startDate && endDate && startDate <= endDate ? { startDate, endDate } : null);
    const result = await RefunzoReimbursements.topClaims(req.userId, req.country, window, 3);
    return res.status(200).json(new ApiResponse(200, { status: result.status, claims: result.claims || [], ...window }, 'Top claims fetched successfully'));
});

/**
 * Get reimbursement summary for all types with pagination support
 * 
 * Query params:
 * - page: Page number for each category (default: 1)
 * - limit: Items per page for each category (default: 20, max: 100), or "all" to return every row
 *   (capped at MAX_ALL_ROWS) so the page table and its CSV cover the whole list
 * - summaryOnly: If true, return only summary totals without detailed data (default: false)
 * - category: If specified, only return data for that category (shipment, lost, damaged, disposed)
 */
const getReimbursementSummary = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const country = req.country;
    const region = req.region;
    
    // Pagination parameters
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = resolveReimbursementLimit(req.query.limit);
    const summaryOnly = req.query.summaryOnly === 'true';
    const category = req.query.category; // Optional: shipment, lost, damaged, disposed

    try {
        logger.info(`Fetching reimbursement summary for user ${userId}, country ${country}, region ${region}, page ${page}, limit ${limit}, summaryOnly ${summaryOnly}`);

        if (RefunzoReimbursements.enabled()) {
            const responseData = await summaryFromRefunzo(userId, country, page, limit, summaryOnly, category);
            return res.status(200).json(new ApiResponse(200, responseData, "Reimbursement summary fetched successfully"));
        }

        // Calculate all reimbursement types in parallel
        const [
            shipmentResult,
            lostInventoryResult,
            damagedInventoryResult,
            disposedInventoryResult,
            refundCases
        ] = await Promise.all([
            calculateShipmentDiscrepancy(userId, country, region),
            calculateLostInventoryReimbursement(userId, country, region),
            calculateDamagedInventoryReimbursement(userId, country, region),
            calculateDisposedInventoryReimbursement(userId, country, region),
            // Refunds where the item never came back: the same open cases the Dashboard shows.
            loadOpenRefundCases(userId, country, region).catch((error) => {
                logger.warn(`Refund cases unavailable for user ${userId}: ${error.message}`);
                return { data: [], count: 0, totalExpectedAmount: 0 };
            })
        ]);

        // Calculate totals first (always needed for summary)
        const totalRecoverable = 
            (shipmentResult.totalReimbursement || 0) +
            (lostInventoryResult.totalExpectedAmount || 0) +
            (damagedInventoryResult.totalExpectedAmount || 0) +
            (disposedInventoryResult.totalExpectedAmount || 0) +
            (refundCases.totalExpectedAmount || 0);
        // Open cases, not dated items: every open case counts in every window, like shipments.
        const refundsNotReturned = {
            data: summaryOnly ? [] : refundCases.data,
            count: refundCases.count,
            totalExpectedAmount: refundCases.totalExpectedAmount
        };

        // Get raw data lengths for counts
        const shipmentData = shipmentResult.data || [];
        const lostInventoryData = (lostInventoryResult.data || []).filter(item => (item.expectedAmount || 0) > 0);
        const damagedInventoryData = (damagedInventoryResult.data || []).filter(item => (item.expectedAmount || 0) > 0);
        const disposedInventoryData = (disposedInventoryResult.data || []).filter(item => (item.expectedAmount || 0) > 0);

        const discrepanciesFound = 
            shipmentData.length +
            lostInventoryData.length +
            damagedInventoryData.length +
            disposedInventoryData.length +
            refundCases.count;

        // If summary only, return just the totals without detailed data
        if (summaryOnly) {
            const responseData = {
                totalRecoverableMonth: totalRecoverable,
                totalRecoverable: totalRecoverable,
                discrepanciesFound: discrepanciesFound,
                claimSuccessRate: 0,
                avgResolutionTime: 0,
                feeProtector: {
                    backendShipmentItems: {
                        data: [],
                        count: shipmentData.length,
                        totalExpectedAmount: shipmentResult.totalReimbursement || 0
                    }
                },
                backendLostInventory: {
                    data: [],
                    itemCount: lostInventoryData.length,
                    totalExpectedAmount: lostInventoryResult.totalExpectedAmount || 0
                },
                backendDamagedInventory: {
                    data: [],
                    itemCount: damagedInventoryData.length,
                    totalExpectedAmount: damagedInventoryResult.totalExpectedAmount || 0
                },
                backendDisposedInventory: {
                    data: [],
                    itemCount: disposedInventoryData.length,
                    totalExpectedAmount: disposedInventoryResult.totalExpectedAmount || 0
                },
                refundsNotReturned,
                pagination: {
                    page,
                    limit,
                    summaryOnly: true
                }
            };

            return res.status(200).json(
                new ApiResponse(200, responseData, "Reimbursement summary fetched successfully")
            );
        }

        // Get seller data to map SKU to ASIN for shipment data
        let skuToAsinMap = new Map();
        let asinToSkuMap = new Map();
        try {
            // ASIN/SKU only, and the same load the four calculations above just used (the whole
            // seller document took 5-7 s on big accounts).
            const sellerData = await loadSellerPricing(userId);
            if (sellerData && sellerData.sellerAccount) {
                const sellerAccount = sellerData.sellerAccount.find(
                    account => account.country === country && account.region === region
                );
                if (sellerAccount && sellerAccount.products) {
                    sellerAccount.products.forEach(product => {
                        if (product.sku && product.asin) {
                            skuToAsinMap.set(product.sku.trim(), product.asin.trim());
                            asinToSkuMap.set(product.asin.trim(), product.sku.trim());
                        }
                    });
                }
            }
        } catch (error) {
            logger.warn(`Could not fetch seller data for ASIN mapping: ${error.message}`);
        }

        // Helper function to paginate and format data
        const paginateData = (data, formatFn) => {
            const startIndex = (page - 1) * limit;
            const endIndex = startIndex + limit;
            const paginatedData = data.slice(startIndex, endIndex);
            return {
                data: paginatedData.map(formatFn),
                totalItems: data.length,
                totalPages: Math.ceil(data.length / limit),
                hasMore: page < Math.ceil(data.length / limit)
            };
        };

        // Format shipment data
        const shipmentFormatFn = (item) => ({
            date: item.date || new Date().toISOString().split('T')[0],
            shipmentId: item.shipmentId || '',
            shipmentName: item.shipmentName || '',
            asin: skuToAsinMap.get(item.sellerSKU) || '',
            sku: item.sellerSKU || '',
            quantityShipped: item.quantityShipped || 0,
            quantityReceived: item.quantityReceived || 0,
            discrepancyUnits: item.discrepancy || 0,
            // Short units Amazon already paid for, and received units counted from another SKU of the same product
            unitsReimbursed: item.unitsReimbursed || 0,
            unitsOnOtherSku: item.unitsOnOtherSku || 0,
            expectedAmount: item.reimbursementAmount || 0
        });

        // Format lost inventory data
        const lostFormatFn = (item) => ({
            date: item.date || '',
            asin: item.asin || '',
            sku: asinToSkuMap.get(item.asin) || '',
            fnsku: item.fnsku || '',
            lostUnits: item.lostUnits || 0,
            foundUnits: item.foundUnits || 0,
            reimbursedUnits: item.reimbursedUnits || 0,
            discrepancyUnits: item.discrepancyUnits || 0,
            expectedAmount: item.expectedAmount || 0,
            isUnderpaid: false,
            underpaidExpectedAmount: 0
        });

        // Format damaged inventory data
        const damagedFormatFn = (item) => ({
            date: item.date || new Date().toISOString().split('T')[0],
            referenceId: item.referenceId || '',
            asin: item.asin || '',
            sku: asinToSkuMap.get(item.asin) || '',
            fnsku: item.fnsku || '',
            reasonCode: item.reasonCode || '',
            damagedUnits: item.damagedUnits || 0,
            salesPrice: item.salesPrice || 0,
            fees: item.estimatedFees || 0,
            reimbursementPerUnit: item.reimbursementPerUnit || 0,
            expectedAmount: item.expectedAmount || 0
        });

        // Format disposed inventory data
        const disposedFormatFn = (item) => ({
            date: item.date || new Date().toISOString().split('T')[0],
            referenceId: item.referenceId || '',
            asin: item.asin || '',
            sku: asinToSkuMap.get(item.asin) || '',
            fnsku: item.fnsku || '',
            disposition: item.disposition || '',
            disposedUnits: item.disposedUnits || 0,
            salesPrice: item.salesPrice || 0,
            fees: item.estimatedFees || 0,
            reimbursementPerUnit: item.reimbursementPerUnit || 0,
            expectedAmount: item.expectedAmount || 0
        });

        // If a specific category is requested, only paginate that one
        // Otherwise, return first page of each with small limits
        let shipmentPaginated, lostPaginated, damagedPaginated, disposedPaginated;

        if (category === 'shipment') {
            shipmentPaginated = paginateData(shipmentData, shipmentFormatFn);
            lostPaginated = { data: [], totalItems: lostInventoryData.length, totalPages: Math.ceil(lostInventoryData.length / limit), hasMore: lostInventoryData.length > 0 };
            damagedPaginated = { data: [], totalItems: damagedInventoryData.length, totalPages: Math.ceil(damagedInventoryData.length / limit), hasMore: damagedInventoryData.length > 0 };
            disposedPaginated = { data: [], totalItems: disposedInventoryData.length, totalPages: Math.ceil(disposedInventoryData.length / limit), hasMore: disposedInventoryData.length > 0 };
        } else if (category === 'lost') {
            shipmentPaginated = { data: [], totalItems: shipmentData.length, totalPages: Math.ceil(shipmentData.length / limit), hasMore: shipmentData.length > 0 };
            lostPaginated = paginateData(lostInventoryData, lostFormatFn);
            damagedPaginated = { data: [], totalItems: damagedInventoryData.length, totalPages: Math.ceil(damagedInventoryData.length / limit), hasMore: damagedInventoryData.length > 0 };
            disposedPaginated = { data: [], totalItems: disposedInventoryData.length, totalPages: Math.ceil(disposedInventoryData.length / limit), hasMore: disposedInventoryData.length > 0 };
        } else if (category === 'damaged') {
            shipmentPaginated = { data: [], totalItems: shipmentData.length, totalPages: Math.ceil(shipmentData.length / limit), hasMore: shipmentData.length > 0 };
            lostPaginated = { data: [], totalItems: lostInventoryData.length, totalPages: Math.ceil(lostInventoryData.length / limit), hasMore: lostInventoryData.length > 0 };
            damagedPaginated = paginateData(damagedInventoryData, damagedFormatFn);
            disposedPaginated = { data: [], totalItems: disposedInventoryData.length, totalPages: Math.ceil(disposedInventoryData.length / limit), hasMore: disposedInventoryData.length > 0 };
        } else if (category === 'disposed') {
            shipmentPaginated = { data: [], totalItems: shipmentData.length, totalPages: Math.ceil(shipmentData.length / limit), hasMore: shipmentData.length > 0 };
            lostPaginated = { data: [], totalItems: lostInventoryData.length, totalPages: Math.ceil(lostInventoryData.length / limit), hasMore: lostInventoryData.length > 0 };
            damagedPaginated = { data: [], totalItems: damagedInventoryData.length, totalPages: Math.ceil(damagedInventoryData.length / limit), hasMore: damagedInventoryData.length > 0 };
            disposedPaginated = paginateData(disposedInventoryData, disposedFormatFn);
        } else {
            // Default: return first page of each category
            shipmentPaginated = paginateData(shipmentData, shipmentFormatFn);
            lostPaginated = paginateData(lostInventoryData, lostFormatFn);
            damagedPaginated = paginateData(damagedInventoryData, damagedFormatFn);
            disposedPaginated = paginateData(disposedInventoryData, disposedFormatFn);
        }

        // Build response matching frontend expectations
        const responseData = {
            totalRecoverableMonth: totalRecoverable,
            totalRecoverable: totalRecoverable,
            discrepanciesFound: discrepanciesFound,
            claimSuccessRate: 0,
            avgResolutionTime: 0,
            feeProtector: {
                backendShipmentItems: {
                    data: shipmentPaginated.data,
                    count: shipmentPaginated.totalItems,
                    totalExpectedAmount: shipmentResult.totalReimbursement || 0,
                    pagination: {
                        page,
                        limit,
                        totalItems: shipmentPaginated.totalItems,
                        totalPages: shipmentPaginated.totalPages,
                        hasMore: shipmentPaginated.hasMore
                    }
                }
            },
            backendLostInventory: {
                data: lostPaginated.data,
                itemCount: lostPaginated.totalItems,
                totalExpectedAmount: lostInventoryResult.totalExpectedAmount || 0,
                pagination: {
                    page,
                    limit,
                    totalItems: lostPaginated.totalItems,
                    totalPages: lostPaginated.totalPages,
                    hasMore: lostPaginated.hasMore
                }
            },
            backendDamagedInventory: {
                data: damagedPaginated.data,
                itemCount: damagedPaginated.totalItems,
                totalExpectedAmount: damagedInventoryResult.totalExpectedAmount || 0,
                pagination: {
                    page,
                    limit,
                    totalItems: damagedPaginated.totalItems,
                    totalPages: damagedPaginated.totalPages,
                    hasMore: damagedPaginated.hasMore
                }
            },
            backendDisposedInventory: {
                data: disposedPaginated.data,
                itemCount: disposedPaginated.totalItems,
                totalExpectedAmount: disposedInventoryResult.totalExpectedAmount || 0,
                pagination: {
                    page,
                    limit,
                    totalItems: disposedPaginated.totalItems,
                    totalPages: disposedPaginated.totalPages,
                    hasMore: disposedPaginated.hasMore
                }
            },
            refundsNotReturned
        };

        return res.status(200).json(
            new ApiResponse(200, responseData, "Reimbursement summary fetched successfully")
        );

    } catch (error) {
        logger.error(`Error fetching reimbursement summary: ${error.message}`, {
            error: error.stack,
            userId,
            country,
            region
        });

        return res.status(500).json(
            new ApiError(500, `Error fetching reimbursement summary: ${error.message}`)
        );
    }
});

/**
 * Get all reimbursements (for the reimbursements table - can be empty for now)
 */
const getAllReimbursements = asyncHandler(async (req, res) => {
    // This endpoint can return empty array for now
    // In the future, this could return actual reimbursement claims from Amazon
    return res.status(200).json(
        new ApiResponse(200, [], "Reimbursements fetched successfully")
    );
});

/**
 * Get reimbursement timeline data
 */
const getReimbursementTimeline = asyncHandler(async (req, res) => {
    const days = parseInt(req.query.days) || 30;
    
    // Return empty timeline data for now
    // In the future, this could return historical reimbursement data
    const timelineData = [];
    
    return res.status(200).json(
        new ApiResponse(200, timelineData, "Reimbursement timeline fetched successfully")
    );
});

module.exports = {
    getReimbursementSummary,
    summaryFromRefunzo,
    getTopReimbursementClaims,
    resolveReimbursementLimit,
    MAX_ALL_ROWS,
    getAllReimbursements,
    getReimbursementTimeline
};

