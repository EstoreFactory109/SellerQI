/**
 * Every reader takes only the newest shipments document, so each fetch must save the whole
 * 30-day window. It used to save only the shipments missing from the previous document, and the
 * list alternated between two halves of the account (5 shipments one day, the other 31 the next).
 */
jest.mock('axios', () => ({ get: jest.fn() }));
jest.mock('aws4', () => ({ sign: jest.fn() }));
jest.mock('../../../models/inventory/ShipmentModel.js', () => ({ findOne: jest.fn(), create: jest.fn() }));

const axios = require('axios');
const ShipmentModel = require('../../../models/inventory/ShipmentModel.js');
const getshipment = require('../../../Services/Sp_API/shipment.js');

const creds = { marketplaceId: 'ATVPDKIKX0DER', AccessToken: 't', AccessKey: 'k', SecretKey: 's', SessionToken: 'x' };
const items = (shipped, received) => ({ data: { payload: { ItemData: [{ SellerSKU: 'S', FulfillmentNetworkSKU: 'F', QuantityShipped: shipped, QuantityReceived: received }] } } });

beforeEach(() => {
    jest.clearAllMocks();
    axios.get.mockImplementation(async (url) => {
        if (url.includes('/items')) return items(10, url.includes('FBA2') ? 7 : 10);
        return { data: { payload: { ShipmentData: [
            { ShipmentId: 'FBA1', ShipmentName: 'FBA (10/15/2026 18:42)-A' },
            { ShipmentId: 'FBA2', ShipmentName: 'FBA (10/16/2026 18:42)-B' },
        ] } } };
    });
    ShipmentModel.create.mockImplementation(async (doc) => doc);
});

test('saves every shipment of the window even when the previous document already had them', async () => {
    ShipmentModel.findOne.mockReturnValue({ sort: async () => ({ shipmentData: [{ shipmentId: 'FBA1' }, { shipmentId: 'FBA2' }] }) });

    const saved = await getshipment(creds, 'u1', 'sellingpartnerapi-na.amazon.com', 'US', 'NA');

    expect(ShipmentModel.create).toHaveBeenCalledTimes(1);
    expect(saved.shipmentData.map((s) => s.shipmentId)).toEqual(['FBA1', 'FBA2']);
    expect(saved.shipmentData[1].itemDetails[0]).toEqual(expect.objectContaining({ QuantityShipped: 10, QuantityReceived: 7 }));
});
