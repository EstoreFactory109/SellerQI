const { AccountService } = require('../services/accountService.js');
const { AppLaunchService, isAppId } = require('../services/appLaunchService.js');
const { AppProvisioningService } = require('../services/appProvisioningService.js');
const { HttpError } = require('../utils/httpError.js');
const { sellerqiAnalysisReader } = require('../apps/sellerqiAnalysis.js');
const account = new AccountService();
const launcher = new AppLaunchService(undefined, undefined, undefined, undefined, sellerqiAnalysisReader());
const provisioning = new AppProvisioningService();
const uid = (req) => {
    if (!req.userId)
        throw new HttpError(401, 'Unauthorized');
    return req.userId;
};
class AccountController {
    constructor() {
        this.updateProfile = async (req, res) => { res.json(await account.updateProfile(uid(req), req.body)); };
        this.changePassword = async (req, res) => { res.json(await account.changePassword(uid(req), req.body)); };
        this.subscriptions = async (req, res) => { res.json({ subscriptions: await account.subscriptions(uid(req)) }); };
        this.billing = async (req, res) => { res.json(await account.billing(uid(req))); };
        this.amazon = async (req, res) => { res.json({ accounts: await account.amazonAccounts(uid(req)) }); };
        this.invoice = async (req, res) => {
            const { filename, html } = await account.invoiceHtml(uid(req), String(req.params.id));
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
            res.setHeader('Cache-Control', 'private, no-store');
            res.send(html);
        };
        // 200 { url } when the person can go straight in; 202 { status: 'provisioning' } while their account inside the app is being created.
        this.launch = async (req, res) => {
            const result = await launcher.launch(uid(req), String(req.params.app), req.body?.admin === true);
            res.status('url' in result ? 200 : 202).json(result);
        };
        // The services page polls this to know when "Open my dashboard" (SellerQI) unlocks.
        this.sellerqiAnalysis = async (req, res) => {
            res.setHeader('Cache-Control', 'private, no-store');
            res.json(await launcher.analysis(uid(req)));
        };
        this.apps = async (req, res) => { res.json({ apps: await provisioning.statuses(uid(req)) }); };
        this.appStatus = async (req, res) => {
            const app = String(req.params.app);
            if (!isAppId(app))
                throw new HttpError(404, 'Unknown app.');
            res.json({ status: await provisioning.status(uid(req), app) });
        };
    }
}

module.exports = { AccountController };
