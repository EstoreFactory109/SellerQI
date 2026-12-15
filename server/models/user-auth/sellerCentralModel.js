const mongoose = require("mongoose");
const { v4: uuidv4 } = require('uuid');

const TotatProductsBasedOnDate=new mongoose.Schema({
  NumberOfProducts:{
    type:Number,
    require:true
  }
},{timestamps:true})

const Products=new mongoose.Schema({
  asin: {
    type: String,
    required: true,
  },
  sku:{
    type: String,
    required: true
  },
  itemName:{
    type:String,
    required:true
  },
  price:{
    type:String,
    required:true
  },
  status:{
    type:String,
    required:true
  },
  quantity:{
    type: Number,
    required: false,
    default: 0
  },
  issues:{
    type: [String],
    required: false,
    default: undefined
  },
  // The same issues with everything Amazon sent, not just the message.
  //
  // `issues` above stays a plain string array because a lot of code reads it
  // that way. This sits beside it and carries what that flattening lost —
  // above all `enforcementActions`, which is the only signal that separates a
  // listing that is merely imperfect from one shoppers cannot buy.
  listingIssues:{
    type: [{
      _id: false,
      code: { type: String, default: '' },
      message: { type: String, default: '' },
      severity: { type: String, default: '' },
      attributeNames: { type: [String], default: [] },
      categories: { type: [String], default: [] },
      // e.g. LISTING_SUPPRESSED, SEARCH_SUPPRESSED, CATALOG_ITEM_REMOVED
      enforcementActions: { type: [String], default: [] },
      // A suppressed-but-exempt listing is still selling; the two must not be
      // read as the same state.
      exemptionStatus: { type: String, default: '' },
      isSuppression: { type: Boolean, default: false }
    }],
    required: false,
    default: undefined
  },
  // Total issue count for this product (sum of ranking, conversion, inventory errors)
  // Calculated by ProductIssuesService and updated during integration/scheduled jobs
  issueCount:{
    type: Number,
    required: false,
    default: 0
  },
  // Timestamp when issueCount was last calculated
  issueCountUpdatedAt:{
    type: Date,
    required: false
  },
  has_b2b_pricing:{
    type: Boolean,
    required: false,
    default: false
  },
  // Who fulfils this SKU ('DEFAULT' = the seller, i.e. FBM; anything else = Amazon):
  // from the daily merchant listings report's fulfillment-channel column, and the
  // weekly listing-items sync. handlingTimeDays: the handling time the seller set.
  fulfillmentChannel:{
    type: String,
    required: false,
    default: undefined
  },
  handlingTimeDays:{
    type: Number,
    required: false,
    default: undefined
  },
  // The listing's brand, from the same weekly sync; compared with the account's brand
  // to tell the seller's own brand listings from resale ones.
  brand:{
    type: String,
    required: false,
    default: undefined
  },
  // Fingerprint of the bullet points and the main image URL from the weekly sync, so
  // a change between two syncs can be noticed (ListingChanges, "detail page changed").
  bulletsHash:{
    type: String,
    required: false,
    default: undefined
  },
  mainImage:{
    type: String,
    required: false,
    default: undefined
  },
  // FBM stock the seller has on this offer (the merchant listings report's quantity
  // for a seller-fulfilled SKU; `quantity` is overwritten with FBA stock for FBA SKUs).
  // Also set after the seller updates stock through SellerQI.
  fbmQuantity:{
    type: Number,
    required: false,
    default: undefined
  },
  // The business (B2B) offer as last read or set through SellerQI:
  // { price, currency, discountType, tiers:[{minQuantity,value}], salePrice, saleStart, saleEnd, at }.
  b2bOffer:{
    type: mongoose.Schema.Types.Mixed,
    required: false,
    default: undefined
  }
},{timestamps:true})

const sellerCentral=new mongoose.Schema({
  selling_partner_id: {
    type: String,
    unique: true,
    default: uuidv4,
  },
  spiRefreshToken: {
    type: String,
    required: false,
  },
  // Which SP-API credential set made spiRefreshToken (Services/Sp_API/config.js). Missing means old.
  spApiCredentials: {
    type: String,
    enum: ['old', 'new', 'bidbison'],
    required: false,
  },
  adsRefreshToken:{
    type: String,
    required: false,  
  },
  ProfileId:{
    type: String,
    required: false,
  },
  countryCode:{
    type:String,
    required:false
  },
  country: {
    type: String,
    required: false,
  },
  region: {
    type: String,
    required: false,
    enum: ["NA", "EU", "FE"], // North America, Europe, Far East
  },
  products:[Products],
  TotatProducts:[TotatProductsBasedOnDate],
  // Does the seller get back the VAT/GST Amazon charges on its fees and ads in this marketplace?
  // true = reclaimed (not a cost), false = a cost. Unset = the country default (utils/taxReclaim.js).
  reclaimsVat: {
    type: Boolean,
    required: false,
  },
  // Rotation timestamp for the finance deep-resync sweep (fair scheduling).
  // Absent/null = never deep-resynced → highest priority. Set by freshnessSweeper.
  lastDeepResyncAt: {
    type: Date,
    required: false,
  },
  // SP-API Orders authorization denial, recorded when Amazon returns a 403 that a credential
  // refresh cannot fix (the Orders restricted-data role was never granted, or the grant was
  // revoked). Written by the review processors and CLEARED on the next successful run.
  //
  // Deliberately separate from User.reviewRequestAuthStatus, which is the PRO/trial PLAN gate
  // (see Services/review/scheduledReviewRequestProcessor.js) — writing that field here would
  // permanently disable review requests for a paying customer over a reconnectable auth issue.
  spiOrdersAuthDeniedAt: {
    type: Date,
    required: false,
  },
  spiOrdersAuthDeniedReason: {
    type: String,
    required: false,
  },
  // Refresh-token revocation (Amazon answered `invalid_grant`): the seller removed SellerQI's
  // access, so no retry can succeed until they reconnect. Written by the daily pipeline's token
  // exchange (ScheduledIntegration.generateTokens), CLEARED on the next successful exchange and
  // whenever a new refresh token is saved. Read by BackgroundJobs/accountCredentials.js.
  // Distinct from spiOrdersAuthDeniedAt above, which is one restricted role, not the whole grant.
  spiAuthRevokedAt: {
    type: Date,
    required: false,
  },
  spiAuthRevokedReason: {
    type: String,
    required: false,
  },
  adsAuthRevokedAt: {
    type: Date,
    required: false,
  },
  adsAuthRevokedReason: {
    type: String,
    required: false,
  },
  // Days from ordering stock to it being sellable at Amazon, set by the seller.
  // Unset = the 45-day default (tasks-logics.xlsx "Products to Replenish").
  replenishLeadTimeDays: {
    type: Number,
    required: false,
    min: 1,
    max: 365,
    default: undefined
  }
}, {timestamps: true})


// Define the schema
const SellerSchema = new mongoose.Schema(
  {
    User:{
        type:mongoose.Schema.Types.ObjectId,
        ref:"User",
        require:true
    },
    brand:{
      type:String,
      required:false
    },
    selling_partner_id:{
      type:String,
      required:true,
    },
    sellerAccount:[sellerCentral]
    
  },
  { timestamps: true } // CreatedAt & UpdatedAt automatically managed
);

// Index for efficient queries by User
SellerSchema.index({ User: 1 });

// Create the model
const Seller = mongoose.model("Seller", SellerSchema);

module.exports = Seller;
