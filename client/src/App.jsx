import { useEffect } from 'react';
import { Routes, Route, useLocation } from 'react-router-dom';

import Signup from './Pages/Auth/SignUp.jsx';
import Login from './Pages/Auth/Login.jsx';
import EmailVerification from './Pages/Auth/EmailVerification.jsx';
import ConnectToAmazon from './Pages/Onboarding/ConnectToAmazon.jsx';
import FetchingTokens from './Pages/Auth/FetchingTokens.jsx';
import AnalysingAccount from './Pages/Onboarding/AnalysingAccount.jsx';
import ProtectedAuthRouteWrapper from './Layout/ProtectedAuthRouteWrapper.jsx';
import LoginPageGuard, { PortalGate } from './Layout/LoginPageGuard.jsx';
import { rememberPortalPage } from './utils/portalPages.js';
import { startActivityTracking, trackPage } from './utils/activityTracker.js';
import MemberLogin from './Pages/Auth/MemberLogin.jsx';
import MemberLinkLanding from './Pages/Auth/MemberLinkLanding.jsx';
import MainLayout from './Layout/MainPagesLayout.jsx';
import DashBoard from './Pages/Dashboard/Dashboard.jsx';
import Issues from './Pages/Issues/Issues.jsx';
import AccountHistory from './Pages/Account/Account.jsx';
import Settings from './Pages/Account/Settings.jsx';
import ProductDetails from './Pages/Products/ProductDetails.jsx';
import ProductRoute from './Pages/Products/ProductRoute.jsx';
import IssuesByProduct from './Pages/Issues/IssuesByProduct.jsx';
import Error from './Pages/Error/error.jsx';
import ProtectedRouteWrapper from './Layout/ProtectedRouteWrapper.jsx';
import PackageRouteWrapper from './Layout/PackageRouteWrapper.jsx';
import { Outlet } from 'react-router-dom';
import { Navigate } from 'react-router-dom';
import ProfitibilityDashboard from './Pages/Dashboard/ProfitibilityDashboard.jsx';
import RecentOrders from './Pages/Dashboard/RecentOrders.jsx';
import FbmOrders from './Pages/Orders/FbmOrders.jsx';
import Shipments from './Pages/Inventory/Shipments.jsx';
import PPCDashboard from './Pages/Dashboard/PPCDashboard.jsx';
import KeywordAnalysisDashboard from './Pages/Dashboard/KeywordAnalysisDashboard.jsx';
import EmailVerificationForNewPassword from './Pages/Auth/EmailVerificationForNewPassword.jsx';
import ResetPassword from './Pages/Auth/ResetPassword.jsx';
import Home from './Pages/Static/Home.jsx';
import Pricing from './Pages/Static/Pricing.jsx';
import PrivacyPolicy from './Pages/Static/PrivacyPolicy.jsx';
import ContactUs from './Pages/Static/Contact.jsx';
import Terms from './Pages/Static/Terms.jsx';
import LoadingPage from './Pages/Static/LoadingPage.jsx';
import ResultsPage from './Pages/Static/ResultsPage.jsx';
import RefundPolicy from './Pages/Static/RefundPolicy.jsx';
import SubscriptionSuccess from './Pages/Payment/SubscriptionSuccess.jsx';
import FixItSuccess from './Pages/Payment/FixItSuccess.jsx';
import FixItShareAccess from './Pages/Payment/FixItShareAccess.jsx';
import AboutUs from './Pages/Static/AboutUs.jsx';
import HowItWorks from './Pages/Static/HowItWorks.jsx';
import PromotionsPage from './Pages/Marketing/PromotionsPage.jsx';
import Advertisement from './Pages/Marketing/advertisement.jsx';
import Features from './Pages/Marketing/features.jsx';
import InventoryManagement from './Pages/Marketing/inventoryManagement.jsx';
import ConnectAccounts from './Pages/Onboarding/ConnectAccounts.jsx';
import ConnectMarketplaces from './Pages/Onboarding/ConnectMarketplaces.jsx';
import AdminActivity from './Pages/Admin/AdminActivity.jsx';
import EsfActivity from './Pages/ESF/EsfActivity.jsx';
import EsfCloseMatches from './Pages/ESF/EsfCloseMatches.jsx';
import ProfileIDSelection from './Pages/Onboarding/ProfileIDSeclection.jsx';
import PaymentCancel from './Pages/Payment/PaymentCancel.jsx';
import PaymentFailed from './Pages/Payment/PaymentFailed.jsx';
import AdminLogin from './Pages/Auth/AdminLogin.jsx';
import AgencySignUp from './Pages/Agency/AgencySignUp.jsx';
import AgencyLogin from './Pages/Agency/AgencyLogin.jsx';
import ManageAgencyUsersLayout from './Layout/ManageAgencyUsersLayout.jsx';
import ManageAgencyUsers from './Pages/Agency/ManageAgencyUsers.jsx';
import AgencySettings from './Pages/Agency/AgencySettings.jsx';
import AgencyClientLayout from './Layout/AgencyClientLayout.jsx';
import AgencyClientConnectToAmazon from './Pages/Agency/Client/AgencyClientConnectToAmazon.jsx';
import AgencyClientConnectAccounts from './Pages/Agency/Client/AgencyClientConnectAccounts.jsx';
import AgencyClientProfileSelection from './Pages/Agency/Client/AgencyClientProfileSelection.jsx';
import AgencyAnalysingAccount from './Pages/Agency/Client/AgencyAnalysingAccount.jsx';
import ManageAccountsLayout from './Layout/ManageAccountsLayout.jsx';
import ManageAccounts from './Pages/Account/ManageAccounts.jsx';
import EsfLayout from './Layout/EsfLayout.jsx';
import EsfClientLayout from './Layout/EsfClientLayout.jsx';
import ProtectedEsfRouteWrapper from './Layout/ProtectedEsfRouteWrapper.jsx';
import EsfLogin from './Pages/ESF/EsfLogin.jsx';
import EsfAcceptInvite from './Pages/ESF/EsfAcceptInvite.jsx';
import EsfLoginLinkVerify from './Pages/ESF/EsfLoginLinkVerify.jsx';
import EsfClients from './Pages/ESF/EsfClients.jsx';
import EsfUsers from './Pages/ESF/EsfUsers.jsx';
import EsfSettings from './Pages/ESF/EsfSettings.jsx';
import EsfClientConnectToAmazon from './Pages/ESF/Client/EsfClientConnectToAmazon.jsx';
import EsfClientConnectAccounts from './Pages/ESF/Client/EsfClientConnectAccounts.jsx';
import EsfClientProfileSelection from './Pages/ESF/Client/EsfClientProfileSelection.jsx';
import EsfClientDashboard from './Pages/ESF/ClientDashboard.jsx';
import EstoreFactoryStatus from './Pages/ESF/EstoreFactory/Status.jsx';
import EstoreFactoryUntapped from './Pages/ESF/EstoreFactory/Untapped.jsx';
import EstoreFactoryReports from './Pages/ESF/EstoreFactory/Reports.jsx';
import EstoreFactoryReportHistory from './Pages/ESF/EstoreFactory/ReportHistory.jsx';
import EstoreFactoryMessages from './Pages/ESF/EstoreFactory/Messages.jsx';
import EstoreFactoryBilling from './Pages/ESF/EstoreFactory/Billing.jsx';
import EsfEstoreFactoryZoho from './Pages/ESF/EsfEstoreFactoryZoho.jsx';
import EsfEstoreFactoryDrive from './Pages/ESF/EsfEstoreFactoryDrive.jsx';
import EsfMessages from './Pages/ESF/EsfMessages.jsx';
import EsfTaskRequests from './Pages/ESF/EsfTaskRequests.jsx'
import EsfPageAccessGuard from './Layout/EsfPageAccessGuard.jsx';
import EsfClientOnlyRoute from './Layout/EsfClientOnlyRoute.jsx';
import AdminSubscription from './Pages/Admin/Subscription.jsx';
import AdminEmailLogs from './Pages/Admin/EmailLogs.jsx';
import AdminPaymentLogs from './Pages/Admin/PaymentLogs.jsx';
import AdminTicketMessages from './Pages/Admin/TicketMessages.jsx';
import AdminUserLogs from './Pages/Admin/UserLogs.jsx';
import AdminUserLogDetails from './Pages/Admin/UserLogDetails.jsx';
import UserLogging from './Pages/Tools/UserLogging.jsx';
import CalendlyWidget from './Pages/Tools/consultation.jsx';
import Tasks from './Pages/Tools/Tasks.jsx';
import EcommerceHolidaysCalendar from './Pages/Tools/EventCalender.jsx';
import ReimbursementDashboard from './Pages/Dashboard/ReimbursementDashboard.jsx';
import YourProducts from './Pages/Products/YourProducts.jsx';
import NotificationsPage from './Pages/Notifications/NotificationsPage.jsx';
import NotificationDetailsPage from './Pages/Notifications/NotificationDetailsPage.jsx';
import AuthError from './Pages/Auth/AuthError.jsx';
import UnsubscribeAlerts from './Pages/Notifications/UnsubscribeAlerts.jsx';
import DemoMainLayout from './Pages/DemoSellerCentralChecker/DemoMainLayout.jsx';
import DemoDashboard from './Pages/DemoSellerCentralChecker/DemoDashboard.jsx';
import DemoRecentOrders from './Pages/DemoSellerCentralChecker/DemoRecentOrders.jsx';
import DemoQMate from './Pages/DemoSellerCentralChecker/DemoQMate.jsx';
import DemoProfitibilityDashboard from './Pages/DemoSellerCentralChecker/DemoProfitibilityDashboard.jsx';
import DemoPPCDashboard from './Pages/DemoSellerCentralChecker/DemoPPCDashboard.jsx';
import DemoKeywordAnalysisDashboard from './Pages/DemoSellerCentralChecker/DemoKeywordAnalysisDashboard.jsx';
import DemoIssues from './Pages/DemoSellerCentralChecker/DemoIssues.jsx';
import DemoIssuesByProduct from './Pages/DemoSellerCentralChecker/DemoIssuesByProduct.jsx';
import DemoYourProducts from './Pages/DemoSellerCentralChecker/DemoYourProducts.jsx';
import DemoProductDetails from './Pages/DemoSellerCentralChecker/DemoProductDetails.jsx';
import DemoSettings from './Pages/DemoSellerCentralChecker/DemoSettings.jsx';
import DemoReimbursementDashboard from './Pages/DemoSellerCentralChecker/DemoReimbursementDashboard.jsx';
import DemoNotifications from './Pages/DemoSellerCentralChecker/DemoNotifications.jsx';
import DemoNotificationDetails from './Pages/DemoSellerCentralChecker/DemoNotificationDetails.jsx';
import DemoTasks from './Pages/DemoSellerCentralChecker/DemoTasks.jsx';
import DemoUserLogging from './Pages/DemoSellerCentralChecker/DemoUserLogging.jsx';
import DemoPreAnalysis from './Pages/DemoSellerCentralChecker/DemoPreAnalysis.jsx';
import DemoEcommerceCalendar from './Pages/DemoSellerCentralChecker/DemoEcommerceCalendar.jsx';
import DemoAccountHistory from './Pages/DemoSellerCentralChecker/DemoAccountHistory.jsx';
import DemoAutoLogin from './Pages/DemoSellerCentralChecker/DemoAutoLogin.jsx';
import ProtectedDemoRouteWrapper from './Layout/ProtectedDemoRouteWrapper.jsx';
import PhoneRequiredModal from './Components/PhoneUpdate/PhoneRequiredModal.jsx';

