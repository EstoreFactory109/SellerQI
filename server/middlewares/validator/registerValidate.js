const { body, validationResult } = require("express-validator");
const { isPlaceholderPhone, SIGNUP_MESSAGES } = require('../../Services/User/signupErrors.js');

const validateSignup = [
    body("firstname")
        .trim()
        .notEmpty().withMessage("First name is required")
        // Letters in any language, with spaces, apostrophes and hyphens (O'Brien, Anne-Marie, José).
        .matches(/^\p{L}[\p{L}\p{M}' -]*$/u).withMessage("First name must contain only letters")
        .isLength({ min: 2, max: 50 }).withMessage("First name must be between 2 to 50 characters"),
        
    body("lastname")
        .trim()
        .notEmpty().withMessage("Last name is required")
        // Letters in any language, with spaces, apostrophes and hyphens (O'Brien, Anne-Marie, José).
        .matches(/^\p{L}[\p{L}\p{M}' -]*$/u).withMessage("Last name must contain only letters")
        .isLength({ min: 2, max: 50 }).withMessage("Last name must be between 2 to 50 characters"),
        
    body("phone")
        .trim()
        .notEmpty().withMessage("Phone number is required")
        .custom((value) => {
            // Strip spaces, dashes, and parentheses, but keep a leading "+" (country code)
            const cleaned = value.replace(/[\s\-\(\)]/g, '');
            const digitsOnly = cleaned.replace(/^\+/, '');
            if (!/^\d+$/.test(digitsOnly)) {
                throw new Error('Phone number must contain only numbers');
            }
            // The admin registration email and country stats rely on it.
            if (!cleaned.startsWith('+')) {
                throw new Error('Country code is required');
            }
            // 7 digits minimum in all (country code + number: small territories such as Tonga have 5-digit numbers), 15 max (E.164)
            if (digitsOnly.length < 7 || digitsOnly.length > 15) {
                throw new Error('Phone number must be between 7 and 15 digits');
            }
            // 0000000000 and the like: the first account to use one keeps it, so every later sign-up would be refused.
            if (isPlaceholderPhone(digitsOnly)) {
                throw new Error(SIGNUP_MESSAGES.notRealPhone);
            }
            return true;
        })
        .customSanitizer((value) => {
            // Store the full number (country code included, if provided) instead of truncating
            // to the last 10 digits - needed to know which country a user is actually in.
            return value.replace(/[\s\-\(\)]/g, '');
        }),
        
    body("whatsapp")
        .optional() // WhatsApp is optional - controller uses phone as whatsapp if not provided
        .trim()
        .isNumeric().withMessage("WhatsApp number must contain only numbers")
        .isLength({ min: 10, max: 10 }).withMessage("WhatsApp number must be exactly 10 digits"),
        
    body("email")
        .trim()
        .notEmpty().withMessage("Email is required")
        .isEmail().withMessage("Invalid email format")
        .normalizeEmail({ gmail_remove_dots: false, gmail_remove_subaddress: false, outlookdotcom_remove_subaddress: false, yahoo_remove_subaddress: false, icloud_remove_subaddress: false }),
        
    body("password")
        .trim()
        .notEmpty().withMessage("Password is required")
        .isLength({ min: 8 }).withMessage("Password must be at least 8 characters long")
        .custom((v) => Buffer.byteLength(v, 'utf8') <= 72).withMessage("Password must be at most 72 characters long")
        .matches(/[A-Z]/).withMessage("Password must contain at least one uppercase letter")
        .matches(/[a-z]/).withMessage("Password must contain at least one lowercase letter")
        .matches(/[0-9]/).withMessage("Password must contain at least one number")
        .matches(/[!@#$%^&*(),.?":{}|<>]/).withMessage("Password must contain at least one special character"),
        
    body("allTermsAndConditionsAgreed")
        .customSanitizer((v) => v === true || v === 'true')
        .custom((v) => v === true).withMessage("You must agree to the Terms of Use and Privacy Policy"),

    (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }
        next();
    }
];

module.exports = validateSignup;
