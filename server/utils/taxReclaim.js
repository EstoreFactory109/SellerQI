/**
 * Does the seller get back the VAT/GST that Amazon charges on its fees and ads? Set per marketplace
 * in Settings (Seller.sellerAccount[].reclaimsVat). When the seller has not said, the default is by
 * country: US sellers pay (state sales tax is not recoverable), everywhere else VAT/GST is normally
 * reclaimed by registered sellers. Read by every profit calculation through shared/adBilling.js.
 */
const mongoose = require('mongoose');
const Seller = require('../models/user-auth/sellerCentralModel.js');

const CACHE_TTL_MS = 60 * 1000;
const cache = new Map(); // `${userId}:${country}:${region}` -> { at, value }

/** The country default when the seller has not chosen. */
const defaultReclaimsVat = (country) => String(country || '').toUpperCase() !== 'US';

/** The seller's own choice for one marketplace: true / false, or null when not set. */
async function getReclaimsVat(userId, country, region) {
  if (!userId || !country) return null;
  // No database connection (scripts, tests): no stored choice — never wait on a buffered query.
  if (mongoose.connection.readyState !== 1) return null;
  const key = `${userId}:${country}:${region}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const seller = await Seller.findOne({ User: userId })
    .select('sellerAccount.country sellerAccount.region sellerAccount.reclaimsVat')
    .lean();
  const acc = (seller?.sellerAccount || []).find((a) => a.country === country && (!region || a.region === region));
  const value = typeof acc?.reclaimsVat === 'boolean' ? acc.reclaimsVat : null;
  cache.set(key, { at: Date.now(), value });
  return value;
}

const invalidateReclaimsVat = (userId, country, region) => cache.delete(`${userId}:${country}:${region}`);

module.exports = { defaultReclaimsVat, getReclaimsVat, invalidateReclaimsVat };
