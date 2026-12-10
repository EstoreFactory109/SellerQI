import React, { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {LayoutDashboard,BadgeAlert, ClipboardPlus,Clock8,Settings,ChartLine,LaptopMinimalCheck, ChevronDown, ChevronRight, X, Calendar, Target, DollarSign, Search, Lock, Package, LogOut, Bot} from 'lucide-react'
import { logout } from '../../redux/slices/authSlice.js'
import { clearCogsData } from '../../redux/slices/cogsSlice.js'
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import BeatLoader from "react-spinners/BeatLoader";
import { useSelector,useDispatch } from 'react-redux';
import {setPosition} from '../../redux/slices/MobileMenuSlice.js'
import { AnimatePresence, motion } from "framer-motion";

const LeftNavSection = () => {

    const dispatch = useDispatch();
    const navigate=useNavigate();
    const location = useLocation();
    const [loader,setLoader]=useState(false)
    const [settingsDropdownOpen, setSettingsDropdownOpen] = useState(false);
    const [sponsoredAdsDropdownOpen, setSponsoredAdsDropdownOpen] = useState(false);

    const position = useSelector(state => state.MobileMenu.position);
    
    // Get user subscription plan from Redux store
    const user = useSelector((state) => state.Auth?.user);
    const userPlan = user?.packageType || 'LITE';
    const isAgencyUser = userPlan === 'AGENCY';
    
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
    
    // Demo: remove lock icons and show all nav items normally.
    const isPremiumLocked = false;
    
    // No longer hiding pages - all LITE users can see and access pages (with blur overlay)
    const isLiteUser = false;
    
    // Check if agency admin is logged in and viewing a client
    const isAdminLoggedIn = localStorage.getItem('isAdminAuth') === 'true';
    const adminAccessType = localStorage.getItem('adminAccessType');
    const isAgencyAdmin = isAdminLoggedIn && adminAccessType === 'enterpriseAdmin';
    const loggedInAsClient = localStorage.getItem('loggedInAsClient');
    // Agency admin viewing a client's dashboard (not on manage-agency-users page)
    // loggedInAsClient is now a JSON string (same pattern as loggedInAsUser)
    const isAgencyAdminViewingClient = isAgencyAdmin && loggedInAsClient;
    
    // Get current tab from URL search params
    const searchParams = new URLSearchParams(location.search);
    const currentTab = searchParams.get('tab') || 'category';
    const currentSettingsTab = searchParams.get('tab') || 'profile';
    const isIssuesPage = location.pathname === '/seller-central-checker-demo/issues';
    const isSettingsPage = location.pathname === '/seller-central-checker-demo/settings';
    const isPPCDashboardPage = location.pathname === '/seller-central-checker-demo/ppc-dashboard';
    const isKeywordAnalysisPage = location.pathname === '/seller-central-checker-demo/keyword-analysis';
    const isSponsoredAdsPage = isPPCDashboardPage || isKeywordAnalysisPage;
    
    // Keep settings dropdown open if we're on settings page
    React.useEffect(() => {
        if (isSettingsPage) {
            setSettingsDropdownOpen(true);
        }
    }, [isSettingsPage]);

    // Keep sponsored ads dropdown open if we're on any sponsored ads-related page
    React.useEffect(() => {
        if (isSponsoredAdsPage) {
            setSponsoredAdsDropdownOpen(true);
        }
    }, [isSponsoredAdsPage]);

    // Handle Settings button click
    const handleSettingsClick = () => {
        if (!isSettingsPage) {
            // If not on settings page, navigate to profile
            navigate('/seller-central-checker-demo/settings?tab=profile');
        }
        setSettingsDropdownOpen(!settingsDropdownOpen);
    };

    // Handle Sponsored Ads button click
    const handleSponsoredAdsClick = () => {
        if (!isSponsoredAdsPage) {
            // If not on sponsored ads page, navigate to campaign audit
            navigate('/seller-central-checker-demo/ppc-dashboard');
        }
        setSponsoredAdsDropdownOpen(!sponsoredAdsDropdownOpen);
    };
    
    const logoutUser=async(e)=>{
        e.preventDefault();
        setLoader(true)
        try {
            await axios.get(`${import.meta.env.VITE_BASE_URI}/app/demo/logout`, {withCredentials:true});
            dispatch(logout());
            dispatch(clearCogsData());
            localStorage.removeItem('isAuth');
            localStorage.removeItem('sellerqi_demo_mode');
            setLoader(false)
            navigate('/');
        } catch (error) {
            dispatch(logout());
            localStorage.removeItem('isAuth');
            localStorage.removeItem('sellerqi_demo_mode');
            setLoader(false)
            navigate('/');
        }
    }


    return (
        <>
            {/* Mobile Menu Backdrop */}
            {position === "0%" && (
                <div 
                    className="fixed inset-0 bg-black bg-opacity-50 z-[98] lg:hidden transition-opacity duration-300"
                    onClick={() => dispatch(setPosition("-100%"))}
                />
            )}
            
            {/* Mobile Menu */}
            <aside className="h-screen w-2/5 lg:w-1/5 shadow-xl border-r bb-aside block lg:hidden fixed z-[99] transition-all duration-300 ease-in-out " style={{ left: position }}>
            {/* Logo Section */}
            <div className="w-full px-4 py-8 flex-shrink-0">
                <div className="flex items-center justify-between">
                    <img 
                        src="https://res.cloudinary.com/ddoa960le/image/upload/v1749063777/MainLogo_1_uhcg6o.png"
                        alt="Seller QI Logo"
                        loading="lazy"
                        className="h-7 w-auto object-contain transition-transform duration-300 hover:scale-105"
                        width="120"
                        height="28"
                    />
                    <button
                        onClick={() => dispatch(setPosition("-100%"))}
                        className="p-2 rounded-lg hover:bg-[#242A35] active:bg-[#2E3542] transition-colors duration-200 touch-manipulation"
                        aria-label="Close mobile menu"
                    >
                        <X className="w-5 h-5 text-[#9AA4B2]" />
                    </button>
                </div>
            </div>

            {/* Navigation Section */}
            <div className="w-full overflow-y-auto flex-1 scrollbar-hide">
                <div className="px-3 py-4">
                    <div className="mb-6">
                        <p className="text-xs font-semibold text-[#9AA4B2] uppercase tracking-wider mb-4 px-2">Navigation</p>
                        <div className="space-y-1">
                            {/* Dashboard - For PRO/AGENCY users and expired trial users */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavLink
                                    to="/seller-central-checker-demo/dashboard"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 ${
                                            isActive
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive ? 'bg-white/20' : 'bg-[#E5484D]/10 group-hover:bg-[#E5484D]/15'
                                            }`}>
                                                <LayoutDashboard className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive ? 'text-white' : 'text-[#F2686C]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium flex-1">Dashboard</span>
                                            {isPremiumLocked && (
                                                <Lock className="w-3 h-3 text-amber-500" />
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            )}

                            {/* Amazon Copilot - AI Assistant */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavLink
                                    to="/seller-central-checker-demo/qmate"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 ${
                                            isActive
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive ? 'bg-white/20' : 'bg-[#E5484D]/10 group-hover:bg-[#E5484D]/15'
                                            }`}>
                                                <Bot className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive ? 'text-white' : 'text-[#F2686C]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium flex-1">Amazon Copilot</span>
                                            {isPremiumLocked && (
                                                <Lock className="w-3 h-3 text-amber-500" />
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            )}

                            {/* Your Products - For PRO/AGENCY users and expired trial users */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavLink
                                    to="/seller-central-checker-demo/your-products"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 ${
                                            isActive
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive ? 'bg-white/20' : 'bg-[#E5484D]/10 group-hover:bg-[#E5484D]/15'
                                            }`}>
                                                <Package className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive ? 'text-white' : 'text-[#F2686C]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium flex-1">Your Products</span>
                                            {isPremiumLocked && (
                                                <Lock className="w-3 h-3 text-amber-500" />
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            )}

                            {/* Account Issues - top-level link (Issues dropdown removed) */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavLink
                                    to="/seller-central-checker-demo/issues?tab=account"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs cursor-pointer transition-all duration-300 ${
                                            isIssuesPage && currentTab === 'account'
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive
                                                    ? 'bg-white/20' 
                                                    : 'bg-[#F79009]/10 group-hover:bg-[#F79009]/15'
                                            }`}>
                                                <BadgeAlert className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive
                                                        ? 'text-white' 
                                                        : 'text-[#FDB022]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium flex-1">Account Issues</span>
                                            {isPremiumLocked && (
                                                <Lock className="w-3 h-3 text-amber-500 mr-1" />
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            )}

                            {/* Sponsored Ads with Dropdown - For PRO/AGENCY users and expired trial users */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <div className="space-y-1">
                                <div
                                    className={`group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs cursor-pointer transition-all duration-300 ${
                                        isSponsoredAdsPage
                                            ? 'bb-nav-item is-active text-white'
                                            : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                    }`}
                                    onClick={handleSponsoredAdsClick}
                                >
                                    <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                        isSponsoredAdsPage 
                                            ? 'bg-white/20' 
                                            : 'bg-[#12B76A]/10 group-hover:bg-[#12B76A]/15'
                                    }`}>
                                        <LaptopMinimalCheck className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                            isSponsoredAdsPage 
                                                ? 'text-white' 
                                                : 'text-[#32D583]'
                                        }`}/>
                                    </div>
                                    <span className="font-medium flex-1">Sponsored Ads</span>
                                    {isPremiumLocked && (
                                        <Lock className="w-3 h-3 text-amber-500 mr-1" />
                                    )}
                                    <motion.div
                                        animate={{ rotate: sponsoredAdsDropdownOpen ? 90 : 0 }}
                                        transition={{ duration: 0.2, ease: "easeInOut" }}
                                    >
                                        <ChevronRight className="w-3 h-3 opacity-70"/>
                                    </motion.div>
                                </div>
                                
                                <AnimatePresence>
                                    {sponsoredAdsDropdownOpen && (
                                        <motion.div
                                            initial={{ opacity: 0, height: 0 }}
                                            animate={{ opacity: 1, height: "auto" }}
                                            exit={{ opacity: 0, height: 0 }}
                                            transition={{ 
                                                duration: 0.3, 
                                                ease: "easeInOut",
                                                opacity: { duration: 0.2 }
                                            }}
                                            className="ml-5 space-y-1 overflow-hidden"
                                        >
                                            <motion.div
                                                initial={{ y: -10, opacity: 0 }}
                                                animate={{ y: 0, opacity: 1 }}
                                                exit={{ y: -10, opacity: 0 }}
                                                transition={{ delay: 0.15, duration: 0.2 }}
                                            >
                                                <NavLink
                                                    to="/seller-central-checker-demo/ppc-dashboard"
                                                    className={({ isActive }) =>
                                                        `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                            isActive
                                                                ? 'bg-[#E5484D] text-white shadow-md shadow-blue-500/25'
                                                                : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                        }`
                                                    }
                                                >
                                                    <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                    Campaign Audit
                                                </NavLink>
                                            </motion.div>
                                            <motion.div
                                                initial={{ y: -10, opacity: 0 }}
                                                animate={{ y: 0, opacity: 1 }}
                                                exit={{ y: -10, opacity: 0 }}
                                                transition={{ delay: 0.175, duration: 0.2 }}
                                            >
                                                <NavLink
                                                    to="/seller-central-checker-demo/keyword-analysis"
                                                    className={({ isActive }) =>
                                                        `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                            isActive
                                                                ? 'bg-[#E5484D] text-white shadow-md shadow-blue-500/25'
                                                                : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                        }`
                                                    }
                                                >
                                                    <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                    Keyword Opportunities
                                                </NavLink>
                                            </motion.div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                            )}
                            
                            {/* Profitability Dashboard - For PRO/AGENCY users and expired trial users */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavLink
                                    to="/seller-central-checker-demo/profitibility-dashboard"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 ${
                                            isActive
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive ? 'bg-white/20' : 'bg-[#E5484D]/10 group-hover:bg-[#E5484D]/15'
                                            }`}>
                                                <ChartLine className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive ? 'text-white' : 'text-[#F2686C]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium flex-1">Profitability</span>
                                            {isPremiumLocked && (
                                                <Lock className="w-3 h-3 text-amber-500" />
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            )}

                            {/* Reimbursement Dashboard - For PRO/AGENCY users and expired trial users */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavLink
                                    to="/seller-central-checker-demo/reimbursement-dashboard"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 ${
                                            isActive
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive ? 'bg-white/20' : 'bg-[#12B76A]/10 group-hover:bg-[#12B76A]/15'
                                            }`}>
                                                <DollarSign className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive ? 'text-white' : 'text-[#32D583]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium flex-1">Reimbursement</span>
                                            {isPremiumLocked && (
                                                <Lock className="w-3 h-3 text-amber-500" />
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            )}

                            {/* Tasks - LITE users see it with lock icon and blurred page */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavLink
                                    to="/seller-central-checker-demo/tasks"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 ${
                                            isActive
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive ? 'bg-white/20' : 'bg-[#E5484D]/10 group-hover:bg-[#E5484D]/15'
                                            }`}>
                                                <ClipboardPlus className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive ? 'text-white' : 'text-[#F2686C]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium flex-1">Tasks</span>
                                            {isPremiumLocked && (
                                                <Lock className="w-3 h-3 text-amber-500" />
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            )}

                            {/* Ecommerce Calendar - Available for ALL users including LITE - HIDDEN */}
                            {false && (
                                <NavLink
                                    to="/seller-central-checker-demo/ecommerce-calendar"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 ${
                                            isActive
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive ? 'bg-white/20' : 'bg-[#E5484D]/10 group-hover:bg-[#E5484D]/15'
                                            }`}>
                                                <Calendar className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive ? 'text-white' : 'text-[#F2686C]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium">Ecommerce Calendar</span>
                                        </>
                                    )}
                                </NavLink>
                            )}

                        {/* Account History - For PRO/AGENCY users and expired trial users */}
                            {(!isLiteUser || isPremiumLocked) && (
                                <NavLink
                                    to="/seller-central-checker-demo/account-history"
                                    className={({ isActive }) =>
                                        `group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 ${
                                            isActive
                                                ? 'bb-nav-item is-active text-white'
                                                : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                        }`
                                    }
                                >
                                    {({ isActive }) => (
                                        <>
                                            <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                                isActive ? 'bg-white/20' : 'bg-[#F79009]/10 group-hover:bg-[#F79009]/15'
                                            }`}>
                                                <Clock8 className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                                    isActive ? 'text-white' : 'text-[#FDB022]'
                                                }`}/>
                                            </div>
                                            <span className="font-medium flex-1">Accounts History</span>
                                            {isPremiumLocked && (
                                                <Lock className="w-3 h-3 text-amber-500" />
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            )}
                        </div>
                    </div>

                    {/* Divider - Hidden for agency admin viewing client */}
                    {!isAgencyAdminViewingClient && (
                    <div className="h-px bg-gradient-to-r from-transparent via-[#2E3542] to-transparent my-6"></div>
                    )}

                    {/* Book Consultation Button - Hidden for agency admin viewing client */}
                    {!isAgencyAdminViewingClient && (
                    <div className="mb-4">
                        <NavLink
                            to="/seller-central-checker-demo/consultation"
                            className="group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs cursor-pointer transition-all duration-300 bg-[#F79009] text-white shadow-lg shadow-orange-500/25 hover:shadow-xl hover:shadow-orange-500/40 hover:scale-[1.02] hover:from-orange-500 hover:to-amber-600 transform"
                        >
                            <div className="p-1 rounded-lg transition-colors duration-300 bg-white/20 group-hover:bg-white/30">
                                <Calendar className="w-3.5 h-3.5 transition-colors duration-300 text-white"/>
                            </div>
                            <span className="font-semibold flex-1">Need Help?</span>
                            <div className="w-1.5 h-1.5 bg-yellow-300 rounded-full animate-pulse"></div>
                        </NavLink>
                    </div>
                    )}

                    {/* Settings Section - Hidden for agency admin viewing client */}
                    {!isAgencyAdminViewingClient && (
                    <div className="mb-6">
                        <p className="text-xs font-semibold text-[#9AA4B2] uppercase tracking-wider mb-4 px-2">Settings</p>
                        
                        {/* Settings with Dropdown */}
                        <div className="space-y-1">
                            <div
                                className={`group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs cursor-pointer transition-all duration-300 ${
                                    isSettingsPage
                                        ? 'bb-nav-item is-active text-white'
                                        : 'text-[#D5DAE1] hover:bg-[#151922] hover:shadow-md hover:shadow-gray-200/50 hover:text-[#F2686C] hover:scale-[1.01]'
                                }`}
                                onClick={handleSettingsClick}
                            >
                                <div className={`p-1 rounded-lg transition-colors duration-300 ${
                                    isSettingsPage ? 'bg-white/20' : 'bg-[#1B202A] group-hover:bg-[#242A35]'
                                }`}>
                                    <Settings className={`w-3.5 h-3.5 transition-colors duration-300 ${
                                        isSettingsPage ? 'text-white' : 'text-[#9AA4B2]'
                                    }`}/>
                                </div>
                                <span className="font-medium flex-1">Settings</span>
                                <motion.div
                                    animate={{ rotate: settingsDropdownOpen ? 90 : 0 }}
                                    transition={{ duration: 0.2, ease: "easeInOut" }}
                                >
                                    <ChevronRight className="w-3 h-3 opacity-70"/>
                                </motion.div>
                            </div>
                            
                            <AnimatePresence>
                                {settingsDropdownOpen && (
                                    <motion.div
                                        initial={{ opacity: 0, height: 0 }}
                                        animate={{ opacity: 1, height: "auto" }}
                                        exit={{ opacity: 0, height: 0 }}
                                        transition={{ 
                                            duration: 0.25, 
                                            ease: "easeInOut",
                                            opacity: { duration: 0.15 }
                                        }}
                                        className="ml-5 space-y-1 overflow-hidden"
                                    >
                                        <motion.div
                                            initial={{ y: -10, opacity: 0 }}
                                            animate={{ y: 0, opacity: 1 }}
                                            exit={{ y: -10, opacity: 0 }}
                                            transition={{ delay: 0.05, duration: 0.15 }}
                                        >
                                            <NavLink
                                                to="/seller-central-checker-demo/settings?tab=profile"
                                                className={() =>
                                                    `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                        isSettingsPage && currentSettingsTab === 'profile'
                                                            ? 'bg-[#E5484D] text-white shadow-md shadow-blue-500/25'
                                                            : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                    }`
                                                }
                                            >
                                                <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                User Profile
                                            </NavLink>
                                        </motion.div>
                                        
                                        {/* Account Integration - Only for PRO users (not AGENCY) */}
                                        {!isLiteUser && !isAgencyUser && (
                                            <motion.div
                                                initial={{ y: -10, opacity: 0 }}
                                                animate={{ y: 0, opacity: 1 }}
                                                exit={{ y: -10, opacity: 0 }}
                                                transition={{ delay: 0.08, duration: 0.15 }}
                                            >
                                                <NavLink
                                                    to="/seller-central-checker-demo/settings?tab=account-integration"
                                                    className={() =>
                                                        `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                            isSettingsPage && currentSettingsTab === 'account-integration'
                                                                ? 'bg-[#E5484D] text-white shadow-md shadow-blue-500/25'
                                                                : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                        }`
                                                    }
                                                >
                                                    <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                    Account Integration
                                                </NavLink>
                                            </motion.div>
                                        )}
                                        
                                        {/* Plans & Billing - Available for non-AGENCY users */}
                                        {/* {!isAgencyUser && (
                                            <motion.div
                                                initial={{ y: -10, opacity: 0 }}
                                                animate={{ y: 0, opacity: 1 }}
                                                exit={{ y: -10, opacity: 0 }}
                                                transition={{ delay: 0.11, duration: 0.15 }}
                                            >
                                                <NavLink
                                                    to="/seller-central-checker-demo/settings?tab=plans-billing"
                                                    className={() =>
                                                        `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                            isSettingsPage && currentSettingsTab === 'plans-billing'
                                                                ? 'bg-[#E5484D] text-white shadow-md shadow-blue-500/25'
                                                                : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                        }`
                                                    }
                                                >
                                                    <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                    Plans & Billing
                                                </NavLink>
                                            </motion.div>
                                        )} */}
                                        {/* Support - Available for non-AGENCY users */}
                                        {!isAgencyUser && (
                                            <motion.div
                                                initial={{ y: -10, opacity: 0 }}
                                                animate={{ y: 0, opacity: 1 }}
                                                exit={{ y: -10, opacity: 0 }}
                                                transition={{ delay: 0.14, duration: 0.15 }}
                                            >
                                                <NavLink
                                                    to="/seller-central-checker-demo/settings?tab=support"
                                                    className={() =>
                                                        `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                            isSettingsPage && currentSettingsTab === 'support'
                                                                ? 'bg-[#E5484D] text-white shadow-md shadow-blue-500/25'
                                                                : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                        }`
                                                    }
                                                >
                                                    <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                    Support
                                                </NavLink>
                                            </motion.div>
                                        )}

                                        {/* Plans & Billing - Available for all users */}
                                        <motion.div
                                            initial={{ y: -10, opacity: 0 }}
                                            animate={{ y: 0, opacity: 1 }}
                                            exit={{ y: -10, opacity: 0 }}
                                            transition={{ delay: 0.17, duration: 0.15 }}
                                        >
                                            <NavLink
                                                to="/seller-central-checker-demo/settings?tab=plans-billing"
                                                className={() =>
                                                    `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                        isSettingsPage && currentSettingsTab === 'plans-billing'
                                                            ? 'bg-[#E5484D] text-white shadow-md shadow-blue-500/25'
                                                            : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                    }`
                                                }
                                            >
                                                <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                Plans & Billing
                                            </NavLink>
                                        </motion.div>

                                        {/* Admin Section - Only for AGENCY users */}
                                        {isAgencyUser && (
                                            <>
                                                {/* Admin Section Divider */}
                                                <motion.div
                                                    initial={{ y: -10, opacity: 0 }}
                                                    animate={{ y: 0, opacity: 1 }}
                                                    exit={{ y: -10, opacity: 0 }}
                                                    transition={{ delay: 0.17, duration: 0.15 }}
                                                    className="my-2"
                                                >
                                                    <div className="flex items-center gap-2 px-3 py-1">
                                                        <div className="h-px bg-gradient-to-r from-[#E5484D]/25 to-purple-300 flex-1"></div>
                                                        <span className="text-[0.625rem] font-semibold text-[#F2686C] uppercase tracking-wider">Admin</span>
                                                        <div className="h-px bg-gradient-to-r from-purple-300 to-[#E5484D]/25 flex-1"></div>
                                                    </div>
                                                </motion.div>

                                                {/* Admin User Profile */}
                                                <motion.div
                                                    initial={{ y: -10, opacity: 0 }}
                                                    animate={{ y: 0, opacity: 1 }}
                                                    exit={{ y: -10, opacity: 0 }}
                                                    transition={{ delay: 0.20, duration: 0.15 }}
                                                >
                                                    <NavLink
                                                        to="/seller-central-checker-demo/settings?tab=admin-user-profile"
                                                        className={() =>
                                                            `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                                isSettingsPage && currentSettingsTab === 'admin-user-profile'
                                                                    ? 'bg-[#E5484D] text-white shadow-md shadow-purple-500/25'
                                                                    : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                            }`
                                                        }
                                                    >
                                                        <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                        Admin User Profile
                                                    </NavLink>
                                                </motion.div>



                                                {/* Admin Account Integration */}
                                                <motion.div
                                                    initial={{ y: -10, opacity: 0 }}
                                                    animate={{ y: 0, opacity: 1 }}
                                                    exit={{ y: -10, opacity: 0 }}
                                                    transition={{ delay: 0.24, duration: 0.15 }}
                                                >
                                                    <NavLink
                                                        to="/seller-central-checker-demo/settings?tab=admin-account-integration"
                                                        className={() =>
                                                            `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                                isSettingsPage && currentSettingsTab === 'admin-account-integration'
                                                                    ? 'bg-[#E5484D] text-white shadow-md shadow-purple-500/25'
                                                                    : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                            }`
                                                        }
                                                    >
                                                        <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                        Admin Integrations
                                                    </NavLink>
                                                </motion.div>

                                                {/* Admin Plans & Billing */}
                                                <motion.div
                                                    initial={{ y: -10, opacity: 0 }}
                                                    animate={{ y: 0, opacity: 1 }}
                                                    exit={{ y: -10, opacity: 0 }}
                                                    transition={{ delay: 0.26, duration: 0.15 }}
                                                >
                                                    <NavLink
                                                        to="/seller-central-checker-demo/settings?tab=admin-plans-billing"
                                                        className={() =>
                                                            `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                                isSettingsPage && currentSettingsTab === 'admin-plans-billing'
                                                                    ? 'bg-[#E5484D] text-white shadow-md shadow-purple-500/25'
                                                                    : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                            }`
                                                        }
                                                    >
                                                        <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                        Admin Billing
                                                    </NavLink>
                                                </motion.div>

                                                {/* Admin Support */}
                                                <motion.div
                                                    initial={{ y: -10, opacity: 0 }}
                                                    animate={{ y: 0, opacity: 1 }}
                                                    exit={{ y: -10, opacity: 0 }}
                                                    transition={{ delay: 0.28, duration: 0.15 }}
                                                >
                                                    <NavLink
                                                        to="/seller-central-checker-demo/settings?tab=admin-support"
                                                        className={() =>
                                                            `flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-300 ${
                                                                isSettingsPage && currentSettingsTab === 'admin-support'
                                                                    ? 'bg-[#E5484D] text-white shadow-md shadow-purple-500/25'
                                                                    : 'text-[#9AA4B2] hover:bg-[#151922] hover:shadow-sm hover:text-[#F2686C]'
                                                            }`
                                                        }
                                                    >
                                                        <div className="w-1 h-1 bg-current rounded-full opacity-60"></div>
                                                        Admin Support
                                                    </NavLink>
                                                </motion.div>
                                            </>
                                        )}
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>
                    </div>
                    )}
                </div>
            </div>

            {/* Logout Section - Hidden for agency admin viewing client */}
            {!isAgencyAdminViewingClient && (
            <div className="px-4 py-3 border-t border-[#2E3542]/50 bg-gradient-to-r from-[#1B202A]/50 to-white/50 flex-shrink-0">
                <button 
                    className='group flex items-center gap-2 px-3 py-2.5 rounded-xl font-medium text-xs transition-all duration-300 text-[#F2686C] hover:bg-[#E5484D]/10 hover:shadow-md hover:shadow-red-200/50 hover:scale-[1.01] w-full'
                    onClick={(e)=>logoutUser(e)}
                >
                    <div className="p-1 rounded-lg bg-[#E5484D]/10 group-hover:bg-[#E5484D]/15 transition-colors duration-300">
                        <LogOut className="w-3.5 h-3.5 text-[#F2686C] opacity-80" />
                    </div>
                    <span className="font-medium">Log Out</span>
                    {loader && <BeatLoader color="#DC3E42" size={6} />}
                </button>
            </div>
            )}
        </aside>
        </>
    );
};

export default LeftNavSection;