const App = () => {
  const location = useLocation();
  const { pathname, search } = location;

  // Remember the last page in each portal, so typing another portal's URL can
  // leave the visitor exactly where they were (see Layout/LoginPageGuard.jsx).
  useEffect(() => {
    rememberPortalPage(pathname, search);
  }, [pathname, search]);

  // Activity monitoring: page opens and heartbeats on seller pages (see utils/activityTracker.js).
  useEffect(() => { startActivityTracking(); }, []);
  useEffect(() => { trackPage(pathname); }, [pathname]);

  // Keep demo-mode flag in sync: set it while browsing demo pages,
  // clear it when leaving demo pages so main routes stay unaffected.
  useEffect(() => {
    if (pathname.startsWith('/seller-central-checker-demo')) {
      localStorage.setItem('sellerqi_demo_mode', 'true');
    } else {
      localStorage.removeItem('sellerqi_demo_mode');
    }
  }, [pathname]);

  return (
    <>

      <Routes>
        <Route element={
          <ProtectedAuthRouteWrapper>
            <Outlet />
          </ProtectedAuthRouteWrapper>
        }>
         {/* <Route path='/' element={<Home />} /> */}
          <Route path='/sign-up' element={<Signup />} />
          <Route path='/' element={<Login />} />
          
          <Route path='/verify-email-for-password-reset' element={<EmailVerificationForNewPassword />} />
        </Route>
        {/* Every other page that signs someone in. One browser holds one session, so
            while it is signed in anywhere these redirect to that portal instead of
            rendering (see LoginPageGuard; the login endpoints refuse the same way). */}
        <Route element={
          <LoginPageGuard>
            <Outlet />
          </LoginPageGuard>
        }>
          <Route path='/admin-login' element={<AdminLogin />} />
          <Route path='/agency-sign-up' element={<AgencySignUp />} />
          <Route path='/agency-login' element={<AgencyLogin />} />
          {/* Members of a seller account: no password, an emailed link instead. */}
          <Route path='/member-login' element={<MemberLogin />} />
          <Route path='/member-login/verify/:token' element={<MemberLinkLanding kind="login" />} />
          <Route path='/member-invite/:token' element={<MemberLinkLanding kind="invite" />} />
          {/* eStore Factory internal staff portal. Guarded server-side by
              GET /app/esf/me, so a stale localStorage flag cannot render it. */}
          <Route path='/esf-login' element={<EsfLogin />} />
          <Route path='/esf-login/verify/:token' element={<EsfLoginLinkVerify />} />
          {/* Public — the invitee has no account yet; the token is the credential. */}
          <Route path='/esf-invite/:token' element={<EsfAcceptInvite />} />
        </Route>
        {/* Each portal opens only for its own session; anyone signed in elsewhere
            stays on the page they were on (PortalGate). */}
        <Route path='/manage-agency-users' element={<PortalGate allow={['agency']}><ManageAgencyUsersLayout /></PortalGate>}>
          <Route index element={<ManageAgencyUsers />} />
          <Route path='settings' element={<AgencySettings />} />
          <Route path='consultation' element={<CalendlyWidget />} />
        </Route>
        <Route path='/agency/:agencyName/client/:clientId' element={<PortalGate allow={['agency']}><AgencyClientLayout /></PortalGate>}>
          <Route index element={<Navigate to="connect-to-amazon" replace />} />
          <Route path='connect-to-amazon' element={<AgencyClientConnectToAmazon />} />
          <Route path='connect-accounts' element={<AgencyClientConnectAccounts />} />
          <Route path='profile-selection' element={<AgencyClientProfileSelection />} />
        </Route>
        <Route path='/agency-analysing-account' element={<AgencyAnalysingAccount />} />
        <Route
          element={
            <PortalGate allow={['esf']}>
              <ProtectedEsfRouteWrapper>
                <Outlet />
              </ProtectedEsfRouteWrapper>
            </PortalGate>
          }
        >
          <Route path='/esf' element={<EsfLayout />}>
            <Route index element={<Navigate to="clients" replace />} />
            <Route path='clients' element={<EsfClients />} />
            <Route path='users' element={<EsfUsers />} />
            <Route path='messages' element={<EsfMessages />} />
            <Route path='task-requests' element={<EsfTaskRequests />} />
            <Route path='activity' element={<EsfActivity />} />
            <Route path='auto-closed' element={<EsfCloseMatches />} />
            <Route path='estore-factory/zoho-projects' element={<EsfEstoreFactoryZoho />} />
            <Route path='estore-factory/google-drive' element={<EsfEstoreFactoryDrive />} />
            <Route path='settings' element={<EsfSettings />} />
          </Route>
          <Route path='/esf/client/:clientId' element={<EsfClientLayout />}>
            <Route index element={<Navigate to="connect-to-amazon" replace />} />
            <Route path='connect-to-amazon' element={<EsfClientConnectToAmazon />} />
            <Route path='connect-accounts' element={<EsfClientConnectAccounts />} />
            <Route path='profile-selection' element={<EsfClientProfileSelection />} />
          </Route>
        </Route>
        <Route path='/manage-accounts' element={<PortalGate allow={['admin']}><ManageAccountsLayout /></PortalGate>}>
          <Route index element={<ManageAccounts />} />
          <Route path='subscription' element={<AdminSubscription />} />
          <Route path='logs/email' element={<AdminEmailLogs />} />
          <Route path='logs/payment' element={<AdminPaymentLogs />} />
          <Route path='logs/user' element={<AdminUserLogs />} />
          <Route path='activity' element={<AdminActivity />} />
          <Route path='logs/user/:userId' element={<AdminUserLogDetails />} />
          <Route path='ticket-messages' element={<AdminTicketMessages />} />
        </Route>
        <Route path='/verify-email' element={<EmailVerification />} />
        <Route path='/unsubscribe-alerts' element={<UnsubscribeAlerts />} />
        <Route path='/connect-to-amazon' element={<ConnectToAmazon />} />
        <Route path='/connect-accounts' element={<ConnectAccounts />} />
        <Route path='/connect-marketplaces' element={<ConnectMarketplaces />} />
        <Route path='/auth/callback' element={<FetchingTokens />} />
        <Route path='/analyse-account' element={<AnalysingAccount />} />
        <Route path='/reset-password/:code' element={<ResetPassword />} />
       <Route path='/pricing' element={<Pricing />} />
        {/* <Route path='/privacy-policy' element={<PrivacyPolicy />} /> */}
        {/* <Route path='/terms-of-use' element={<Terms />} /> */}
        {/* <Route path='/contact-us' element={<ContactUs />} /> */}
        {/* <Route path='/refund-policy' element={<RefundPolicy />} /> */}
        {/* <Route path='/loading' element={<LoadingPage />} /> */}
        <Route path='/results' element={<ResultsPage />} />
        <Route path='/subscription-success' element={<SubscriptionSuccess />} />
        <Route path='/fix-it/success' element={<FixItSuccess />} />
        <Route path='/payment-cancel' element={<PaymentCancel />} />
        <Route path='/payment-failed' element={<PaymentFailed />} />
        {/* <Route path='/about-us' element={<AboutUs />} /> */}
        {/* <Route path='/how-it-works' element={<HowItWorks />} /> */}
        {/* <Route path='/promotions' element={<PromotionsPage />} /> */}
        {/* <Route path='/advertisement' element={<Advertisement />} /> */}
        {/* <Route path='/features' element={<Features />} /> */}
        {/* <Route path='/inventory-management' element={<InventoryManagement />} /> */}
        <Route
          element={
            <ProtectedRouteWrapper>
              <Outlet />
            </ProtectedRouteWrapper>
          }
        >
          <Route path='/profile-selection' element={<ProfileIDSelection />} />
          {/* After a Fix it purchase: how to share Seller Central access with eStore Factory. */}
          <Route path='/fix-it/share-access' element={<FixItShareAccess />} />
          <Route path='/auth-error' element={<AuthError />} />

          <Route path='/seller-central-checker' element={
            <PackageRouteWrapper>
              <MainLayout />
            </PackageRouteWrapper>
          }>

            {/* Blocks pages an ESF staff member is not allowed to open for this
                client. No-ops for everyone else. */}
            <Route element={<EsfPageAccessGuard />}>
            <Route path='dashboard' element={<DashBoard />} />
            {/* ESF-only pages.

                EsfPageAccessGuard above does NOT cover this group — it only acts on a
                restricted session (ESF staff, or a limited member) and no-ops for an
                ordinary client, so these were reachable by URL from any account. The
                sidebar link being hidden was the only thing keeping them out.

                EsfClientOnlyRoute applies the server's own esfClientOnly rule, so the
                answer is a redirect rather than a shell that renders and then 403s on
                every request it makes. */}
            {/* The Status page stays open, read-only, to a past Fix it buyer. */}
            <Route element={<EsfClientOnlyRoute allowFixItHistory />}>
              <Route path='estore-factory/status' element={<EstoreFactoryStatus />} />
            </Route>
            <Route element={<EsfClientOnlyRoute />}>
              <Route path='client-dashboard' element={<EsfClientDashboard />} />
              <Route path='estore-factory/untapped' element={<EstoreFactoryUntapped />} />
              <Route path='estore-factory/reports' element={<EstoreFactoryReports />} />
              {/* Keyless path kept so older links still resolve; the page falls back
                  to the Buy Box report, which is the one the original mock showed. */}
              <Route path='estore-factory/report-history' element={<EstoreFactoryReportHistory />} />
              <Route path='estore-factory/report-history/:reportKey' element={<EstoreFactoryReportHistory />} />
              <Route path='estore-factory/messages' element={<EstoreFactoryMessages />} />
              <Route path='estore-factory/billing' element={<EstoreFactoryBilling />} />
            </Route>
            <Route path='review-request' element={<RecentOrders />} />
            <Route path='fbm-orders' element={<FbmOrders />} />
            <Route path='shipments' element={<Shipments />} />
            <Route path='qmate' element={<Navigate to='/seller-central-checker/dashboard' replace />} />
            <Route path='profitibility-dashboard' element={<ProfitibilityDashboard />} />
            <Route path='ppc-dashboard' element={<PPCDashboard />} />
            <Route path='keyword-analysis' element={<KeywordAnalysisDashboard />} />
            <Route path='issues' element={<Issues />} />
            <Route path='issues-by-product' element={<IssuesByProduct />} />
            <Route path='account-history' element={<AccountHistory />} />
            <Route path='settings' element={<Settings />} />
            <Route path='reimbursement-dashboard' element={<ReimbursementDashboard />} />
            <Route path='your-products' element={<YourProducts />} />
            <Route path='pre-analysis' element={<Navigate to='/seller-central-checker/dashboard' replace />} />
            <Route path='tasks' element={<Tasks />} />
            <Route path='ecommerce-calendar' element={<EcommerceHolidaysCalendar />} />
            <Route path='notifications' element={<NotificationsPage />} />
            <Route path='notification-details/:id' element={<NotificationDetailsPage />} />
            <Route path='user-logging' element={<UserLogging />} />
            <Route path='consultation' element={<CalendlyWidget />} />
            {/* Product detail (ASIN) - must be last so fixed paths are matched first */}
            <Route path=':asin' element={<ProductRoute><ProductDetails /></ProductRoute>} />
            </Route>
          </Route>
        </Route>
        <Route path='/demo' element={<DemoAutoLogin />} />
        <Route path='/seller-central-checker-demo' element={
          <ProtectedDemoRouteWrapper>
            <DemoMainLayout />
          </ProtectedDemoRouteWrapper>
        }>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path='dashboard' element={<DemoDashboard />} />
          <Route path='review-request' element={<DemoRecentOrders />} />
          <Route path='qmate' element={<DemoQMate />} />
          <Route path='profitibility-dashboard' element={<DemoProfitibilityDashboard />} />
          <Route path='ppc-dashboard' element={<DemoPPCDashboard />} />
          <Route path='keyword-analysis' element={<DemoKeywordAnalysisDashboard />} />
          <Route path='issues' element={<DemoIssues />} />
          <Route path='issues-by-product' element={<DemoIssuesByProduct />} />
          <Route path='account-history' element={<DemoAccountHistory />} />
          <Route path='settings' element={<DemoSettings />} />
          <Route path='reimbursement-dashboard' element={<DemoReimbursementDashboard />} />
          <Route path='your-products' element={<DemoYourProducts />} />
          <Route path='pre-analysis' element={<DemoPreAnalysis />} />
          <Route path='tasks' element={<DemoTasks />} />
          <Route path='ecommerce-calendar' element={<DemoEcommerceCalendar />} />
          <Route path='notifications' element={<DemoNotifications />} />
          <Route path='notification-details/:id' element={<DemoNotificationDetails />} />
          <Route path='user-logging' element={<DemoUserLogging />} />
          <Route path='consultation' element={<CalendlyWidget />} />
          {/* Product detail (ASIN) - must be last so fixed paths are matched first */}
          <Route path=':asin' element={<ProductRoute dashboardPath='/seller-central-checker-demo/dashboard'><DemoProductDetails /></ProductRoute>} />
        </Route>
        <Route path='/error/:status' element={<Error />} />
        <Route path='*' element={<Navigate to="/error/404" />} />
      </Routes>

      {/* Sits outside <Routes> so it can cover onboarding pages too (e.g. a Google
          signup lands on /connect-to-amazon, which is not under MainLayout).
          It renders nothing unless the logged-in user has needsPhoneUpdate set. */}
      <PhoneRequiredModal />

    </>
  );
};

export default App;
