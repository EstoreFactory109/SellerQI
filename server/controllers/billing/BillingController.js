/**
 * /app/billing: eStore Factory billing for the pages on access.estorefactory.com. The person is the
 * signed-in seller (req.userId, from SellerQI's auth); every answer is SellerQI's ApiResponse.
 *
 * Refusals carry a `code` in `data` (PAYMENT_METHOD_REQUIRED, ALREADY_SUBSCRIBED, SELF_SERVE_ACTIVE,
 * BILLING_NOT_CONFIGURED...) so the page can say the right thing.
 */
const { ApiResponse } = require('../../utils/ApiResponse.js');
const { ApiError } = require('../../utils/ApiError.js');
const asyncHandler = require('../../utils/AsyncHandler.js');
const logger = require('../../utils/Logger.js');
const billing = require('../../Services/Billing/index.js');
const { overview } = require('../../Services/Billing/BillingOverview.js');
const InvoiceLedger = require('../../Services/Billing/InvoiceLedger.js');
const { isInterval } = require('../../Services/Billing/bidbisonPlans.js');

const handle = (fallback, fn) => asyncHandler(async (req, res) => {
    try {
        const data = await fn(req, res);
        if (!res.headersSent) res.status(200).json(new ApiResponse(200, data, 'OK'));
    } catch (error) {
        const status = error?.statusCode;
        if (error instanceof ApiError || (Number.isInteger(status) && status >= 400 && status < 600)) {
            if (status >= 500) logger.error(`[Billing] ${fallback}: ${error.message}`);
            return res.status(status).json(new ApiResponse(status, error.code ? { code: error.code } : null, error.message));
        }
        logger.error(`[Billing] ${fallback}: ${error?.message}`);
        return res.status(500).json(new ApiResponse(500, null, `${fallback}. Please try again.`));
    }
});

const getOverview = handle('Could not load your billing', (req) => overview(req.userId));

const downloadInvoice = handle('Could not load this invoice', async (req, res) => {
    const { filename, html } = await InvoiceLedger.invoiceHtml(req.userId, req.params.id);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).send(html);
});

// ---- the saved card (one for every product; saving it charges nothing) ----
const getPaymentMethod = handle('Could not load your card', (req) => billing.bidbisonBilling().cardStatus(req.userId));
const startCardSetup = handle('Could not start saving your card', (req) => billing.bidbisonBilling().startCardSetup(req.userId));
const confirmCardSetup = handle('Could not save your card', (req) => billing.bidbisonBilling().confirmCardSetup(req.userId, req.body));

// ---- BidBison plans ----
const bidbisonPlans = handle('Could not load the plans', (req) => billing.bidbisonBilling().catalog(isInterval(req.query.interval) ? req.query.interval : 'month'));
const bidbisonDetails = handle('Could not load your plan', (req) => billing.bidbisonBilling().details(req.userId));
const bidbisonSubscribe = handle('Could not start your plan', (req) => billing.bidbisonBilling().subscribe(req.userId, req.body));
const bidbisonChangePlan = handle('Could not change your plan', (req) => billing.bidbisonBilling().changePlan(req.userId, req.body));
const bidbisonCancel = handle('Could not cancel your plan', (req) => billing.bidbisonBilling().cancel(req.userId));
const bidbisonReactivate = handle('Could not keep your plan', (req) => billing.bidbisonBilling().reactivate(req.userId));

module.exports = {
    getOverview, downloadInvoice, getPaymentMethod, startCardSetup, confirmCardSetup,
    bidbisonPlans, bidbisonDetails, bidbisonSubscribe, bidbisonChangePlan, bidbisonCancel, bidbisonReactivate,
};
