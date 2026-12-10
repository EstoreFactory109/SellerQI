import React, { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { LayoutDashboard, BadgeAlert, ClipboardPlus, Clock8, ChartLine, LaptopMinimalCheck, ChevronRight, Activity, Calendar, DollarSign, Lock, Package, BarChart3, LogOut, Bot, User, UserPlus, Link2, LifeBuoy, CreditCard, Building2, ListChecks, TrendingUp, FileText, MessageSquare, Receipt, Users, Settings } from 'lucide-react';
import useEsfPageAccess from '../../hooks/useEsfPageAccess.js';
import { useDispatch, useSelector } from 'react-redux';
import { logout } from '../../redux/slices/authSlice.js'
import { clearCogsData } from '../../redux/slices/cogsSlice.js'
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import BeatLoader from "react-spinners/BeatLoader";
import { AnimatePresence, motion } from "framer-motion";
import sellerQILogo from '../../assets/Logo/sellerQILogo.png';
import NavSearch from './NavSearch.jsx';
import { fetchAccountIssues, fetchYourProductsSummaryV3 } from '../../redux/slices/PageDataSlice.js';
import { fetchTaskCounts, selectOpenTasksCount, selectOpenTasksCountByCategory, selectTaskCountsReady } from '../../redux/slices/TasksSlice.js';
import stripeService from '../../services/stripeService';
import { COLORS } from '../Shared/index.js';
import FeaturedNavGroup from './FeaturedNavGroup.jsx';
import useActionCapabilities from '../../hooks/useActionCapabilities.js';

// "NW" from "Northwind Goods" - first letter of up to the first two words.
const getInitials = (name) => {
    if (!name) return '';
    return name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
};

const PLAN_LABELS = { LITE: 'Lite', PRO: 'Pro', AGENCY: 'Agency' };

// Set to true to show Recent Orders in the left nav
const SHOW_RECENT_ORDERS_NAV = true;

// Category-grouped nav item: flat background tint when active (matches the redesign
// mock's sidebar), muted/primary text swap, icon tinted to accent when active.
// The ESF page-permission key is the route segment, so a nav link carries its
// own key and no second mapping can drift out of sync with the server's list.
const pageKeyFromPath = (to) => {
    if (typeof to !== 'string') return null;
    const clean = to.split('?')[0];
    const segments = clean.split('/').filter(Boolean);
    return segments.length ? segments[segments.length - 1] : null;
};

const NavItem = ({ to, icon: Icon, label, isActive: isActiveOverride, locked, onClick, tag, count, countTone = 'fix', expanded }) => {
    // Hidden when the ESF staff member driving this session is blocked from the
    // page. Non-ESF sessions and the owner always pass.
    const { isPageAllowed } = useEsfPageAccess();
    if (to && !isPageAllowed(pageKeyFromPath(to))) return null;

    const countStyle = countTone === 'watch'
        ? { background: 'rgba(245,166,35,.14)', color: COLORS.watch }
        : { background: 'rgba(239,68,68,.14)', color: COLORS.fix };
    const content = ({ isActive: linkActive }) => {
        const isActive = isActiveOverride !== undefined ? isActiveOverride : linkActive;
        return (
            <>
                <Icon className="w-4 h-4 flex-shrink-0" style={{ color: isActive ? COLORS.accent : COLORS.textMuted }} />
                <span className="flex-1 truncate">{label}</span>
                {locked && <Lock className="w-3.5 h-3.5 flex-shrink-0" style={{ color: COLORS.watch }} />}
                {/* Small pill tag, e.g. mock's "AI" badge beside Amazon Copilot */}
                {tag && (
                    <span
                        className="flex-shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded"
                        style={{ letterSpacing: '.04em', background: 'rgba(59,130,246,.16)', color: '#7EA8F8' }}
                    >
                        {tag}
                    </span>
                )}
                {/* Real count pill, e.g. Account Issues count */}
                {count != null && count > 0 && (
                    <span
                        className="flex-shrink-0 text-[11px] font-semibold px-1.5 py-0.5 rounded-full"
                        style={countStyle}
                    >
                        {count}
                    </span>
                )}
                {expanded !== undefined && (
                    <motion.div
                        animate={{ rotate: expanded ? 90 : 0 }}
                        transition={{ duration: 0.3, ease: "easeInOut" }}
                        className="flex items-center justify-center flex-shrink-0"
                    >
                        <ChevronRight className="w-4 h-4" style={{ color: COLORS.textMuted, opacity: 0.7 }} />
                    </motion.div>
                )}
            </>
        );
    };

    const baseStyle = ({ isActive: linkActive }) => {
        const isActive = isActiveOverride !== undefined ? isActiveOverride : linkActive;
        return {
            background: isActive ? 'rgba(59,130,246,.14)' : 'transparent',
            color: isActive ? COLORS.textPrimary : COLORS.textSecondary,
        };
    };

    if (onClick) {
        const isActive = !!isActiveOverride;
        return (
            <div
                className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg font-medium text-sm cursor-pointer transition-colors"
                style={baseStyle({ isActive })}
                onClick={onClick}
            >
                {content({ isActive })}
            </div>
        );
    }

    return (
        <NavLink to={to} className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg font-medium text-sm transition-colors" style={baseStyle}>
            {content}
        </NavLink>
    );
};

// Category section header - matches the mock's uppercase, letter-spaced, muted label.
const NavGroupLabel = ({ children }) => (
    <div className="text-[11px] font-semibold uppercase tracking-wider px-2.5 py-1.5" style={{ color: COLORS.textMuted, letterSpacing: '0.09em' }}>
        {children}
    </div>
);

// A group of pages behind one row. Used for Your Growth Team and Account & Settings.
// The count pill shows on the row only while it is collapsed (open, it sits on the child itself).
const NavDropdown = ({ icon, label, open, onToggle, isActive, count, locked, children }) => (
    <div className="space-y-0.5">
        <NavItem icon={icon} label={label} isActive={isActive} locked={locked} count={open ? undefined : count} onClick={onToggle} expanded={open} />
        <AnimatePresence initial={false}>
            {open && (
                <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.25, ease: "easeInOut" }}
                    className="ml-3 pl-2 space-y-0 overflow-hidden [&_a]:!py-1"
                    style={{ borderLeft: `1px solid ${COLORS.border}` }}
                >
                    {children}
                </motion.div>
            )}
        </AnimatePresence>
    </div>
);

