const asyncHandler = require('../../utils/AsyncHandler.js');
const { ApiError } = require('../../utils/ApiError.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const { verifyAccessToken } = require('../../utils/Tokens.js');
const logger = require('../../utils/Logger.js');
const UserModel = require('../../models/user-auth/userModel.js');

const superAdminAuth = asyncHandler(async (req, res, next) => {
    const superAdminToken = req.cookies.SuperAdminToken;
    
    if(!superAdminToken){
        logger.error(new ApiError(401, "SuperAdmin token required"));
        return res.status(401).json(new ApiResponse(401, "", "SuperAdmin token required"));
    }

    const decoded = await verifyAccessToken(superAdminToken);
    if(!decoded || !decoded.isvalid){
        logger.error(new ApiError(401, "Invalid superAdmin token"));
        return res.status(401).json(new ApiResponse(401, "", "Invalid superAdmin token"));
    }
    
    // The token is an ordinary access token, the same kind as IBEXAccessToken: a seller could put theirs in this cookie.
    // Only a super admin's token counts.
    const admin = await UserModel.findById(decoded.tokenData).select('accessType').lean();
    if (!admin || admin.accessType !== 'superAdmin') {
        logger.warn(`SuperAdmin token presented for a non-admin account ${decoded.tokenData}`);
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    req.SuperAdminId = decoded.tokenData;
    next();
});

module.exports = superAdminAuth; 