const {
  SaveAllDetails,
  saveDetailsOfOtherAccounts,
  deleteAmazonAdsRefreshToken,
  deleteAllSellerRefreshTokens
} = require('../controllers/user-auth/TokenControllers');
const {
  createConnectLink,
  createClientConnectLink,
} = require('../controllers/user-auth/AmazonConnectController.js');
const {
  getSellerAccountsForUser,
  setTaxReclaim,
} = require('../controllers/user-auth/AccountIntegrationController.js');
const ownerOnly = require('../middlewares/Auth/ownerOnly.js');
const auth =require('../middlewares/Auth/auth.js')
const agencyAuth = require('../middlewares/Auth/agencyAuth.js');
// Cookie-only on purpose: connect/disconnect flows act on the marketplace the onboarding flow put
// in the cookie, which may not be a connected (owned) marketplace yet. A page's X-Marketplace
// header must never redirect a token write or delete to a different marketplace.
const {getLocationCookieOnly: getLocation}=require('../middlewares/Auth/getLocation.js');
const { invalidateMarketplaceAccessAfter } = require('../utils/marketplaceAccess.js');
const express=require('express');
const router=express.Router();

// Every route here can add, change or remove a connected marketplace.
router.use(invalidateMarketplaceAccessAfter);

// Amazon consent links for the "connect accounts" screen. Amazon returns to GET /auth/callback, which saves the
// approval (controllers/user-auth/AmazonConnectController.js).
router.post('/connect-link', auth, getLocation, createConnectLink);
router.post('/connect-link-for-client', agencyAuth, createClientConnectLink);
router.post('/SaveAllDetails', auth, SaveAllDetails);
router.post('/saveDetailsOfOtherAccounts', auth, getLocation, saveDetailsOfOtherAccounts);

// Fresh seller accounts for Account Integrations page (no cached dashboard data)
router.get('/seller-accounts', auth, getSellerAccountsForUser);
// VAT/GST on Amazon's fees and ads: reclaimed or a cost (per marketplace; owner only)
router.put('/tax-reclaim', auth, ownerOnly, setTaxReclaim);

// Token deletion routes for seller accounts (use current IBEXLocationToken)
router.delete('/deleteAdsRefreshToken', auth, getLocation, deleteAmazonAdsRefreshToken);
router.delete('/deleteAllSellerRefreshTokens', auth, getLocation, deleteAllSellerRefreshTokens);

module.exports=router;