const dropdownItemClass = "flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-sm font-medium transition-colors";

const LeftNavSection = () => {
    // Pages for changes on Amazon appear only once switched on for the account.
    const { can: canChange } = useActionCapabilities();

    const dispatch = useDispatch();
    const navigate=useNavigate();
    const location = useLocation();
    const [loader,setLoader]=useState(false)

    // Get user subscription plan from Redux store
    const user = useSelector((state) => state.Auth?.user);
    const { isPageAllowed } = useEsfPageAccess();
    // ESF-managed clients get extra internal pages that no other account sees.
    const isEsfClient = user?.isEsfClient === true;
    const userPlan = user?.packageType || 'LITE';
    const isAgencyUser = userPlan === 'AGENCY';

    // Real Account Issues count for the sidebar badge - same source Account.jsx uses.
    // Fetch is cache-guarded (see fetchAccountIssues thunk), so mounting this on every
    // page doesn't add a real request beyond the first, uncached one per session.
    const legacyAccountInfo = useSelector((state) => state.Dashboard.DashBoardInfo);
    const accountIssuesState = useSelector((state) => state.pageData?.issuesPaginated?.account || { data: null, loading: false });
    const accountInfo = accountIssuesState.data || legacyAccountInfo;
    // Open account tasks, the same list the Dashboard's account issues and the Tasks page use; the stored
    // per-check count is only the fallback until the tasks have loaded.
    const openAccountTasks = useSelector((state) => selectOpenTasksCountByCategory(state, 'account'));
    const tasksLoaded = useSelector(selectTaskCountsReady);
    const accountIssuesCount = tasksLoaded ? openAccountTasks : (accountInfo?.totalAccountErrors || 0);

    React.useEffect(() => {
        if (!accountIssuesState.data && !accountIssuesState.loading) {
            dispatch(fetchAccountIssues());
        }
    }, [accountIssuesState.data, accountIssuesState.loading, dispatch]);

    // Real Your Products count for the sidebar badge - same summary Your Products page uses.
    const yourProductsSummaryState = useSelector((state) => state.pageData?.yourProductsV3?.summary || { data: null, loading: false });
    const yourProductsCount = yourProductsSummaryState.data?.products ?? yourProductsSummaryState.data?.totalProducts ?? 0;

    React.useEffect(() => {
        if (!yourProductsSummaryState.data && !yourProductsSummaryState.loading) {
            dispatch(fetchYourProductsSummaryV3());
        }
    }, [yourProductsSummaryState.data, yourProductsSummaryState.loading, dispatch]);

    // Real pending Tasks count for the sidebar badge - same tasks list the Tasks page uses.
    // Same rule as the Tasks page: tasks the system resolved by itself are not pending.
    const pendingTasksCount = useSelector(selectOpenTasksCount);

    // The badges need two numbers, not the task list: ask for the counts (one cheap query). The
    // Tasks page loads the list itself; once it is in, the badges count from it. Re-asked after a
    // marketplace switch clears the tasks (fetchTaskCounts skips when it is not needed).
    React.useEffect(() => {
        if (!tasksLoaded) dispatch(fetchTaskCounts());
    }, [tasksLoaded, dispatch]);

    // Real subscription renewal date for the bottom account box - same source
    // PlansAndBilling.jsx uses. Not in Redux, so fetched once locally on mount
    // (this component doesn't remount on route changes, so this isn't per-page).
    const [nextBillingDate, setNextBillingDate] = useState(null);
    React.useEffect(() => {
        stripeService.getSubscription()
            .then((sub) => setNextBillingDate(sub?.nextBillingDate || null))
            .catch(() => {});
    }, []);

    // Check if user's trial has expired
    const isTrialExpired = () => {
        if (!user?.isInTrialPeriod || !user?.trialEndsDate) return false;
        const now = new Date();
        const trialEnd = new Date(user.trialEndsDate);
        return now >= trialEnd;
    };

    // Check if user was downgraded from trial to LITE
    const wasDowngradedFromTrial = () => {
        return user?.packageType === 'LITE' &&
               user?.isInTrialPeriod === false &&
               user?.trialEndsDate !== null &&
               user?.trialEndsDate !== undefined;
    };

    // Check if user chose LITE plan (never had trial)
    const choseLitePlan = () => {
        return user?.packageType === 'LITE' &&
               !user?.isInTrialPeriod &&
               (user?.trialEndsDate === null || user?.trialEndsDate === undefined);
    };

    // Determine if premium features should be locked (show but not accessible without upgrade)
    // Now ALL LITE users see the pages with lock icon - they can click and see blurred content
    // ===== PAYMENT DISABLED - free PRO for all users (never lock nav items) =====
    const isPremiumLocked = false;
    // const isPremiumLocked = userPlan === 'LITE';

    // No longer hiding pages - all LITE users can see and access pages (with blur overlay)
    const isLiteUser = false;

    // Check for super admin access - server-side middleware will validate the actual token
    const isAdminLoggedIn = localStorage.getItem('isAdminAuth') === 'true';
    const adminAccessType = localStorage.getItem('adminAccessType');
    const isSuperAdmin = isAdminLoggedIn && adminAccessType === 'superAdmin';

    // Check if agency admin is logged in and viewing a client
    const isAgencyAdmin = isAdminLoggedIn && adminAccessType === 'enterpriseAdmin';
    const loggedInAsClient = localStorage.getItem('loggedInAsClient');
    // Agency admin viewing a client's dashboard (not on manage-agency-users page)
    // loggedInAsClient is now a JSON string (same pattern as loggedInAsUser)
    const isAgencyAdminViewingClient = isAgencyAdmin && loggedInAsClient;

    // Get current tab from URL search params
    const searchParams = new URLSearchParams(location.search);
    const currentTab = searchParams.get('tab') || 'category';
    const currentSettingsTab = searchParams.get('tab') || 'profile';
    const isIssuesPage = location.pathname === '/seller-central-checker/issues';
    const isSettingsPage = location.pathname === '/seller-central-checker/settings';
    // Two dropdown groups (Your Growth Team, Account & Settings), one open at a time (an accordion) so the
    // menu always fits the screen.
    // The group holding the current page opens by itself, so the page is never hidden in a
    // collapsed group.
    const isGrowthTeamPage = location.pathname.includes('/client-dashboard') || location.pathname.includes('/estore-factory/');
    const groupForPath = isGrowthTeamPage ? 'growth' : isSettingsPage ? 'account' : null;
    const [openGroup, setOpenGroup] = useState(groupForPath);
    React.useEffect(() => {
        if (groupForPath) setOpenGroup(groupForPath);
    }, [groupForPath]);
    const toggleGroup = (group) => setOpenGroup((current) => (current === group ? null : group));

    const logoutUser=async(e)=>{
        e.preventDefault();
        setLoader(true)
        try {
            const response=await axios.get(`${import.meta.env.VITE_BASE_URI}/app/logout`, {withCredentials:true});
            if(response && response.status===200 ){
                dispatch(logout());
                dispatch(clearCogsData());
                localStorage.setItem("isAuth",false)
                setLoader(false)
                navigate('/')
            }
        } catch (error) {
            setLoader(false)
            throw new Error(error)
        }
    }

    const dropdownItemStyle = (isActive) => ({
        background: isActive ? 'rgba(59,130,246,.14)' : 'transparent',
        color: isActive ? COLORS.accent : COLORS.textMuted,
    });

    return (
        // data-preserve-scroll: the page's route-change scroll reset leaves this alone,
        // so the menu stays where it was after an item is clicked (see MainPagesLayout).
        <aside data-preserve-scroll className="h-screen w-[252px] flex-shrink-0 hidden lg:flex lg:flex-col overflow-hidden" style={{ borderRight: `1px solid ${COLORS.border}`, background: COLORS.bgBase }}>
            {/* Main Container - Top and Bottom Sections */}
            <div className="flex flex-col justify-between h-full min-h-0">
                {/* Top Section - Logo and Navigation */}
                <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
                    {/* Logo Section - unchanged */}
                    <div className="w-full px-3 py-3 flex-shrink-0">
                        <div className="flex items-center justify-center">
                            <img
                                src={sellerQILogo}
                                alt="Seller QI Logo"
                                loading="lazy"
                                className="h-6 w-auto max-w-full object-contain transition-transform duration-300 hover:scale-105"
                            />
                        </div>
                    </div>

                    {/* Search Section - unchanged */}
                    <NavSearch variant="dark" isPremiumLocked={isPremiumLocked} />

                    {/* Navigation Section - grouped into categories */}
                    <div className="flex-1 overflow-y-auto scrollbar-hide min-h-0 flex flex-col">
                    <div className="px-2 py-1.5 flex flex-col gap-1.5">

                        {/* Main pages — no group headings, so the whole menu fits on one screen */}
                        <div className="space-y-0.5">
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavItem to="/seller-central-checker/dashboard" icon={LayoutDashboard} label="Dashboard" locked={isPremiumLocked} />
                            )}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavItem to="/seller-central-checker/your-products" icon={Package} label="Your Products" locked={isPremiumLocked} count={yourProductsCount} />
                            )}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavItem to="/seller-central-checker/tasks" icon={ClipboardPlus} label="Tasks" locked={isPremiumLocked} count={pendingTasksCount} countTone="watch" />
                            )}

                            {/* Money & Health pages — listed directly (no heading, no dropdown) */}
                                <NavItem to="/seller-central-checker/profitibility-dashboard" icon={ChartLine} label="Profitability" locked={isPremiumLocked} />
                                <NavItem to="/seller-central-checker/reimbursement-dashboard" icon={DollarSign} label="Reimbursement" locked={isPremiumLocked} />
                                <NavItem
                                    to="/seller-central-checker/issues?tab=account"
                                    icon={BadgeAlert}
                                    label="Account Issues"
                                    isActive={isIssuesPage && currentTab === 'account'}
                                    locked={isPremiumLocked}
                                    count={accountIssuesCount}
                                />
                                {SHOW_RECENT_ORDERS_NAV && (
                                    <NavItem to="/seller-central-checker/review-request" icon={Clock8} label="Review Requests" locked={isPremiumLocked} />
                                )}
                                {/* Only once confirming FBM shipments is switched on for the account */}
                                {canChange('orders.confirm_shipment') && (
                                    <NavItem to="/seller-central-checker/fbm-orders" icon={Clock8} label="Orders to Ship" locked={isPremiumLocked} />
                                )}
                                {canChange('inbound.create_plan') && (
                                    <NavItem to="/seller-central-checker/shipments" icon={Package} label="Shipments to Amazon" locked={isPremiumLocked} />
                                )}
                                <NavItem to="/seller-central-checker/account-history" icon={Clock8} label="Accounts History" locked={isPremiumLocked} />
                                {/* User Logging - Only for Super Admins */}
                                {isSuperAdmin && (
                                    <NavLink
                                        to="/seller-central-checker/user-logging"
                                        className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg font-medium text-sm transition-colors"
                                        style={({ isActive }) => ({
                                            background: isActive ? 'rgba(239,68,68,.14)' : 'transparent',
                                            color: isActive ? COLORS.fix : COLORS.textSecondary,
                                        })}
                                    >
                                        {({ isActive }) => (
                                            <>
                                                <Activity className="w-4 h-4 flex-shrink-0" style={{ color: isActive ? COLORS.fix : COLORS.textMuted }} />
                                                <span className="flex-1">User Logging</span>
                                                <span
                                                    className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
                                                    style={{ background: 'rgba(239,68,68,.14)', color: COLORS.fix, border: `1px solid ${COLORS.fix}40` }}
                                                >
                                                    ADMIN
                                                </span>
                                            </>
                                        )}
                                    </NavLink>
                                )}

                            {/* Your Growth Team — Estore Factory-managed clients only */}
                            {isEsfClient && (
                                <FeaturedNavGroup icon={Users} label="Your Growth Team" caption="eStore Factory team" open={openGroup === 'growth'} onToggle={() => toggleGroup('growth')} isActive={isGrowthTeamPage} childrenClassName="[&_a]:!py-1">
                                    <NavItem to="/seller-central-checker/client-dashboard" icon={Building2} label="Overview" />
                                    <NavItem to="/seller-central-checker/estore-factory/status" icon={ListChecks} label="Status" />
                                    <NavItem to="/seller-central-checker/estore-factory/untapped" icon={TrendingUp} label="Untapped" />
                                    <NavItem to="/seller-central-checker/estore-factory/reports" icon={FileText} label="Reports" />
                                    <NavItem to="/seller-central-checker/estore-factory/messages" icon={MessageSquare} label="Messages" />
                                    <NavItem to="/seller-central-checker/estore-factory/billing" icon={Receipt} label="Billing" />
                                </FeaturedNavGroup>
                            )}

                            {/* A past Fix it buyer (back to a normal seller) keeps the record of the team's work. */}
                            {!isEsfClient && user?.fixItHistory === true && (
                                <NavItem to="/seller-central-checker/estore-factory/status" icon={ListChecks} label="Fix it history" />
                            )}

                            {/* Account & Settings — hidden for an agency admin viewing a client */}
                            {!isAgencyAdminViewingClient && (
                                <NavDropdown icon={Settings} label="Account & Settings" open={openGroup === 'account'} onToggle={() => toggleGroup('account')} isActive={isSettingsPage}>
                                    <NavItem to="/seller-central-checker/settings?tab=profile" icon={User} label="User Profile" isActive={isSettingsPage && currentSettingsTab === 'profile'} />
                                    <NavItem to="/seller-central-checker/settings?tab=members" icon={UserPlus} label="Add Member" isActive={isSettingsPage && currentSettingsTab === 'members'} />

                                    {/* Account Integration - Only for PRO users (not AGENCY) */}
                                    {!isLiteUser && !isAgencyUser && (
                                        <NavItem to="/seller-central-checker/settings?tab=account-integration" icon={Link2} label="Account Integration" isActive={isSettingsPage && currentSettingsTab === 'account-integration'} />
                                    )}

                                    {/* Support - Available for non-AGENCY users */}
                                    {!isAgencyUser && (
                                        <NavItem to="/seller-central-checker/settings?tab=support" icon={LifeBuoy} label="Support" isActive={isSettingsPage && currentSettingsTab === 'support'} />
                                    )}

                                    {/* Plans & Billing is hidden from the menu. The page itself still opens from the
                                        trial banner and the upgrade prompts, which link straight to it. */}

                                    {/* Admin Section - Only for AGENCY users */}
                                    {isAgencyUser && (
                                        <>
                                            <div className="flex items-center gap-2 px-2.5 py-1 mt-1">
                                                <div className="h-px flex-1" style={{ background: COLORS.border }}></div>
                                                <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: COLORS.accent }}>Admin</span>
                                                <div className="h-px flex-1" style={{ background: COLORS.border }}></div>
                                            </div>
                                            <NavItem to="/seller-central-checker/settings?tab=admin-user-profile" icon={User} label="Admin User Profile" isActive={isSettingsPage && currentSettingsTab === 'admin-user-profile'} />
                                            <NavItem to="/seller-central-checker/settings?tab=admin-account-integration" icon={Link2} label="Admin Integrations" isActive={isSettingsPage && currentSettingsTab === 'admin-account-integration'} />
                                            <NavItem to="/seller-central-checker/settings?tab=admin-plans-billing" icon={CreditCard} label="Admin Billing" isActive={isSettingsPage && currentSettingsTab === 'admin-plans-billing'} />
                                            <NavItem to="/seller-central-checker/settings?tab=admin-support" icon={LifeBuoy} label="Admin Support" isActive={isSettingsPage && currentSettingsTab === 'admin-support'} />
                                        </>
                                    )}
                                </NavDropdown>
                            )}
                        </div>

                        {/* Ecommerce Calendar - Available for ALL users including LITE - HIDDEN */}
                        {false && (
                            <NavLink
                                to="/seller-central-checker/ecommerce-calendar"
                                className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg font-medium text-sm transition-colors"
                            >
                                {({ isActive }) => (
                                    <>
                                        <Calendar className="w-4 h-4 flex-shrink-0" style={{ color: isActive ? COLORS.accent : COLORS.textMuted }} />
                                        <span className="font-medium">Ecommerce Calendar</span>
                                    </>
                                )}
                            </NavLink>
                        )}

                    </div>
                </div>
                </div>
            </div>

            {/* Pinned at the end of the menu, below the page list: Need Help? and Log Out.
                Hidden for an agency admin viewing a client. */}
            {!isAgencyAdminViewingClient && (
            <div className="flex-shrink-0 px-2 pt-2 pb-1 flex flex-col gap-1.5" style={{ borderTop: `1px solid ${COLORS.border}` }}>
                {/* Book Consultation - its own orange CTA accent, not part of the neutral nav palette */}
                <NavLink
                    to="/seller-central-checker/settings?tab=support"
                    className="group flex items-center gap-2 px-2.5 py-1 rounded-lg font-medium text-sm cursor-pointer transition-all duration-300 border-2 border-orange-400 text-orange-400 hover:bg-gradient-to-r hover:from-orange-400 hover:to-amber-500 hover:text-black hover:shadow-lg hover:shadow-orange-500/25"
                >
                    <Calendar className="w-4 h-4 flex-shrink-0 text-orange-400 group-hover:text-black transition-colors duration-300" />
                    <span className="font-semibold flex-1">Need Help?</span>
                    <div className="w-1.5 h-1.5 bg-orange-400 rounded-full animate-pulse group-hover:bg-yellow-300 transition-colors duration-300"></div>
                </NavLink>

                <button
                    className='group flex items-center gap-2 px-2.5 py-1 rounded-lg font-medium text-sm transition-colors w-full'
                    style={{ color: COLORS.fix }}
                    onClick={(e)=>logoutUser(e)}
                >
                    <LogOut className="w-4 h-4 flex-shrink-0" style={{ color: COLORS.fix }} />
                    <span className="font-medium">Log Out</span>
                    {loader && <BeatLoader color={COLORS.fix} size={6} />}
                </button>
            </div>
            )}

            {/* Account/plan identity box - pinned at the very bottom, unlike the nav above */}
            <div className="flex-shrink-0 flex items-center gap-2.5 px-4 py-3.5" style={{ borderTop: `1px solid ${COLORS.border}` }}>
                <div
                    className="w-[30px] h-[30px] rounded-lg flex-shrink-0 flex items-center justify-center text-xs font-semibold"
                    style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.border}`, color: COLORS.textSecondary }}
                >
                    {getInitials(user?.brand) || 'SQ'}
                </div>
                <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-medium truncate" style={{ color: COLORS.textPrimary }}>{user?.brand || 'Your Brand'}</div>
                    <div className="text-[11px]" style={{ color: COLORS.textMuted }}>
                        {PLAN_LABELS[userPlan] || userPlan}
                        {nextBillingDate && ` · renews ${new Date(nextBillingDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`}
                    </div>
                </div>
            </div>
        </aside>
    );
};

export default LeftNavSection;
