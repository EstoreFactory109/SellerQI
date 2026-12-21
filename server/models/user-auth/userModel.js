const mongoose = require("mongoose");

/**
 * An extra email address on a user account. The primary address stays on
 * `User.email` (the unique login key); these are additional recipients.
 * See Services/User/emailAccounts.js for the rules.
 */
const additionalEmailSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: [
        /^([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})$/,
        "Please enter a valid email address",
      ],
    },
    // Ownership proved by entering the emailed code. Unverified addresses can
    // neither receive mail nor be used to sign in.
    isVerified: { type: Boolean, default: false },
    // Whether broadcast mail is delivered here. Independent of verification.
    receivesMail: { type: Boolean, default: true },
    verificationCode: { type: String, default: null, select: false },
    verificationExpiresAt: { type: Date, default: null },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

// ESF staff join from an emailed invitation with nothing but their address, so
// name and phone are optional for them (the inviter may give a nickname, and they
// can fill the rest in from My profile). Every other account still requires them.
// A function, not an arrow: Mongoose calls it with the document as `this`.
function requiredUnlessEsfStaff() {
  return this.accessType !== "esfUser";
}

const userSchema = new mongoose.Schema(
    {
      firstName: {
        type: String,
        required: [requiredUnlessEsfStaff, "First name is required"],
        trim: true,
        minlength: [2, "First name must be at least 2 characters"],
        maxlength: [50, "First name must not exceed 50 characters"],
      },
      lastName: {
        type: String,
        required: [requiredUnlessEsfStaff, "Last name is required"],
        trim: true,
        minlength: [2, "Last name must be at least 2 characters"],
        maxlength: [50, "Last name must not exceed 50 characters"],
      },
      phone: {
        type: String,
        required: [requiredUnlessEsfStaff, "Phone number is required"],

      },
      // True when the stored phone number cannot be trusted and the user should
      // be asked for it. Two cases, told apart by phoneUpdateReason:
      //   'missing'      - Google OAuth signup never collects a phone, so a unique
      //                    placeholder is written to satisfy the required field.
      //   'country_code' - a real number is stored, but without its country code
      //                    (signups from before the country-code fix, and agency
      //                    clients added through the 10-digit-only client form).
      needsPhoneUpdate: {
        type: Boolean,
        default: false,
      },
      phoneUpdateReason: {
        type: String,
        enum: ["missing", "country_code", null],
        default: null,
      },
      // Set on a Google signup, whose admin "New User Registered" email is held
      // back until the real phone number is collected. updateUserPhone clears it
      // atomically and sends the email, so it goes out exactly once.
      adminSignupEmailPending: {
        type: Boolean,
        default: false,
      },
      whatsapp: {
        type: String,
        required: [requiredUnlessEsfStaff, "WhatsApp number is required"],
     
      },
      email: {
        type: String,
        required: [true, "Email is required"],
        unique: true,
        trim: true,
        lowercase: true,
        match: [
          /^([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})$/,
          "Please enter a valid email address",
        ],
      },

      password: {
        type: String,
        required: false, // Not required for agency clients or Google accounts
        minlength: [8, "Password must be at least 8 characters long"],
        select: false, // Prevents returning password in queries
      },
      // How the account was created. Provenance only — what a user can actually
      // sign in with is decided by whether `password` is set, since linking lets a
      // password account also use Google.
      authProvider: {
        type: String,
        enum: ["password", "google"],
        default: "password",
      },
      // Extra addresses this user has added and verified. The primary address
      // above remains the login key; these receive mail alongside it and can
      // also be used to sign in once verified.
      additionalEmails: {
        type: [additionalEmailSchema],
        default: [],
      },
      // Lets the primary address be muted like any other, without giving up its
      // role as the login identity.
      primaryReceivesMail: {
        type: Boolean,
        default: true,
      },
      agencyId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: false, // Set when user is a client of an agency
        default: null,
      },
      isAgencyClient: {
        type: Boolean,
        default: false, // True if user is a client of an agency
      },
      allTermsAndConditionsAgreed: {
        type: Boolean,
        required: [true, "Terms and conditions agreement is required"],
        validate: {
          validator: function(value) {
            return value === true;
          },
          message: "You must agree to the Terms of Use and Privacy Policy"
        }
      },
      profilePic:{
        type: String,
        required: false,
        default:""
      },
      accessType: {
        type: String,
        required: [true, "Access type is required"],
        // "esfUser" = internal eStore Factory staff. They sign in at the ESF
        // portal only (blocked from /app/login) and manage ESF clients.
        enum: ["user", "superAdmin", "enterpriseAdmin", "esfUser"],
        default: "user"
      },
      // True if this user is a client created through the ESF staff portal.
      // Deliberately separate from isAgencyClient/agencyId so ESF clients never
      // appear in an agency owner's list (their queries match agencyId/adminId).
      isEsfClient: {
        type: Boolean,
        default: false,
      },
      // This person's id across eStore Factory and its apps (BidBison, Refunzo): the subject of the
      // shared sign-in and the key of their eStore Factory billing (server/esf). Set when they sign
      // up on eStore Factory's pages, or the first time an older account signs in there.
      sfUserId: {
        type: String,
        default: null,
      },
      // Set when the account was copied from another app so the person keeps one sign-in (the one-time BidBison move,
      // scripts/migrations/linkBidBisonAccounts.js and linkRefunzoAccounts.js). Null for everyone who signed up here.
      movedFrom: {
        type: String,
        enum: ["bidbison", "refunzo", null],
        default: null,
      },
      // No SellerQI email of any kind (analysis ready, weekly report, alerts, reminders). Set for customers of BidBison
      // and Refunzo whose data SellerQI fetches in the background (scripts/migrations/startQuietFetches.js): they did not
      // ask for SellerQI. Their dashboard still unlocks when the first fetch finishes.
      noSellerQiEmails: {
        type: Boolean,
        default: false,
      },
      // The Google account (its `sub`) this person signs in with on the eStore Factory pages. Null until they use Google there.
      googleSub: {
        type: String,
        default: null,
      },
      // Made an ESF client by buying a Fix it package (not by staff): dropped back to a
      // normal seller when their Fix it ends (Services/Stripe/FixItEsfClient.js).
      esfViaFixIt: {
        type: Boolean,
        default: false,
      },
      // Ever bought a Fix it package: keeps the Status page (what the team did) after
      // they stop being an ESF client.
      fixItHistory: {
        type: Boolean,
        default: false,
      },
      // When the seller told us (the "Completed" button on /fix-it/share-access) that they
      // shared their Seller Central access with eStore Factory. Their word, not verified —
      // the team is emailed to check it. Null: not yet, so the guide and a reminder show.
      esfAccessSharedAt: {
        type: Date,
        default: null,
      },
      // A card the seller paid with (a Fix it package — Services/Stripe/FixItCard.js). Only
      // what the admin panel shows: brand and last 4, never the card itself. Stripe is not asked
      // to keep it. cardAddedAt is the first time; brand/last4 follow the latest payment.
      cardAddedAt: {
        type: Date,
        default: null,
      },
      cardBrand: {
        type: String,
        default: null,
      },
      cardLast4: {
        type: String,
        default: null,
      },
      // Which staff member added this client. Audit only — every ESF staff
      // member can see every ESF client.
      esfAddedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: false,
        default: null,
      },
      // The Zoho project this client's work is tracked in. Projects are created
      // in Zoho, never here — the portal only ever LINKS an existing one, so
      // these fields mirror a Zoho project rather than owning it (the one exception:
      // a Fix it purchase by an unlinked client, Services/Stripe/FixItZohoService.js,
      // creates one named after their brand). A plain nested
      // path (not a sub-schema) so no stray _id is added.
      // See Services/Zoho/ZohoProjectLinks.js.
      zohoProject: {
        projectId: { type: String, default: null },
        projectName: { type: String, default: null },
        // Captured at link time so a later portal switch is detectable rather
        // than silently pointing the id at a different Zoho account.
        portalId: { type: String, default: null },
        linkedAt: { type: Date, default: null },
        linkedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      },
      // The Zoho Billing customer this client is invoiced as. Resolved ONCE by
      // email and then pinned by id, because the two systems disagree about
      // identity: a client's SellerQI login is a person's address while their
      // Billing record is often a shared company/channel alias. Matching by email
      // on every sync would silently lose a client's invoice history the day
      // either address changes. See Services/Zoho/ZohoBillingSync.js.
      zohoBilling: {
        customerId: { type: String, default: null },
        customerName: { type: String, default: null },
        // Which address resolved the match, kept so a later mismatch is
        // explainable rather than mysterious.
        matchedEmail: { type: String, default: null },
        linkedAt: { type: Date, default: null },
        // When we last ASKED Zoho who this client is, whether or not we found
        // anyone. Without it a client with no Billing record is re-looked-up every
        // night forever, which is the one cost the due-rule exists to avoid.
        lastLookupAt: { type: Date, default: null },
        // How the link was made: 'email' (the nightly match) or 'manual' (an admin picked
        // the customer, because the Billing email differs from the SellerQI one), and by whom.
        linkSource: { type: String, enum: ['email', 'manual', null], default: null },
        linkedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        // Set when an admin UNLINKS: stops the nightly email match quietly re-linking the
        // customer they just removed. Cleared by the next manual link.
        autoMatchDisabled: { type: Boolean, default: false },
      },
      /**
       * Stable anonymous reference for this client, e.g. "EF-1184".
       *
       * Used to label their conversations where neither a Zoho project nor a brand
       * exists — which on the live data is most clients. RANDOM, never derived from
       * the email, name or _id: staff can list every client's address from the
       * Clients page, and a derived code could be recomputed for all of them and
       * joined back to the inbox, de-anonymising every thread in one script.
       *
       * Assigned once, on first need, and never changed — it is how a client is
       * recognised across conversations. See Services/User/esfClientLabel.js.
       */
      esfClientRef: {
        type: String,
        default: null,
      },
      // Role inside the ESF staff portal. Only meaningful when
      // accessType === 'esfUser'. See Services/User/esfRoles.js for the rules.
      // 'owner' is never assignable through the API - it is seeded.
      esfRole: {
        type: String,
        enum: ["owner", "admin", "member"],
        default: "member",
      },
      // Pages this staff member may NOT open inside an ESF client's account.
      // A blocklist, so empty === full access and new pages default to visible.
      // Only meaningful when accessType === 'esfUser'. See Services/User/esfPages.js.
      esfDeniedPages: {
        type: [String],
        default: [],
      },
      /**
       * ESF clients this staff member is allocated to, and may therefore see.
       *
       * An ALLOW-list, which is the opposite polarity to esfDeniedPages directly above,
       * and deliberately so. That one is a blocklist because a page added later should
       * default to VISIBLE. A client added later must default to INVISIBLE — otherwise
       * every new client silently appears for every member, which is the whole thing
       * this field exists to stop. The two cannot share a shape.
       *
       * Empty always means empty: a member with nothing allocated sees nothing. There is
       * no "unrestricted" sentinel because exemption is decided by ROLE — owner and
       * admin skip this field entirely — so there is never a case where an empty array
       * has to be told apart from an absent one.
       *
       * Only meaningful when accessType === 'esfUser'. See Services/User/esfClientScope.js.
       */
      esfAllowedClients: {
        type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
        default: [],
      },
      // Stamped on ESF portal login; shown in the portal's team member list.
      lastLoginAt: {
        type: Date,
        required: false,
        default: null,
      },
      // Activity monitoring: when the seller (or a member of their account) was last actually
      // using SellerQI, and on which page. Staff opening the account never move these.
      lastActiveAt: {
        type: Date,
        default: null,
      },
      lastActivePath: {
        type: String,
        default: null,
      },
      packageType:{
        type:String,
        required:true,
        enum: ["LITE", "PRO", "AGENCY"],
        default:"PRO"
      },
      agencyName: {
        type: String,
        required: false, // Required only for AGENCY packageType users (validated at controller level)
        trim: true,
        maxlength: [100, "Agency name must not exceed 100 characters"],
      },
      subscriptionStatus: {
        type: String,
        enum: ["active", "inactive", "cancelled", "past_due", "trialing", "incomplete"],
        default: "active"
      },
      isInTrialPeriod: {
        type: Boolean,
        default: false
      },
      trialEndsDate: {
        type: Date,
        required: false
      },
      servedTrial: {
        type: Boolean,
        default: false
      },
      adminId:{
        type:mongoose.Schema.Types.ObjectId,
        ref:'User',
        require:false
      },
      sellerCentral:{
        type:mongoose.Schema.Types.ObjectId,
        ref:'Seller',
        require:false
      },
      // The sign-up code, hashed (Services/User/OtpService.js): valid until otpExpiresAt, otpAttempts tries.
      OTP: {
        type: String,
        required: false,
      },
      otpExpiresAt: { type: Date, default: null },
      otpAttempts: { type: Number, default: 0 },
      otpSentAt: { type: Date, default: null },
      // sha256 of the sign-up browser's sqi_signup cookie (Services/User/SignupBrowser.js): the password set at sign-up is
      // kept only when the code is entered in that browser, so nobody can re-register someone else's address with their password.
      signupNonceHash: { type: String, default: null, select: false },
      isVerified: {
        type: Boolean,
        default: false,
      },
      // One entry per signed-in device. A list rather than a single value because
      // impersonation and agency client-switching mint a refresh token against a
      // user id other than the caller's, so one user legitimately has several live
      // sessions at once and a single field would evict the real owner.
      refreshTokens: {
        type: [String],
        default: [],
      },
      resetPasswordCode: {
        type: String,
        required: false,
      },
      listFinancialEvents: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "ListFinancialEvents",
        required: false,
      },
      numberOfProductReviews: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "NumberOfProductReviews",
        required: false,
      },
      restockInventoryRecommendations: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "RestockInventoryRecommendations",
        required: false,
      },
      GET_FBA_INVENTORY_PLANNING_DATA: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "GET_FBA_INVENTORY_PLANNING_DATA",
        required: false,
      },
      GET_V2_SELLER_PERFORMANCE_REPORT: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "GET_V2_SELLER_PERFORMANCE_REPORT",
        required: false,
      },
      APlusContent:{
        type:mongoose.Schema.Types.ObjectId,
        ref:"APlusContent",
        require:true
      },
      connectAccountReminder:{
        type:Number,
        default:2
      },
      analyseAccountSuccess:{
        type:Number,
        default:1
      },
      subscribedToAlerts: {
        type: Boolean,
        default: true
      },
      // The marketplace the user last picked in a page's marketplace switcher. Used when a
      // request names no marketplace and carries no location cookie (see getLocation.js).
      preferredMarketplace: {
        country: { type: String, default: null },
        region: { type: String, enum: ['NA', 'EU', 'FE', null], default: null },
      },
      FirstAnalysisDone: {
        type: Boolean,
        default: false
      },
      reviewRequestAuthStatus: {
        type: Boolean,
        default: false,
        index: true,
      },
      // Set when the six-month inactivity warning email is confirmed sent.
      // Gates the 3-day grace period before auto-cleanup and prevents re-sending.
      sixMonthWarningSentAt: {
        type: Date,
        required: false,
        default: null,
      },
      // Set when this account's operational data was auto-purged (6-month
      // inactivity cleanup) or manually purged by an admin. The User document
      // itself is kept for audit/history — only Seller + other collections
      // are removed. Null means the account has never been purged.
      purgedAt: {
        type: Date,
        required: false,
        default: null,
      },
    },
    {
      timestamps: true, // Adds createdAt and updatedAt fields
    }
  );

