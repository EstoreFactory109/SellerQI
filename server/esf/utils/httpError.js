class HttpError extends Error {
    constructor(statusCode, message, code) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}
const isHttpError = (error) => error instanceof HttpError;

module.exports = { HttpError, isHttpError };
