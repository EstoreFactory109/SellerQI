/**
 * fullUserDataPurgeService.js
 *
 * Purges all remaining operational user data from every collection that
 * references the user. Call this after deleteUserById has removed the
 * user's Seller document(s).
 *
 * Whether the User document survives is decided by the caller, not here:
 * the six-month inactivity cleanup keeps it (stamped with purgedAt), while an
 * admin's manual delete removes it. See deleteUserService.js.
 *
 * Billing history (Subscription + PaymentLogs) follows the same split, via the
 * `includeBillingHistory` option:
 *   - six-month cleanup: kept, because the account itself is kept and the person
 *     can come back.
 *   - admin manual delete: removed, since nothing of the account remains.
 *
 * Keeping this list complete matters: any model with a `ref: 'User'` field that
 * is missing below leaves rows behind forever. To audit, compare the entries
 * here against `grep -rl "ref: 'User'" server/models`.
 *
 * Used by the dedicated delete-user worker; does not touch existing delete flow or other workers.
 */

const mongoose = require('mongoose');
const logger = require('../../utils/Logger.js');

// Models keyed by User (ObjectId)
const JobStatus = require('../../models/system/JobStatusModel.js');
const UserUpdateSchedule = require('../../models/user-auth/UserUpdateScheduleModel.js');
const Task = require('../../models/MCP/TaskModel.js');
const TaskItem = require('../../models/MCP/TaskItemModel.js');
const IssuesDataChunks = require('../../models/system/IssuesDataChunksModel.js');
const IssuesData = require('../../models/system/IssuesDataModel.js');
const IssueSummary = require('../../models/system/IssueSummaryModel.js');
const TopOpportunities = require('../../models/system/TopOpportunitiesModel.js');
const EsfSuggestedWork = require('../../models/system/EsfSuggestedWorkModel.js');
const EsfUntapped = require('../../models/system/EsfUntappedModel.js');
const { EsfBillingProfile, EsfBillingInvoice } = require('../../models/system/EsfBillingModels.js');
const { EmailThread, EmailMessage } = require('../../models/system/EmailThreadModels.js');
const TaskRequest = require('../../models/system/TaskRequestModel.js');
const TopProducts = require('../../models/system/TopProductsModel.js');
const Cogs = require('../../models/finance/CogsModel.js');
const ProductWiseStorageFees = require('../../models/finance/ProductWiseStorageFees.js');
const FBAFees = require('../../models/finance/FBAFeesModel.js');
const PPCMetrics = require('../../models/amazon-ads/PPCMetricsModel.js');
const GetDateWisePPCspend = require('../../models/amazon-ads/GetDateWisePPCspendModel.js');
const PPCUnitsSold = require('../../models/amazon-ads/PPCUnitsSoldModel.js');
const NegativeKeywords = require('../../models/amazon-ads/NegetiveKeywords.js');
const { KeywordRecommendations, AsinKeywordRecommendations } = require('../../models/amazon-ads/KeywordRecommendationsModel.js');
const adsKeywordsPerformance = require('../../models/amazon-ads/adsKeywordsPerformanceModel.js');
const adsgroupModel = require('../../models/amazon-ads/adsgroupModel.js');
const CampaignModel = require('../../models/amazon-ads/CampaignModel.js');
const SearchTermsModel = require('../../models/amazon-ads/SearchTermsModel.js');
const keywordModel = require('../../models/amazon-ads/keywordModel.js');
const keywordChunkModel = require('../../models/amazon-ads/keywordChunkModel.js');
const negativeKeywordChunkModel = require('../../models/amazon-ads/negativeKeywordChunkModel.js');
const campaignChunkModel = require('../../models/amazon-ads/campaignChunkModel.js');
const adsGroupChunkModel = require('../../models/amazon-ads/adsGroupChunkModel.js');
const KeywordTrackingModel = require('../../models/amazon-ads/KeywordTrackingModel.js');
const ProductWiseSponsoredAdsData = require('../../models/amazon-ads/ProductWiseSponseredAdsModel.js');
const ProductWiseSponsoredAdsItem = require('../../models/amazon-ads/ProductWiseSponsoredAdsItemModel.js');
const ProductWiseFBAData = require('../../models/inventory/ProductWiseFBADataModel.js');
const ProductWiseFBADataItem = require('../../models/inventory/ProductWiseFBADataItemModel.js');
const GET_FBA_FULFILLMENT_INBOUND_NONCOMPLIANCE = require('../../models/inventory/GET_FBA_FULFILLMENT_INBOUND_NONCOMPLAIANCE_DATA.js');
const EmailLogs = require('../../models/system/EmailLogsModel.js');
const UserAccountLogs = require('../../models/system/ErrorLogs.js');
const UserPageView = require('../../models/system/UserPageViewModel.js');
const ExportJob = require('../../models/system/ExportJobModel.js');
const exportStore = require('../Exports/exportStore.js');