// Indexes for better query performance
// Note: email index is automatically created by unique: true in schema
// A phone number belongs to one account, but ESF staff join with no phone at all.
// Partial, so only stored numbers are unique: a plain unique index counts every
// missing phone as null, lets the first phoneless account in and rejects the rest
// (E11000 dup key { phone: null } on every later ESF invitation).
userSchema.index(
  { phone: 1 },
  { unique: true, name: "phone_1", partialFilterExpression: { phone: { $type: "string" } } }
);
// One SellerQI account per eStore Factory person (partial: most accounts have none).
userSchema.index(
  { sfUserId: 1 },
  { unique: true, name: "sfUserId_1", partialFilterExpression: { sfUserId: { $type: "string" } } }
);
userSchema.index(
  { googleSub: 1 },
  { unique: true, name: "googleSub_1", partialFilterExpression: { googleSub: { $type: "string" } } }
);
userSchema.index({ packageType: 1 });
userSchema.index({ subscriptionStatus: 1 });
userSchema.index({ isInTrialPeriod: 1 });
userSchema.index({ isVerified: 1 });
// Who is linked to a Zoho Billing customer — duplicate checks on manual and email links.
userSchema.index({ 'zohoBilling.customerId': 1 });
userSchema.index({ agencyId: 1 });
userSchema.index({ isAgencyClient: 1 });
// Compound indexes for common queries
userSchema.index({ packageType: 1, subscriptionStatus: 1 });
userSchema.index({ isVerified: 1, packageType: 1 });
userSchema.index({ agencyId: 1, isAgencyClient: 1 });
// Sign-in and recipient lookups match on any of a user's addresses.
userSchema.index({ 'additionalEmails.email': 1 });
// ESF portal: list all staff-managed clients, newest first
userSchema.index({ isEsfClient: 1, createdAt: -1 });
// ESF portal: "which client is this Zoho project already linked to?" — asked for
// every row of the project picker, so it must not be a collection scan.
userSchema.index({ 'zohoProject.projectId': 1 });
// ESF portal: list staff accounts
userSchema.index({ accessType: 1 });
// ESF portal: "which members is this client allocated to?" — asked when a client is
// removed, to clear it from every allocation that still names it.
userSchema.index({ esfAllowedClients: 1 });
// Used by the six-month inactivity cleanup cron to scan candidates efficiently
userSchema.index({ purgedAt: 1 });
userSchema.index({ sixMonthWarningSentAt: 1 });

const User = mongoose.models.User || mongoose.model("User", userSchema);
module.exports = User;
