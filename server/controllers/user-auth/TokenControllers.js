const User = require('../../models/user-auth/userModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js')
const { ApiError } = require('../../utils/ApiError');
const { ApiResponse } = require('../../utils/ApiResponse');
const asyncHandler = require('../../utils/AsyncHandler');
const { createLocationToken } = require('../../utils/Tokens.js');
const logger = require('../../utils/Logger.js');
const { UserSchedulingService } = require('../../Services/BackgroundJobs/UserSchedulingService.js');
const { v4: uuidv4 } = require('uuid');
const { getHttpCookieOptions } = require('../../utils/cookieConfig.js');
const {
    clearAdsRefreshTokenForAccount,
    clearAllRefreshTokensForAccount
} = require('../../Services/User/sellerTokenServices.js');

const SaveAllDetails = asyncHandler(async (req, res) => {
    const { region, country } = req.body;
    const userId = req.userId;
    
    if (!country || !region) {
        return res.status(400).json(new ApiResponse(400, "", "Credentials are missing"));
    }
    
    const getUser = await User.findById(userId);
    if (!getUser) {
        return res.status(404).json(new ApiResponse(404, "", "User not found"));
    }

    console.log(`SaveAllDetails: region=${region}, country=${country}, userId=${userId}`);
    
    // Check if SellerCentral already exists for this user
    let sellerCentralDoc = await Seller.findOne({ User: userId }).sort({ createdAt: -1 });
    
    if (!sellerCentralDoc) {
        // Create new SellerCentral if it doesn't exist
        console.log('SaveAllDetails: No existing SellerCentral found, creating new one');
        const sellerAccount = [{
            selling_partner_id: uuidv4(),
            country: country,
            region: region,
        }];
        
        sellerCentralDoc = await Seller.create({ 
            User: userId,
            selling_partner_id: uuidv4(), 
            sellerAccount: sellerAccount 
        });
        
        if (!sellerCentralDoc) {
            logger.error(new ApiError(500, "Error in creating sellercentral"));
            return res.status(500).json(new ApiResponse(500, "", "Error in creating sellercentral"));
        }
        
        getUser.sellerCentral = sellerCentralDoc._id;
        await getUser.save();
        console.log('SaveAllDetails: Created new SellerCentral:', sellerCentralDoc._id);
    } else {
        // SellerCentral exists - check if sellerAccount with same country/region exists
        const existingAccount = sellerCentralDoc.sellerAccount.find(
            acc => acc.country === country && acc.region === region
        );
        
        if (!existingAccount) {
            // Check if any existing account has SP-API token
            const hasSpApiToken = sellerCentralDoc.sellerAccount.some(
                acc => acc.spiRefreshToken && acc.spiRefreshToken.trim() !== ''
            );
            
            if (hasSpApiToken) {
                // At least one account has SP-API token - add new account to the array
                console.log(`SaveAllDetails: Existing accounts have SP-API token, adding new sellerAccount for ${country}/${region}`);
                sellerCentralDoc.sellerAccount.push({
                    selling_partner_id: uuidv4(),
                    country: country,
                    region: region,
                });
            } else {
                // No account has SP-API token - replace the existing accounts
                console.log(`SaveAllDetails: No SP-API token found in existing accounts, replacing with new account for ${country}/${region}`);
                sellerCentralDoc.sellerAccount = [{
                    selling_partner_id: uuidv4(),
                    country: country,
                    region: region,
                }];
            }
            await sellerCentralDoc.save();
        } else {
            // Account already exists for this country/region - use existing
            console.log(`SaveAllDetails: Seller account for ${country}/${region} already exists, using existing account`);
        }
        
        // Ensure user has reference to sellerCentral (in case it was missing)
        if (!getUser.sellerCentral || getUser.sellerCentral.toString() !== sellerCentralDoc._id.toString()) {
            getUser.sellerCentral = sellerCentralDoc._id;
            await getUser.save();
        }
    }

    // Update user's seller accounts in scheduling system
    try {
        await UserSchedulingService.updateUserSellerAccounts(userId);
        logger.info(`Updated seller accounts in scheduling system for user ${userId}`);
    } catch (error) {
        logger.error(`Failed to update scheduling for user ${userId}:`, error);
        // Don't fail the process if scheduling update fails
    }

    const locationToken = await createLocationToken(country, region);
    if (!locationToken) {
        logger.error(new ApiError(500, "Error in creating location token"));
        return res.status(500).json(new ApiError(500, "Error in creating location token"));
    }

    return res.status(201)
        .cookie("IBEXLocationToken", locationToken, getHttpCookieOptions())
        .json(new ApiResponse(201, "", "All the seller central information has been stored successfully"));
})


