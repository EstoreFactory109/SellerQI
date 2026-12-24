const { body, validationResult } = require("express-validator");
const { isPlaceholderPhone, SIGNUP_MESSAGES } = require('../../Services/User/signupErrors.js');

/**
 * Validate agency client registration
 * Similar to regular registration but for agency clients
 */
const validateAgencyClientRegistration = [
    body("firstname")
        .trim()
        .notEmpty().withMessage("First name is required")
        .isAlpha().withMessage("First name must contain only letters")
        .isLength({ min: 2, max: 50 }).withMessage("First name must be between 2 to 50 characters"),
        
    body("lastname")
        .trim()
        .notEmpty().withMessage("Last name is required")
        .isAlpha().withMessage("Last name must contain only letters")
        .isLength({ min: 2, max: 50 }).withMessage("Last name must be between 2 to 50 characters"),
        
    body("phone")
        .trim()
        .notEmpty().withMessage("Phone number is required")
        .custom((value) => {
            // Same rules as registerValidate.js - keep the leading "+" so the
            // client's country code survives instead of being trimmed away.
            const cleaned = value.replace(/[\s\-\(\)]/g, '');
            const digitsOnly = cleaned.replace(/^\+/, '');
            if (!/^\d+$/.test(digitsOnly)) {
                throw new Error('Phone number must contain only numbers');
            }
            if (digitsOnly.length < 10 || digitsOnly.length > 15) {
                throw new Error('Phone number must be between 10 and 15 digits');
            }
            // 0000000000 and the like: the first account to use one keeps it, so every later sign-up would be refused.
            if (isPlaceholderPhone(digitsOnly)) {
                throw new Error(SIGNUP_MESSAGES.notRealPhone);
            }
            return true;
        })
        .customSanitizer((value) => value.replace(/[\s\-\(\)]/g, '')),
        
    body("email")
        .trim()
        .notEmpty().withMessage("Email is required")
        .isEmail().withMessage("Invalid email format")
        .normalizeEmail({ gmail_remove_dots: false, gmail_remove_subaddress: false, outlookdotcom_remove_subaddress: false, yahoo_remove_subaddress: false, icloud_remove_subaddress: false }),
        
    // Password is no longer required for agency clients - they cannot login directly
    // They are accessed only through their agency owner's "Login as client" feature

    body("allTermsAndConditionsAgreed")
        .optional()
        .isBoolean().withMessage("Terms agreement must be a boolean")
        .custom((value) => {
            if (value !== undefined && value !== true) {
                throw new Error('You must agree to the Terms of Use and Privacy Policy');
            }
            return true;
        }),
        
    (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ 
                statusCode: 400,
                message: "Validation failed",
                errors: errors.array() 
            });
        }
        next();
    }
];

module.exports = {
    validateAgencyClientRegistration
};
