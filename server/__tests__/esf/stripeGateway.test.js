require('./setup.js');
const assert = require('assert/strict');
const Stripe = require('stripe-esf');
const { StripeSdkGateway } = require('../../esf/billing/stripeGateway.js');
const SECRET = 'whsec_test_secret_value_1234567890';
const gateway = new StripeSdkGateway('sk_test_dummy', SECRET);
const stripe = new Stripe('sk_test_dummy');
const signed = (payload, secret = SECRET) => {
    const body = JSON.stringify(payload);
    return { body: Buffer.from(body), header: stripe.webhooks.generateTestHeaderString({ payload: body, secret }) };
};
describe('Stripe webhook signature (real Stripe verification)', () => {
    it('accepts a correctly signed event and reduces it to what the billing code needs', () => {
        const { body, header } = signed({ id: 'evt_1', type: 'customer.subscription.updated', data: { object: { id: 'sub_9', customer: 'cus_9' } } });
        const info = gateway.verifyWebhook(body, header);
        assert.equal(info.id, 'evt_1');
        assert.equal(info.subscriptionId, 'sub_9');
        assert.equal(info.customerId, 'cus_9');
    });
    it('reads the subscription of an invoice from the newer parent.subscription_details field too', () => {
        const { body, header } = signed({ id: 'evt_2', type: 'invoice.payment_succeeded', data: { object: { id: 'in_1', customer: 'cus_9', amount_paid: 4900, amount_due: 4900, currency: 'usd', status: 'paid', created: 1780000000, parent: { subscription_details: { subscription: 'sub_new' } } } } });
        const info = gateway.verifyWebhook(body, header);
        assert.equal(info.subscriptionId, 'sub_new');
        assert.equal(info.invoice?.amountPaidCents, 4900);
        assert.equal(info.invoice?.currency, 'USD');
    });
    it('rejects a wrong secret, a tampered body and a missing header', () => {
        const wrongSecret = signed({ id: 'evt_3', type: 'x', data: { object: {} } }, 'whsec_someone_else_entirely_000000');
        assert.throws(() => gateway.verifyWebhook(wrongSecret.body, wrongSecret.header), (e) => e.statusCode === 400);
        const ok = signed({ id: 'evt_4', type: 'x', data: { object: {} } });
        assert.throws(() => gateway.verifyWebhook(Buffer.from(ok.body.toString() + ' '), ok.header), (e) => e.statusCode === 400);
        assert.throws(() => gateway.verifyWebhook(ok.body, ''), (e) => e.statusCode === 400);
    });
    it('fails closed when no webhook secret is configured', () => {
        const open = new StripeSdkGateway('sk_test_dummy', '');
        const { body, header } = signed({ id: 'evt_5', type: 'x', data: { object: {} } }, 'whsec_anything_at_all_000000000000');
        assert.throws(() => open.verifyWebhook(body, header), (e) => e.statusCode === 400);
    });
});