const saveDetailsOfOtherAccounts = asyncHandler(async (req, res) => {
    const { region, country } = req.body;
    const userId = req.userId;
    if (!country || !region) {
        return res.status(400).json(new ApiResponse(400, "", "Credentials are missing"));
    }
    const sellerCentral = await Seller.findOne({ User: userId });
    if (!sellerCentral) {
        const createSellerCentral = await Seller.create({ User: userId, selling_partner_id: uuidv4(), sellerAccount: { country: country, region: region } });
        if (!createSellerCentral) {
            logger.error(new ApiError(500, "Error in creating sellercentral"));
            return res.status(500).json(new ApiResponse(500, "", "Error in creating sellercentral"));
        }
        const locationToken = await createLocationToken(country, region);
        if (!locationToken) {
            logger.error(new ApiError(500, "Error in creating location token"));
            return res.status(500).json(new ApiError(500, "Error in creating location token"));
        }
        return res.status(201)
            .cookie("IBEXLocationToken", locationToken, getHttpCookieOptions())
            .json(new ApiResponse(201, "", "New account added successfully"));
    }
    
    // Check if sellerAccount with same country/region already exists
    const existingAccount = sellerCentral.sellerAccount.find(
        acc => acc.country === country && acc.region === region
    );
    
    if (!existingAccount) {
        // Check if any existing account has SP-API token
        const hasSpApiToken = sellerCentral.sellerAccount.some(
            acc => acc.spiRefreshToken && acc.spiRefreshToken.trim() !== ''
        );
        
        if (hasSpApiToken) {
            // At least one account has SP-API token - add new account to the array
            console.log(`saveDetailsOfOtherAccounts: Existing accounts have SP-API token, adding new sellerAccount for ${country}/${region}`);
            sellerCentral.sellerAccount.push({ country: country, region: region });
        } else {
            // No account has SP-API token - replace the existing accounts
            console.log(`saveDetailsOfOtherAccounts: No SP-API token found in existing accounts, replacing with new account for ${country}/${region}`);
            sellerCentral.sellerAccount = [{ country: country, region: region }];
        }
        await sellerCentral.save();
    } else {
        console.log(`saveDetailsOfOtherAccounts: Seller account for ${country}/${region} already exists, using existing`);
    }

    // Update user's seller accounts in scheduling system
    try {
        await UserSchedulingService.updateUserSellerAccounts(userId);
        logger.info(`Updated seller accounts in scheduling system for user ${userId}`);
    } catch (error) {
        logger.error(`Failed to update scheduling for user ${userId}:`, error);
        // Don't fail the process if scheduling update fails
    }

    const locationToken = await createLocationToken(country, region);
    if (!locationToken) {
        logger.error(new ApiError(500, "Error in creating location token"));
        return res.status(500).json(new ApiError(500, "Error in creating location token"));
    }
    return res.status(201)
        .cookie("IBEXLocationToken", locationToken, getHttpCookieOptions())
        .json(new ApiResponse(201, "", "New account added successfully"));
})

