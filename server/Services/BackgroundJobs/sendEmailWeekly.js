const { AnalyseService } = require('../main/Analyse.js');
const logger = require('../../utils/Logger.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const { sendWeeklyEmailToUser } = require('../Email/SendWeeklyEmail.js');
const { normalizeAsin } = require('../../shared/productCounts.js');
const dbConnect = require('../../config/dbConn.js');
const { analyseData } = require('../Calculations/DashboardCalculation.js');


const analyzeUserData = async (userId, country, region) => {
    try {
        logger.info(`Starting analysis for user: ${userId}, country: ${country}, region: ${region}`);
        
        // Validate required parameters
        if (!userId) {
            logger.error('User ID is missing for analysis');
            return {
                status: 400,
                message: 'User ID is missing'
            };
        }
        
        if (!country || !region) {
            logger.error('Country or region is missing for analysis');
            return {
                status: 400,
                message: 'Country or region is missing'
            };
        }
        
        // Call the Analyse function from AnalyseService
        const analysisResult = await AnalyseService.Analyse(userId, country, region);
        
        if (analysisResult.status === 200) {
            logger.info(`Analysis completed successfully for user: ${userId}`);
            return {
                status: 200,
                ...analysisResult.message
            };
        } else {
            logger.error(`Analysis failed for user: ${userId}, status: ${analysisResult.status}, message: ${analysisResult.message}`);
            return analysisResult;
        }
        
    } catch (error) {
        logger.error(`Error in analyzeUserData for user ${userId}:`, error);
        return {
            status: 500,
            message: `Internal server error: ${error.message}`
        };
    }
};

const sendMail = async()=>{
    try {
        // Local calculation service is now used - no external API needed
        await dbConnect();
        const getSellers = await Seller.find({}).populate('User','firstName email noSellerQiEmails');
     //   const getSellers = await Seller.find({User:"689b9d9cfc29576b59e7f46c"}).populate('User','firstName email');

        if(!getSellers || getSellers.length === 0){
            logger.error('No users found');
            return;
        }

        // Divide sellers into 3 batches
        const totalSellers = getSellers.length;
        const batchSize = Math.ceil(totalSellers / 3);
        
        const batch1 = getSellers.slice(0, batchSize);
        const batch2 = getSellers.slice(batchSize, batchSize * 2);
        const batch3 = getSellers.slice(batchSize * 2);
        
        logger.info(`Divided ${totalSellers} sellers into 3 batches: Batch1(${batch1.length}), Batch2(${batch2.length}), Batch3(${batch3.length})`);
        
        // Process all batches in parallel
        const processBatch = async (batch, batchNumber) => {
            logger.info(`Starting parallel processing for batch ${batchNumber} with ${batch.length} sellers`);
            
            // Process all sellers in this batch in parallel
            const promises = batch.map(async (seller) => {
                try {
                    // Process each seller (replace with your actual logic)
                    const result = await getAnalysisData(seller);
                    logger.info(`Processed seller: ${seller.User?.firstName} (${seller.User?.email}) in batch ${batchNumber}`);
                    return result;
                } catch (error) {
                    logger.error(`Error processing seller ${seller.User?.email} in batch ${batchNumber}:`, error);
                    return null;
                }
            });
            
            return Promise.all(promises);
        };
        
        // Process all 3 batches in parallel
        const [batch1Results, batch2Results, batch3Results] = await Promise.all([
            processBatch(batch1, 1),
            processBatch(batch2, 2),
            processBatch(batch3, 3)
        ]);
        
        logger.info(`All batches processed. Batch1: ${batch1Results.length} results, Batch2: ${batch2Results.length} results, Batch3: ${batch3Results.length} results`);

       
        
    } catch (error) {
        logger.error('Error in sendMail:', error);
    }
}

const getAnalysisData = async(seller)=>{
    try{
        
        if (!seller.User || !seller.User._id || !seller.User.firstName || !seller.User.email) {
            logger.error('Invalid seller data - missing required user information');
            return null;
        }
        
        if (seller.User.noSellerQiEmails === true) return null;

        const userId = seller.User._id;
        const firstName = seller.User.firstName;
        const Email = seller.User.email;
        const brandName = seller.brand || '';
        
        if (!seller.sellerAccount || !Array.isArray(seller.sellerAccount) || seller.sellerAccount.length === 0) {
            logger.error('No seller accounts found for seller:', seller.User.email);
            return null;
        }
        
        for (const element of seller.sellerAccount) {
            
            if(!element.spiRefreshToken && !element.adsRefreshToken){
                logger.error('No refresh token found for seller: ',seller.User.email);
                continue;
            }

            

            const analyseResult = await analyzeUserData(userId,element.country,element.region);
            console.log("analyseResult: ",analyseResult);
            
            if(!analyseResult || analyseResult.status !== 200){
                logger.error(`Analysis failed for user ${userId}:`, analyseResult?.message || 'Unknown error');
                continue;
            }
            
            const healthScore = analyseResult.AccountData?.getAccountHealthPercentge?.Percentage || 0;

            let calculatedData;
            try {
                // Use local calculation service instead of external API
                calculatedData = await analyseData(analyseResult, userId);
                
                if(!calculatedData || !calculatedData.dashboardData){
                    logger.error(`Invalid calculation data response for user ${userId}`);
                    continue;
                }
            } catch (error) {
                logger.error(`Failed to get calculation data for user ${userId}:`, error.message);
                continue;
            }

            console.log("calculatedData: ", calculatedData.dashboardData.TotalRankingerrors);
            
            const dashboardData = calculatedData.dashboardData;
            const rankingErrors = dashboardData.TotalRankingerrors || 0;
            const conversionErrors = dashboardData.totalErrorInConversion || 0;
            const accountErrors = dashboardData.totalErrorInAccount || 0;
            const profitabilityErrors = dashboardData.totalProfitabilityErrors || 0;
            const sponsoredAdsErrors = dashboardData.totalSponsoredAdsErrors || 0;
            const inventoryErrors = dashboardData.totalInventoryErrors || 0;
            const marketPlace = dashboardData.Country || '';
            const totalIssues = rankingErrors + conversionErrors + accountErrors + profitabilityErrors + sponsoredAdsErrors + inventoryErrors;
            // The seller's real count of active listings — the same list the dashboard
            // works from. This used to be the literal "59" for every seller.
            // Active PRODUCTS = distinct ASINs (ActiveProducts holds one entry per active listing)
            const totalActiveProducts = Array.isArray(dashboardData.ActiveProducts)
                ? new Set(dashboardData.ActiveProducts.map(a => normalizeAsin(typeof a === 'string' ? a : a && a.asin)).filter(Boolean)).size
                : 0;
            const sendEmailResult = await sendWeeklyEmailToUser(firstName,Email,marketPlace,brandName,healthScore,rankingErrors,conversionErrors,accountErrors,profitabilityErrors,sponsoredAdsErrors,inventoryErrors,totalIssues,String(totalActiveProducts));
            console.log("sendEmail in getAnalysisData: ",sendEmailResult);
            if(!sendEmailResult){
                logger.error(`Failed to send email to ${Email}`);
                continue;
            } else {
                logger.info(`Email sent successfully to ${Email} with messageId: ${sendEmailResult}`);
            }
            return dashboardData;
        }
    }catch(error){
        logger.error('Error in getAnalysisData:', error);
        return null;
    }
}

module.exports = {
    analyzeUserData,
    getAnalysisData,
    sendMail
};
