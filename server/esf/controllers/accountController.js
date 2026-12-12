const { AppLaunchService, isAppId } = require('../services/appLaunchService.js');
const { AppProvisioningService } = require('../services/appProvisioningService.js');
const { HttpError } = require('../utils/httpError.js');
const launcher = new AppLaunchService();
const provisioning = new AppProvisioningService();
const uid = (req) => {
    if (!req.userId)
        throw new HttpError(401, 'Unauthorized');
    return req.userId;
};
class AccountController {
    constructor() {
        // 200 { url } when the person can go straight in; 202 { status: 'provisioning' } while their account inside the app is being created.
        this.launch = async (req, res) => {
            const result = await launcher.launch(uid(req), String(req.params.app), req.body?.admin === true);
            res.status('url' in result ? 200 : 202).json(result);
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