const addNewSellerCentralAccount = asyncHandler(async (req, res) => {
    const region = req.region;
    const country = req.country;
    const userId = req.userId;
    if (!country || !region) {
        return res.status(400).json(new ApiResponse(400, "", "Credentials are missing"));
    }
    const sellerCentral = await Seller.findOne({ User: userId });
    if (!sellerCentral) {
        return res.status(404).json(new ApiResponse(404, "", "Seller central not found"));
    }
    
    // Check if sellerAccount with same country/region already exists
    const existingAccount = sellerCentral.sellerAccount.find(
        acc => acc.country === country && acc.region === region
    );
    
    if (!existingAccount) {
        // Check if any existing account has SP-API token
        const hasSpApiToken = sellerCentral.sellerAccount.some(
            acc => acc.spiRefreshToken && acc.spiRefreshToken.trim() !== ''
        );
        
        if (hasSpApiToken) {
            // At least one account has SP-API token - add new account to the array
            console.log(`addNewSellerCentralAccount: Existing accounts have SP-API token, adding new sellerAccount for ${country}/${region}`);
            sellerCentral.sellerAccount.push({ region: region, country: country });
        } else {
            // No account has SP-API token - replace the existing accounts
            console.log(`addNewSellerCentralAccount: No SP-API token found in existing accounts, replacing with new account for ${country}/${region}`);
            sellerCentral.sellerAccount = [{ region: region, country: country }];
        }
        await sellerCentral.save();
    } else {
        console.log(`addNewSellerCentralAccount: Seller account for ${country}/${region} already exists, using existing`);
    }

    // Update user's seller accounts in scheduling system
    try {
        await UserSchedulingService.updateUserSellerAccounts(userId);
        logger.info(`Updated seller accounts in scheduling system for user ${userId}`);
    } catch (error) {
        logger.error(`Failed to update scheduling for user ${userId}:`, error);
        // Don't fail the process if scheduling update fails
    }

    const locationToken = await createLocationToken(country, region);
    if (!locationToken) {
        logger.error(new ApiError(500, "Error in creating location token"));
        return res.status(500).json(new ApiError(500, "Error in creating location token"));
    }
    return res.status(201)
        .cookie("IBEXLocationToken", locationToken, getHttpCookieOptions())
        .json(new ApiResponse(201, "", "New account added successfully"));
})


// Seller Central and Ads approvals are saved by the backend's /auth/callback (AmazonConnectController.js).

// Delete only Amazon Ads refresh token for the current location
const deleteAmazonAdsRefreshToken = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const country = req.country;
    const region = req.region;

    const result = await clearAdsRefreshTokenForAccount(userId, country, region);

    if (!result.success) {
        const error = result.error || new ApiError(500, 'Failed to clear ads refresh token');
        const statusCode = error.statusCode || 500;
        logger.error(error);
        return res.status(statusCode).json(new ApiResponse(statusCode, '', error.message || 'Failed to clear ads refresh token'));
    }

    return res
        .status(200)
        .json(new ApiResponse(200, result.data, 'Amazon Ads refresh token removed successfully'));
});

// Delete both SP-API and Amazon Ads refresh tokens for the current location
const deleteAllSellerRefreshTokens = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const country = req.country;
    const region = req.region;

    const result = await clearAllRefreshTokensForAccount(userId, country, region);

    if (!result.success) {
        const error = result.error || new ApiError(500, 'Failed to clear seller refresh tokens');
        const statusCode = error.statusCode || 500;
        logger.error(error);
        return res.status(statusCode).json(new ApiResponse(statusCode, '', error.message || 'Failed to clear seller refresh tokens'));
    }

    return res
        .status(200)
        .json(new ApiResponse(200, result.data, 'SP-API and Ads refresh tokens removed successfully'));
});


module.exports = {
    SaveAllDetails,
    addNewSellerCentralAccount,
    saveDetailsOfOtherAccounts,
    deleteAmazonAdsRefreshToken,
    deleteAllSellerRefreshTokens
}