// /app/billing answers in SellerQI's ApiResponse shape; a refusal carries its code for the page, and an
// unexpected error never leaks its message.
const mockService = { subscribe: jest.fn(), cardStatus: jest.fn() };
jest.mock('../../../Services/Billing/index.js', () => ({ bidbisonBilling: () => mockService }));
jest.mock('../../../Services/Billing/BillingOverview.js', () => ({ overview: jest.fn() }));

const { ApiError } = require('../../../utils/ApiError.js');
const controller = require('../../../controllers/billing/BillingController.js');

const call = (handler, req) => new Promise((resolve) => {
    const res = { headersSent: false };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; resolve(res); return res; };
    handler({ userId: 'u1', body: {}, query: {}, params: {}, ...req }, res, (error) => resolve({ error }));
});

describe('BillingController', () => {
    it('answers 200 with the data', async () => {
        mockService.cardStatus.mockResolvedValue({ enabled: true, card: null });
        const res = await call(controller.getPaymentMethod);
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ statusCode: 200, data: { enabled: true, card: null } });
    });

    it('a refusal keeps its status, message and code', async () => {
        mockService.subscribe.mockRejectedValue(Object.assign(new ApiError(400, 'Save a card before choosing a plan.'), { code: 'PAYMENT_METHOD_REQUIRED' }));
        const res = await call(controller.bidbisonSubscribe, { body: { plan: 'starter' } });
        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ data: { code: 'PAYMENT_METHOD_REQUIRED' }, message: 'Save a card before choosing a plan.' });
        expect(mockService.subscribe).toHaveBeenCalledWith('u1', { plan: 'starter' });
    });

    it('an unexpected error is a plain 500, without its details', async () => {
        mockService.subscribe.mockRejectedValue(new Error('Stripe key sk_live_secret is invalid'));
        const res = await call(controller.bidbisonSubscribe);
        expect(res.statusCode).toBe(500);
        expect(res.body.message).toBe('Could not start your plan. Please try again.');
        expect(JSON.stringify(res.body)).not.toContain('sk_live');
    });
});
