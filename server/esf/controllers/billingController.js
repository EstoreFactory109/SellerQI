const { isInterval } = require('../billing/bidbisonPlans.js');
const { billingService } = require('../billing/billingInstance.js');
const { HttpError } = require('../utils/httpError.js');
const uid = (req) => {
    if (!req.userId)
        throw new HttpError(401, 'Unauthorized');
    return req.userId;
};
// Everything here is for BidBison only; the app is fixed in the URL (/billing/bidbison/...) so other apps simply do not exist.
class BillingController {
    constructor() {
        this.plans = async (req, res) => {
            const interval = isInterval(req.query.interval) ? req.query.interval : 'month';
            res.json(await billingService.catalog(interval));
        };
        this.details = async (req, res) => { res.json(await billingService.details(uid(req))); };
        this.subscribe = async (req, res) => { res.json(await billingService.subscribe(uid(req), req.body)); };
        this.checkout = async (req, res) => { res.json(await billingService.startCheckout(uid(req), req.body)); };
        this.verify = async (req, res) => { res.json(await billingService.verifyCheckout(uid(req), req.query.session_id)); };
        this.cardSession = async (req, res) => { res.json(await billingService.startCardSession(uid(req))); };
        this.changePlan = async (req, res) => { res.json(await billingService.changePlan(uid(req), req.body)); };
        this.cancel = async (req, res) => { res.json(await billingService.cancel(uid(req), req.body)); };
        this.reactivate = async (req, res) => { res.json(await billingService.reactivate(uid(req))); };
        // The person's one saved card (onboarding card page and account page), shared by every app.
        this.paymentMethod = async (req, res) => { res.json(await billingService.cardStatus(uid(req))); };
        this.startCardSetup = async (req, res) => { res.json(await billingService.startCardSetup(uid(req))); };
        this.confirmCardSetup = async (req, res) => { res.json(await billingService.confirmCardSetup(uid(req), req.body)); };
        // Stripe calls this. `req.body` is the raw bytes here (see index.ts); there is no login, the signature is the proof.
        this.webhook = async (req, res) => {
            const signature = req.get('stripe-signature');
            res.json(await billingService.handleWebhook(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), signature));
        };
    }
}

module.exports = { BillingController };
