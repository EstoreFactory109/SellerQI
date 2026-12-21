/**
 * The all-sellers weekly email: sent on Tuesday, with the seller's real numbers.
 */
jest.mock('../../../Services/main/Analyse.js', () => ({ AnalyseService: { Analyse: jest.fn() } }));
jest.mock('../../../Services/Calculations/DashboardCalculation.js', () => ({ analyseData: jest.fn() }));
jest.mock('../../../Services/Email/SendWeeklyEmail.js', () => ({ sendWeeklyEmailToUser: jest.fn() }));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ find: jest.fn() }));
jest.mock('../../../config/dbConn.js', () => jest.fn(async () => {}));
jest.mock('../../../utils/Logger.js', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { AnalyseService } = require('../../../Services/main/Analyse.js');
const { analyseData } = require('../../../Services/Calculations/DashboardCalculation.js');
const { sendWeeklyEmailToUser } = require('../../../Services/Email/SendWeeklyEmail.js');
const { getAnalysisData } = require('../../../Services/BackgroundJobs/sendEmailWeekly.js');

const seller = {
    User: { _id: 'u1', firstName: 'Ann', email: 'ann@example.com' },
    brand: 'Brand',
    sellerAccount: [{ country: 'US', region: 'NA', spiRefreshToken: 't' }],
};

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    AnalyseService.Analyse.mockResolvedValue({ status: 200, AccountData: { getAccountHealthPercentge: { Percentage: 80 } } });
    analyseData.mockResolvedValue({
        dashboardData: {
            Country: 'US',
            TotalRankingerrors: 1,
            totalErrorInConversion: 2,
            ActiveProducts: ['A1', 'A2', 'A3'],
        },
    });
    sendWeeklyEmailToUser.mockResolvedValue('msg-1');
});

test('sends the seller\'s real active product count, not a fixed number', async () => {
    await getAnalysisData(seller);

    const args = sendWeeklyEmailToUser.mock.calls[0];
    expect(args[12]).toBe('3');            // was the literal "59" for every seller
    expect(args[11]).toBe(3);              // total issues: 1 ranking + 2 conversion
});

test('returns the dashboard data after sending instead of throwing', async () => {
    // It used to read an undefined variable here, which threw after every send.
    const result = await getAnalysisData(seller);
    expect(result).toMatchObject({ Country: 'US' });
});

test('the job defaults to Tuesday 09:00, the weekly report day', () => {
    // Read from source: requiring JobScheduler pulls in the whole sync pipeline.
    const source = require('fs').readFileSync(require.resolve('../../../Services/BackgroundJobs/JobScheduler.js'), 'utf8');
    expect(source).toMatch(/const WEEKLY_EMAIL_CRON_DEFAULT = '0 9 \* \* 2';/);
    expect(source).toMatch(/process\.env\.WEEKLY_EMAIL_CRON \|\| WEEKLY_EMAIL_CRON_DEFAULT/);
    expect(source).not.toMatch(/'0 9 \* \* 6'/);
});

test('no weekly email for a person who gets no SellerQI emails', async () => {
    sendWeeklyEmailToUser.mockClear();
    expect(await getAnalysisData({ ...seller, User: { ...seller.User, noSellerQiEmails: true } })).toBeNull();
    expect(sendWeeklyEmailToUser).not.toHaveBeenCalled();
});