const ListingItemsKeyword = require('../../models/products/ListingItemsKeywordModel.js');
const ListingItems = require('../../models/products/GetListingItemsModel.js');
const BuyBoxData = require('../../models/MCP/BuyBoxDataModel.js');
const LedgerSummaryView = require('../../models/finance/LedgerSummaryViewModel.js');
const LedgerSummaryViewItem = require('../../models/finance/LedgerSummaryViewItemModel.js');
const LedgerDetailViewItem = require('../../models/finance/LedgerDetailViewItemModel.js');
const FBAReimbursementsItem = require('../../models/finance/FBAReimbursementsItemModel.js');
const StrandedInventoryUIData = require('../../models/inventory/GET_STRANDED_INVENTORY_UI_DATA_MODEL.js');
const StrandedInventoryUIDataItem = require('../../models/inventory/StrandedInventoryUIDataItemModel.js');
const AsinWiseSalesForBigAccounts = require('../../models/MCP/AsinWiseSalesForBigAccountsModel.js');
const LongTermStorageFees = require('../../models/finance/LongTermStorageFeesModel.js');
const RestockInventoryRecommendations = require('../../models/inventory/GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT_Model.js');
const EconomicsMetrics = require('../../models/MCP/EconomicsMetricsModel.js');
const ProductWiseSales = require('../../models/products/ProductWiseSalesModel.js');
const OrderAndRevenue = require('../../models/products/OrderAndRevenueModel.js');
const FBAReimbursements = require('../../models/finance/FBAReimbursementsModel.js');
const AgencySeller = require('../../models/user-auth/AgencySellerModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const DataFetchTracking = require('../../models/system/DataFetchTrackingModel.js');
const AccountHistory = require('../../models/user-auth/AccountHistory.js');
const LedgerDetailView = require('../../models/finance/LedgerDetailViewModel.js');
const V2_Seller_Performance_Report = require('../../models/seller-performance/V2_Seller_Performance_ReportModel.js');
const APlusContent = require('../../models/seller-performance/APlusContentModel.js');
const APlusPremium = require('../../models/seller-performance/APlusPremiumModel.js');
const CompetitiveOffers = require('../../models/products/CompetitiveOffersModel.js');
const SuppressedListings = require('../../models/products/SuppressedListingsModel.js');
const RemovalOrders = require('../../models/inventory/RemovalOrdersModel.js');
const CustomerReturns = require('../../models/inventory/CustomerReturnsModel.js');
const TaskActionLog = require('../../models/MCP/TaskActionLogModel.js');
const AmazonChangeRequest = require('../../models/MCP/AmazonChangeRequestModel.js');
const NotificationSubscription = require('../../models/MCP/NotificationSubscriptionModel.js');
const ListingChangeEvent = require('../../models/products/ListingChangeEventModel.js');
const RefundOrder = require('../../models/finance/RefundOrderModel.js');
const AdsTargetSnapshot = require('../../models/amazon-ads/AdsTargetSnapshotModel.js');
const WeeklySignals = require('../../models/products/WeeklySignalsModel.js');
const RemovalReceipt = require('../../models/inventory/RemovalReceiptModel.js');
const BrandOfferSnapshot = require('../../models/products/BrandOfferSnapshotModel.js');
const AuthorizedReseller = require('../../models/products/AuthorizedResellerModel.js');
const NumberOfProductReviews = require('../../models/seller-performance/NumberOfProductReviewsModel.js');
// Alert.js exports a map of discriminators, not a model. Importing the module
// object made `Alert.deleteMany` undefined, so every alert purge threw and was
// swallowed by the per-collection try/catch — alerts were never purged. The base
// model has no __t filter, so deleting through it covers all alert types.
const { Alert } = require('../../models/alerts/Alert.js');
const GET_FBA_INVENTORY_PLANNING_DATA = require('../../models/inventory/GET_FBA_INVENTORY_PLANNING_DATA_Model.js');
const V1_Seller_Performance_Report = require('../../models/seller-performance/V1_Seller_Performance_Report_Model.js');
const QMateChat = require('../../models/ai/QMateChatModel.js');
const ProductWiseFinancial = require('../../models/finance/ProductWiseFinancialModel.js');
const WeekLyFinance = require('../../models/finance/WeekLyFinanceModel.js');
const ShipmentModel = require('../../models/inventory/ShipmentModel.js');
// Finance / expense / review collections added later than this service. They were
// never in the purge lists below, so they accumulated rows for purged users.
const AsinRelationship = require('../../models/finance/AsinRelationshipModel.js');
const AsinWiseSalesDateItem = require('../../models/finance/AsinWiseSalesDateItemModel.js');
const AsinWiseSalesItem = require('../../models/finance/AsinWiseSalesItemModel.js');
const AsinWiseSalesRun = require('../../models/finance/AsinWiseSalesRunModel.js');
const DailyOverheadFinance = require('../../models/finance/DailyOverheadFinanceModel.js');
const DailySkuFinance = require('../../models/finance/DailySkuFinanceModel.js');
const ExpenseAmazonFeeCategoryAgg = require('../../models/finance/ExpenseAmazonFeeCategoryAggModel.js');
const ExpenseAmazonFeeDateAgg = require('../../models/finance/ExpenseAmazonFeeDateAggModel.js');
const ExpenseCategoryAgg = require('../../models/finance/ExpenseCategoryAggModel.js');
const ExpenseDateAgg = require('../../models/finance/ExpenseDateAggModel.js');
const ExpenseRawRow = require('../../models/finance/ExpenseRawRowModel.js');
const ExpenseReportRun = require('../../models/finance/ExpenseReportRunModel.js');
const ExpenseSkuAgg = require('../../models/finance/ExpenseSkuAggModel.js');
const ExpenseSkuDateAgg = require('../../models/finance/ExpenseSkuDateAggModel.js');
const FinanceBackfillCursor = require('../../models/finance/FinanceBackfillCursorModel.js');
const FinanceSyncLog = require('../../models/finance/FinanceSyncLogModel.js');
const PendingExpenseOrder = require('../../models/finance/PendingExpenseOrderModel.js');
const SalesOrderId = require('../../models/finance/SalesOrderIdModel.js');
const FbaInventoryApiDetail = require('../../models/inventory/FbaInventoryApiDetailModel.js');
const SalesOnlyMetrics = require('../../models/MCP/SalesOnlyMetricsModel.js');
const ReviewIngestSlice = require('../../models/review/ReviewIngestSliceModel.js');
const ReviewOrderItem = require('../../models/review/ReviewOrderItemModel.js');
const ReviewOrder = require('../../models/review/ReviewOrderModel.js');
const ListingFixStatus = require('../../models/system/ListingFixStatusModel.js');
const WhatsAppLink = require('../../models/user-auth/WhatsAppLinkModel.js');
const EsfInvite = require('../../models/user-auth/EsfInviteModel.js');
const AccountMember = require('../../models/user-auth/AccountMemberModel.js');

// Billing history — purged only for an admin's manual delete, see below.
const Subscription = require('../../models/user-auth/SubscriptionModel.js');
const PaymentLogs = require('../../models/system/PaymentLogsModel.js');
const ZohoCloseMatch = require('../../models/system/ZohoCloseMatchModel.js');
const DriveReportFolder = require('../../models/system/DriveReportFolderModel.js');
const FixItPurchase = require('../../models/system/FixItPurchaseModel.js');
const FixItSubscription = require('../../models/system/FixItSubscriptionModel.js');
const FixItWorkOrder = require('../../models/system/FixItWorkOrderModel.js');
const FixItSubtask = require('../../models/system/FixItSubtaskModel.js');
// eStore Factory billing (BidBison plans, Refunzo commission, the one Stripe customer and card).
const BillingAccount = require('../../models/billing/BillingAccountModel.js');
const ProductSubscription = require('../../models/billing/ProductSubscriptionModel.js');
const CustomerInvoice = require('../../models/billing/CustomerInvoiceModel.js');
const RefunzoUsage = require('../../models/billing/RefunzoUsageModel.js');
const CommissionInvoice = require('../../models/billing/CommissionInvoiceModel.js');
const AppAccount = require('../../models/platform/AppAccountModel.js');
const MovedConnection = require('../../models/platform/MovedConnectionModel.js');
const IntegrationOutbox = require('../../models/platform/IntegrationOutboxModel.js');
const SharedAppReport = require('../../models/platform/SharedAppReportModel.js');
const PlatformDataState = require('../../models/platform/PlatformDataStateModel.js');

/** @type {{ model: import('mongoose').Model, key: string }[]} Collections with User (ObjectId) */
const collectionsWithUser = [
    // ESF portal invitations. Listed twice because the collection references a
    // user two ways: invitations this person SENT, and the invitation they
    // accepted to join. Deleting the inviter must also kill their outstanding
    // invite links.
    { model: EsfInvite, key: 'invitedBy' },
    { model: EsfInvite, key: 'acceptedUserId' },
    // Members of this seller account. They have no data of their own; without the
    // account they belong to, their invitations and sign-ins are meaningless.
    { model: AccountMember, key: 'owner' },
    // Holds Amazon refresh tokens from multi-marketplace onboarding.
    { model: RegionGrant, key: 'User' },
    { model: ListingItemsKeyword, key: 'User' },
    { model: ListingItems, key: 'User' },
    { model: BuyBoxData, key: 'User' },
    { model: LedgerSummaryView, key: 'User' },
    { model: LedgerSummaryViewItem, key: 'User' },
    { model: StrandedInventoryUIData, key: 'User' },
    { model: StrandedInventoryUIDataItem, key: 'User' },
    { model: AsinWiseSalesForBigAccounts, key: 'User' },
    { model: LongTermStorageFees, key: 'User' },
    { model: RestockInventoryRecommendations, key: 'User' },
    { model: EconomicsMetrics, key: 'User' },
    { model: ProductWiseSales, key: 'User' },
    { model: OrderAndRevenue, key: 'User' },
    { model: FBAReimbursements, key: 'User' },
    { model: FBAReimbursementsItem, key: 'User' },
    { model: AgencySeller, key: 'User' },
    { model: DataFetchTracking, key: 'User' },
    { model: AccountHistory, key: 'User' },
    { model: LedgerDetailView, key: 'User' },
    // Item collection holding the actual rows. MUST be purged with its parent, whose
    // embedded array is no longer written — otherwise the rows outlive the account.
    { model: LedgerDetailViewItem, key: 'User' },
    { model: V2_Seller_Performance_Report, key: 'User' },
    { model: APlusContent, key: 'User' },
    { model: APlusPremium, key: 'User' },
    { model: CompetitiveOffers, key: 'User' },
    { model: SuppressedListings, key: 'User' },
    { model: RemovalOrders, key: 'User' },
    { model: CustomerReturns, key: 'User' },
    { model: TaskActionLog, key: 'userId' },
    { model: AmazonChangeRequest, key: 'userId' },
    { model: NotificationSubscription, key: 'userId' },
    { model: ListingChangeEvent, key: 'User' },
    { model: RefundOrder, key: 'User' },
    { model: AdsTargetSnapshot, key: 'userId' },
    { model: WeeklySignals, key: 'User' },
    { model: RemovalReceipt, key: 'User' },
    { model: BrandOfferSnapshot, key: 'User' },
    { model: AuthorizedReseller, key: 'User' },
    { model: NumberOfProductReviews, key: 'User' },
    { model: Alert, key: 'User' },
    { model: GET_FBA_INVENTORY_PLANNING_DATA, key: 'User' },
    { model: V1_Seller_Performance_Report, key: 'User' },
    { model: QMateChat, key: 'User' },
    { model: WeekLyFinance, key: 'User' },
    { model: ShipmentModel, key: 'User' },
    // Finance / expense / sales
    { model: AsinRelationship, key: 'User' },
    { model: AsinWiseSalesDateItem, key: 'User' },
    { model: AsinWiseSalesItem, key: 'User' },
    { model: AsinWiseSalesRun, key: 'User' },
    { model: DailyOverheadFinance, key: 'User' },
    { model: DailySkuFinance, key: 'User' },
    { model: ExpenseAmazonFeeCategoryAgg, key: 'User' },
    { model: ExpenseAmazonFeeDateAgg, key: 'User' },
    { model: ExpenseCategoryAgg, key: 'User' },
    { model: ExpenseDateAgg, key: 'User' },
    { model: ExpenseRawRow, key: 'User' },
    { model: ExpenseReportRun, key: 'User' },
    { model: ExpenseSkuAgg, key: 'User' },
    { model: ExpenseSkuDateAgg, key: 'User' },
    { model: FinanceBackfillCursor, key: 'User' },
    { model: FinanceSyncLog, key: 'User' },
    { model: PendingExpenseOrder, key: 'User' },
    { model: SalesOrderId, key: 'User' },
    // Inventory / metrics
    { model: FbaInventoryApiDetail, key: 'User' },
    { model: SalesOnlyMetrics, key: 'User' },
    // Review request data
    { model: ReviewIngestSlice, key: 'User' },
    { model: ReviewOrderItem, key: 'User' },
    { model: ReviewOrder, key: 'User' },
];

/** ProductWiseFinancial uses lowercase userid */
const collectionsWithUserId = [
    // Billing history lives in billingHistoryCollections below, not here — it is
    // only purged when the caller asks for it (admin manual delete).
    { model: JobStatus, key: 'userId' },
    { model: UserUpdateSchedule, key: 'userId' },
    { model: Task, key: 'userId' },
    { model: TaskItem, key: 'userId' },
    // Zoho tasks the team closed, matched to this seller's tasks (ZohoCloseSync).
    { model: ZohoCloseMatch, key: 'userId' },
    // Which Google Drive folder holds this client's report PDFs. The PDFs themselves are
    // ESF's records in ESF's Drive and are not deleted from here.
    { model: DriveReportFolder, key: 'userId' },
    { model: IssuesDataChunks, key: 'userId' },
    { model: IssuesData, key: 'userId' },
    { model: IssueSummary, key: 'userId' },
    // The two stored AI views. Derived from TaskItem, but they hold their own
    // per-account rows (narrated opportunity and product text), so they leak the
    // same way anything else keyed by userId would if left off this list.
    { model: TopOpportunities, key: 'userId' },
    { model: TopProducts, key: 'userId' },
    // The ESF client's audit findings matched against their agency's Zoho tasks.
    // Derived and rebuildable, but it copies the opportunity titles and dollar
    // amounts, so it leaks exactly like the two rows above if left off this list.
    { model: EsfSuggestedWork, key: 'userId' },
    // The Untapped page's opportunities. Rebuildable from Zoho in one sync, but each
    // body is a paragraph written about THIS client's business — their search volumes,
    // what their competitors do, what they are losing and to whom. More revealing per
    // row than anything else in this list, and it must not outlive the account.
    { model: EsfUntapped, key: 'userId' },
    // Synced Zoho Billing. Rebuildable from Zoho, but these hold a company's billing
    // ADDRESS, invoice amounts and the last four digits of a card — the most
    // sensitive rows this integration stores, and the least defensible to leave
    // behind after a deletion request.
    { model: EsfBillingProfile, key: 'userId' },
    { model: EsfBillingInvoice, key: 'userId' },
    // The client's email conversation with ESF. Redacted here and re-derivable from
    // Gmail, but it still holds their own words and the address replies were sent to,
    // so it cannot survive a deletion request.
    { model: EmailThread, key: 'userId' },
    { model: EmailMessage, key: 'userId' },
    { model: TaskRequest, key: 'userId' },
    { model: Cogs, key: 'userId' },
    { model: ProductWiseStorageFees, key: 'userId' },
    { model: FBAFees, key: 'userId' },
    { model: PPCMetrics, key: 'userId' },
    { model: GetDateWisePPCspend, key: 'userId' },
    { model: PPCUnitsSold, key: 'userId' },
    { model: adsKeywordsPerformance, key: 'userId' },
    { model: adsgroupModel, key: 'userId' },
    { model: CampaignModel, key: 'userId' },
    { model: SearchTermsModel, key: 'userId' },
    { model: keywordModel, key: 'userId' },
    { model: keywordChunkModel, key: 'userId' },
    { model: KeywordTrackingModel, key: 'userId' },
    { model: ProductWiseSponsoredAdsData, key: 'userId' },
    { model: ProductWiseSponsoredAdsItem, key: 'userId' },
    { model: ProductWiseFBAData, key: 'userId' },
    { model: ProductWiseFBADataItem, key: 'userId' },
    { model: GET_FBA_FULFILLMENT_INBOUND_NONCOMPLIANCE, key: 'userId' },
    { model: UserAccountLogs, key: 'userId' },
    { model: UserPageView, key: 'userId' },
    { model: ListingFixStatus, key: 'userId' },
    { model: WhatsAppLink, key: 'userId' },
    // eStore Factory: whether the person has an account in BidBison / Refunzo, and the messages
    // still waiting to be sent to those apps about them.
    { model: AppAccount, key: 'userId' },
    { model: MovedConnection, key: 'userId' },
    { model: IntegrationOutbox, key: 'userId' },
    { model: SharedAppReport, key: 'userId' },
    { model: PlatformDataState, key: 'userId' },
];

/**
 * Billing history. Purged ONLY when the caller passes includeBillingHistory — the
 * six-month cleanup keeps the account, so its payment record is kept with it; an
 * admin's manual delete removes the account, so this goes too.
 */
const billingHistoryCollections = [
    { model: Subscription, key: 'userId' },
    { model: PaymentLogs, key: 'userId' },
    // Fix it package purchases are payments too.
    { model: FixItPurchase, key: 'userId' },
    { model: FixItSubscription, key: 'userId' },
    { model: FixItWorkOrder, key: 'userId' },
    { model: FixItSubtask, key: 'userId' },
    // eStore Factory billing: its plans, invoices and Refunzo commission are payments as well.
    { model: BillingAccount, key: 'userId' },
    { model: ProductSubscription, key: 'userId' },
    { model: CustomerInvoice, key: 'userId' },
    { model: RefunzoUsage, key: 'userId' },
    { model: CommissionInvoice, key: 'userId' },
];

/** EmailLogs uses receiverId */
const collectionsWithReceiverId = [{ model: EmailLogs, key: 'receiverId' }];

/** ProductWiseFinancial uses userid (lowercase) */
const collectionsWithUserid = [{ model: ProductWiseFinancial, key: 'userid' }];

/** Some models store userId as string (use string for query) */
const collectionsWithUserIdString = [
    { model: ExportJob, key: 'userId' },
    { model: NegativeKeywords, key: 'userId' },
    // Overflow-chunk siblings. Must be purged alongside their primary snapshot or the
    // chunk documents outlive the account. See utils/snapshotChunkStore.js.
    { model: negativeKeywordChunkModel, key: 'userId' },
    { model: campaignChunkModel, key: 'userId' },
    { model: adsGroupChunkModel, key: 'userId' },
    { model: AsinKeywordRecommendations, key: 'userId' },
    { model: KeywordRecommendations, key: 'userId' },
];

const DELAY_BETWEEN_COLLECTIONS_MS = 100;

/**
 * Run deleteMany for one collection; returns deleted count.
 * @param {import('mongoose').Model} model
 * @param {object} filter
 * @returns {Promise<number>}
 */
async function deleteForModel(model, filter) {
    const result = await model.deleteMany(filter);
    return result.deletedCount ?? 0;
}

/**
 * Purge all remaining user data from every collection.
 * The Seller document(s) must already be deleted before calling this.
 * @param {string} userId - MongoDB user ObjectId (string or ObjectId)
 * @param {{ includeBillingHistory?: boolean }} [options] - also purge Subscription
 *        and PaymentLogs. Set by the admin's manual delete, which removes the whole
 *        account; the six-month cleanup leaves billing history in place.
 * @returns {Promise<{ success: boolean, deletedByCollection: object, totalDeleted: number, errors: string[] }>}
 */
async function purgeAllUserData(userId, options = {}) {
    const { includeBillingHistory = false } = options;
    const userObjectId = mongoose.Types.ObjectId.isValid(userId) ? new mongoose.Types.ObjectId(userId) : userId;
    const userIdStr = userObjectId.toString();
    const deletedByCollection = {};
    const errors = [];

    const runOne = async (list, filter) => {
        for (const { model, key } of list) {
            const name = model.collection?.collectionName ?? model.modelName ?? 'unknown';
            try {
                const count = await deleteForModel(model, filter);
                if (count > 0) deletedByCollection[name] = count;
                await new Promise((r) => setTimeout(r, DELAY_BETWEEN_COLLECTIONS_MS));
            } catch (err) {
                logger.error(`[fullUserDataPurge] Error purging ${name} for user ${userIdStr}:`, err);
                errors.push(`${name}: ${err.message}`);
            }
        }
    };

    // Large-export files (GridFS) are found by owner, not by a collection filter.
    try {
        const removed = await exportStore.deleteFilesForUser(userIdStr);
        if (removed > 0) deletedByCollection['exports.files'] = removed;
    } catch (err) {
        logger.error(`[fullUserDataPurge] Error purging export files for user ${userIdStr}:`, err);
        errors.push(`exports.files: ${err.message}`);
    }

    await runOne(collectionsWithUser, { User: userObjectId });
    await runOne(collectionsWithUserId, { userId: userObjectId });
    await runOne(collectionsWithUserIdString, { userId: userIdStr });
    await runOne(collectionsWithReceiverId, { receiverId: userObjectId });
    await runOne(collectionsWithUserid, { userid: userObjectId });
    if (includeBillingHistory) {
        await runOne(billingHistoryCollections, { userId: userObjectId });
    }

    const totalDeleted = Object.values(deletedByCollection).reduce((s, n) => s + n, 0);
    logger.info(`[fullUserDataPurge] Purged user ${userIdStr}: total docs ${totalDeleted}, collections: ${Object.keys(deletedByCollection).length}`, {
        userId: userIdStr,
        deletedByCollection,
        includeBillingHistory,
        errors: errors.length,
    });

    return {
        success: errors.length === 0,
        deletedByCollection,
        totalDeleted,
        errors: errors.length ? errors : undefined,
    };
}

module.exports = {
    purgeAllUserData,
};
