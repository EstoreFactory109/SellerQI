/** BidBison's first-fetch check: the general one in AppDataStatus.js, for BidBison. */
const { appDataStatusChecker } = require('./AppDataStatus.js');

const bidbisonDataStatusChecker = appDataStatusChecker('bidbison');

module.exports = { bidbisonDataStatusChecker };
