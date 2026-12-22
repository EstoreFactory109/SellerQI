import React, { useEffect, useState, useCallback, useRef } from "react";
import { useSelector, useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
  Lock,
  LayoutDashboard,
  Mail,
  CheckCircle2,
  ArrowRight,
  AlertCircle,
  TrendingUp,
  DollarSign,
  Receipt,
  Search,
  Unlock,
  Loader2,
  LogOut,
} from "lucide-react";
import axiosInstance from "../../config/axios.config.js";
import { isEsfLoginEnabled, esfServicesUrl } from "../../utils/esfSession.js";
import { coordinatedAuthCheck, clearAuthCache } from "../../utils/authCoordinator.js";
import { loginSuccess, logout } from "../../redux/slices/authSlice.js";
import OnboardingShell from "../../Components/Onboarding/OnboardingShell.jsx";
import { COLORS } from "../../Components/Shared/index.js";
import { fetchChecklist } from "../../utils/multiMarketplaceOnboarding.js";
import { countryFlag, countryName } from "../../utils/amazonMarketplaces.js";

// Matches the onboarding shell's inset panel shade.
const PANEL_BG = '#151922';

// The real product surfaces the audit fills in, shown while the scan runs so the
// wait has some context. Icons only — no decorative fake charts.
const INNER_PAGES = [
  { title: "Dashboard", desc: "Sales, trends and account health at a glance", icon: LayoutDashboard },
  { title: "Issues", desc: "Catalog, listing and policy issues", icon: AlertCircle },
  { title: "Keywords", desc: "Keyword research for listings and PPC", icon: Search },
  { title: "Sponsored Ads", desc: "Campaign audit and wasted spend", icon: TrendingUp },
  { title: "Profitability", desc: "Margins, COGS and net profit", icon: DollarSign },
  { title: "Reimbursement", desc: "FBA claims and recovery", icon: Receipt },
];

// Polling interval in milliseconds (15 minutes)
const POLLING_INTERVAL = 15 * 60 * 1000;

// Multi-marketplace onboarding: each marketplace's own progress, refreshed every minute until all
// are ready. Only shown when the seller onboarded through the new flow.
const MARKETPLACE_POLLING_INTERVAL = 60 * 1000;
const MARKETPLACE_STATUS = {
  ready: { label: 'Ready', color: COLORS.good },
  preparing: { label: 'Preparing…', color: '#F2686C' },
  queued: { label: 'Queued', color: COLORS.textSecondary },
  failed: { label: 'Needs a retry', color: COLORS.watch },
  not_started: { label: 'Not started', color: COLORS.textMuted },
  unknown: { label: 'Checking…', color: COLORS.textMuted },
};

const AnalysingAccount = () => {
  const user = useSelector((state) => state.Auth?.user);
  const navigate = useNavigate();
  const dispatch = useDispatch();
  
  // State for authentication
  const [isAuthChecking, setIsAuthChecking] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  
  // State for analysis status
  const [analysisComplete, setAnalysisComplete] = useState(false);
  const [isChecking, setIsChecking] = useState(true);
  const pollingIntervalRef = useRef(null);
  const hasCheckedAuthRef = useRef(false);
  const [marketplaces, setMarketplaces] = useState([]);

  // Check authentication on mount
  useEffect(() => {
    // Prevent multiple auth checks
    if (hasCheckedAuthRef.current) return;
    hasCheckedAuthRef.current = true;

    // No redirect on the isAdminAuth flag alone: an old admin login leaves it in localStorage, and a seller signed in
    // through eStore Factory was sent to /manage-accounts, a blank page. The server decides below; an admin has no seller
    // session, so they go to '/', whose guard (LoginPageGuard) asks /app/session and opens the admin portal.

    const checkAuth = async () => {
      try {
        const result = await coordinatedAuthCheck();
        
        if (result.isAuthenticated && result.user) {
          // Check if user is a super admin - redirect to manage-accounts
          const isSuperAdmin = result.user?.accessType === 'superAdmin';
          if (isSuperAdmin) {
            // Store accessType for future redirects
            localStorage.setItem('userAccessType', 'superAdmin');
            navigate('/manage-accounts', { replace: true });
            return;
          }
          
          setIsAuthenticated(true);
          // Update Redux state with user data
          dispatch(loginSuccess(result.user));
          localStorage.setItem('isAuth', 'true');
        } else {
          // Not authenticated, redirect to login
          localStorage.removeItem('isAuth');
          navigate('/', { replace: true });
        }
      } catch (error) {
        console.error('Auth check failed:', error);
        localStorage.removeItem('isAuth');
        navigate('/', { replace: true });
      } finally {
        setIsAuthChecking(false);
      }
    };

    checkAuth();
  }, [dispatch, navigate]);

  const firstName = user?.firstName || "there";
  const welcomeName = firstName !== "there" ? firstName : "there";

  // Dashboard is unlocked only when analysis is complete (no package check)
  const canAccessDashboard = analysisComplete;

  // Function to check analysis status
  const checkAnalysisStatus = useCallback(async () => {
    try {
      const response = await axiosInstance.get('/app/check-first-analysis-status');
      // Common login on: eStore Factory's services page is the analysis page. Done → the dashboard; not yet → there.
      if (isEsfLoginEnabled()) {
        if (response.data?.data?.firstAnalysisDone) navigate('/seller-central-checker/dashboard', { replace: true });
        else window.location.replace(esfServicesUrl());
        return;
      }
      if (response.data?.data?.firstAnalysisDone) {
        setAnalysisComplete(true);
        // Clear the polling interval once analysis is complete
        if (pollingIntervalRef.current) {
          clearInterval(pollingIntervalRef.current);
          pollingIntervalRef.current = null;
        }
      }
    } catch (error) {
      console.error('Error checking analysis status:', error);
      // eStore Factory's services page keeps checking by itself.
      if (isEsfLoginEnabled()) { window.location.replace(esfServicesUrl()); return; }
      // Don't stop polling on error, just log it
    } finally {
      setIsChecking(false);
    }
  }, [navigate]);

  // Check analysis status on mount and set up polling (only after authentication is confirmed)
  useEffect(() => {
    if (!isAuthenticated || isAuthChecking) return;

    // Initial check
    checkAnalysisStatus();

    // Set up polling every 15 minutes
    pollingIntervalRef.current = setInterval(() => {
      checkAnalysisStatus();
    }, POLLING_INTERVAL);

    // Cleanup on unmount
    return () => {
      if (pollingIntervalRef.current) {
        clearInterval(pollingIntervalRef.current);
      }
    };
  }, [checkAnalysisStatus, isAuthenticated, isAuthChecking]);

  // Per-marketplace progress (multi-marketplace onboarding only).
  useEffect(() => {
    if (!isAuthenticated || isAuthChecking || isEsfLoginEnabled()) return undefined;
    let timer = null;
    let cancelled = false;
    const refresh = async () => {
      try {
        const checklist = await fetchChecklist();
        if (cancelled || !checklist?.enabled) return;
        const list = checklist.marketplaces || [];
        setMarketplaces(list);
        if (list.length && list.every((m) => m.fetch?.status === 'ready')) return;
      } catch {
        // Keep the last list; try again on the next tick.
      }
      if (!cancelled) timer = setTimeout(refresh, MARKETPLACE_POLLING_INTERVAL);
    };
    refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [isAuthenticated, isAuthChecking]);

  // Handle dashboard navigation when analysis is complete
  const handleGoToDashboard = () => {
    navigate('/seller-central-checker/dashboard');
  };

  const handleLogout = async () => {
    try {
      await axiosInstance.get('/app/logout', { withCredentials: true });
    } catch (error) {
      console.error('Logout API:', error?.response?.status || error?.message);
    }
    clearAuthCache();
    localStorage.removeItem('isAuth');
    dispatch(logout());
    navigate('/', { replace: true });
  };

  // Show loading state while checking authentication (and, with the common login on, while handing over)
  if (isAuthChecking || isEsfLoginEnabled()) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center" style={{ background: COLORS.bgBase }}>
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="w-8 h-8 animate-spin" style={{ color: COLORS.accent }} />
          <p style={{ fontSize: '0.875rem', color: COLORS.textSecondary }}>Verifying authentication...</p>
        </div>
      </div>
    );
  }

  // Don't render anything if not authenticated (will redirect)
  if (!isAuthenticated) {
    return null;
  }

  return (
    <OnboardingShell currentStep={4} doneSteps={[1, 2, 3]} maxWidth="700px">
      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
        {/* Status pill */}
        <div
          className="inline-flex items-center gap-2"
          style={{
            padding: '4.5px 9.9px',
            borderRadius: 999,
            background: analysisComplete ? 'rgba(18, 183, 106,.12)' : 'rgba(229, 72, 77,.12)',
            color: analysisComplete ? COLORS.good : '#F2686C',
            fontSize: '0.75rem',
            fontWeight: 600,
            marginBottom: 14.4,
          }}
        >
          {analysisComplete ? '✓ Setup complete' : 'Step 4 of 4 · Almost there'}
        </div>

        <h1 style={{ margin: '0 0 7.2px', fontSize: '1.6875rem', lineHeight: '30.6px', fontWeight: 600, letterSpacing: '-0.025em', color: COLORS.textPrimary }}>
          {analysisComplete ? `You're all set, ${welcomeName}` : 'Auditing your account'}
        </h1>
        <p style={{ margin: '0 0 21.6px', fontSize: '0.875rem', lineHeight: '19.8px', color: COLORS.textSecondary, maxWidth: '62ch' }}>
          {analysisComplete
            ? 'Your first audit has finished and your dashboard is unlocked. Everything below is now populated with your own data.'
            : "We're pulling your catalog, orders, fees and ad data from Amazon and checking it for issues. You can close this tab — we'll email you the moment it's ready."}
        </p>

        {/* Scan status card */}
        <div style={{ border: `1px solid ${analysisComplete ? 'rgba(18, 183, 106,.25)' : COLORS.border}`, borderRadius: 10, background: COLORS.surface, padding: '19.8px 21.6px', marginBottom: 16.2 }}>
          {analysisComplete ? (
            <div className="flex items-center gap-3.5">
              <div
                className="flex-none flex items-center justify-center"
                style={{ width: 38, height: 38, borderRadius: 10, background: 'rgba(18, 183, 106,.14)' }}
              >
                <CheckCircle2 className="w-5 h-5" style={{ color: COLORS.good }} />
              </div>
              <div className="flex-1 min-w-0">
                <div style={{ fontSize: '0.9375rem', fontWeight: 600, color: COLORS.textPrimary }}>First audit complete</div>
                <div style={{ fontSize: '0.8125rem', color: COLORS.textSecondary, marginTop: 2 }}>
                  Your dashboard is unlocked and refreshes on its own from here.
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3.5" style={{ marginBottom: 16.2 }}>
                <div
                  className="flex-none animate-spin"
                  style={{ width: 26, height: 26, borderRadius: '50%', border: `3px solid ${COLORS.surfaceElevated}`, borderTopColor: COLORS.accent }}
                />
                <div className="flex-1 min-w-0">
                  <div style={{ fontSize: '0.9375rem', fontWeight: 600, color: COLORS.textPrimary }}>
                    {isChecking ? 'Checking status…' : 'Scan in progress'}
                  </div>
                  <div style={{ fontSize: '0.8125rem', color: COLORS.textSecondary, marginTop: 2 }}>
                    A first full audit can take up to 24 hours on a large catalog.
                  </div>
                </div>
              </div>

              {/* Indeterminate bar — the backend reports completion as a boolean, not a
                  percentage, so we deliberately don't show a fake progress figure. */}
              <div style={{ height: 6, borderRadius: 3.6, background: COLORS.surfaceElevated, overflow: 'hidden' }}>
                <motion.div
                  style={{ height: '100%', width: '38%', borderRadius: 3.6, background: COLORS.accent }}
                  animate={{ x: ['-100%', '340%'] }}
                  transition={{ duration: 1.9, repeat: Infinity, ease: 'easeInOut' }}
                />
              </div>
            </>
          )}
        </div>

        {marketplaces.length > 1 && (
          <div style={{ border: `1px solid ${COLORS.border}`, borderRadius: 10, background: COLORS.surface, padding: '14.4px 16.2px', marginBottom: 16.2 }}>
            <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: COLORS.textPrimary, marginBottom: 9 }}>Your marketplaces</div>
            <div className="flex flex-col" style={{ gap: 5.4 }}>
              {marketplaces.map((m) => {
                const status = MARKETPLACE_STATUS[m.fetch?.status] || MARKETPLACE_STATUS.not_started;
                return (
                  <div key={`${m.country}-${m.region}`} className="flex items-center gap-2.5" style={{ padding: '7.2px 9.9px', borderRadius: 7.2, background: PANEL_BG, fontSize: '0.8125rem' }}>
                    <span style={{ fontSize: '1rem' }}>{countryFlag(m.country)}</span>
                    <span style={{ color: COLORS.textPrimary }}>{countryName(m.country)}</span>
                    {m.primary && <span style={{ fontSize: '0.6875rem', color: '#F2686C' }}>Main</span>}
                    <span className="flex-1" />
                    <span style={{ fontSize: '0.75rem', fontWeight: 600, color: status.color }}>{status.label}</span>
                  </div>
                );
              })}
            </div>
            <div style={{ fontSize: '0.75rem', color: COLORS.textMuted, marginTop: 9 }}>
              Your main marketplace is prepared first. The others follow and appear in the marketplace switcher when ready.
            </div>
          </div>
        )}

        {/* Primary action */}
        <div className="flex items-center gap-3 flex-wrap" style={{ marginBottom: 12.6 }}>
          {canAccessDashboard ? (
            <button
              onClick={handleGoToDashboard}
              className="inline-flex items-center gap-2 transition-colors"
              style={{ padding: '12.6px 21.6px', border: 0, borderRadius: 10, background: COLORS.accent, color: '#fff', fontSize: '0.9375rem', fontWeight: 600, cursor: 'pointer' }}
              title="Go to your dashboard"
            >
              <Unlock className="w-4 h-4" />
              Open my dashboard
              <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <>
              <span
                className="inline-flex items-center gap-2 select-none"
                style={{ padding: '12.6px 21.6px', borderRadius: 10, background: COLORS.surfaceElevated, color: COLORS.textMuted, fontSize: '0.9375rem', fontWeight: 600, cursor: 'not-allowed' }}
                title="Unlocks when your analysis is ready"
              >
                <Lock className="w-4 h-4" />
                Open my dashboard
              </span>
              <span style={{ fontSize: '0.75rem', color: COLORS.textMuted }}>Unlocks as soon as the first audit lands</span>
            </>
          )}
        </div>

        {/* Email reassurance */}
        <div
          className="flex items-center gap-3"
          style={{ padding: '12.6px 14.4px', border: `1px solid ${COLORS.border}`, borderRadius: 10, background: PANEL_BG, marginBottom: 23.4 }}
        >
          <Mail className="w-4 h-4 flex-shrink-0" style={{ color: COLORS.good }} />
          <p style={{ margin: 0, fontSize: '0.8125rem', color: COLORS.textSecondary }}>
            {analysisComplete
              ? 'We emailed you a copy of the summary too.'
              : "You can safely close this tab — we'll email you when the audit is done."}
          </p>
        </div>

        {/* What the audit fills in */}
        <div style={{ marginBottom: 23.4 }}>
          <h2 style={{ margin: '0 0 10.8px', fontSize: '0.875rem', fontWeight: 600, color: COLORS.textPrimary }}>
            {analysisComplete ? "What's waiting for you" : "What we're filling in"}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2" style={{ gap: 9 }}>
            {INNER_PAGES.map((page) => (
              <div
                key={page.title}
                className="flex items-start gap-3"
                style={{ border: `1px solid ${COLORS.border}`, borderRadius: 10, background: COLORS.surface, padding: '11.7px 13.5px' }}
              >
                <page.icon className="w-4 h-4 flex-shrink-0" style={{ color: COLORS.textMuted, marginTop: 2 }} />
                <div className="min-w-0">
                  <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: COLORS.textPrimary }}>{page.title}</div>
                  <div style={{ fontSize: '0.75rem', lineHeight: '15.3px', color: COLORS.textMuted, marginTop: 2 }}>{page.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Help + log out */}
        <div
          className="flex items-center justify-between gap-3 flex-wrap"
          style={{ paddingTop: 18, borderTop: `1px solid ${COLORS.border}` }}
        >
          <p style={{ margin: 0, fontSize: '0.8125rem', color: COLORS.textMuted }}>
            Need a hand? Visit our{' '}
            <a href="https://www.sellerqi.com" target="_blank" rel="noopener noreferrer" style={{ color: '#F2686C' }}>
              help center
            </a>
            {' '}or reach support from Settings.
          </p>
          <button
            type="button"
            onClick={handleLogout}
            className="bb-btn-gray inline-flex items-center gap-2"
            style={{ padding: '8.1px 12.6px', borderRadius: 7.2, fontSize: '0.8125rem', cursor: 'pointer' }}
          >
            <LogOut className="w-3.5 h-3.5" />
            Log out
          </button>
        </div>
      </motion.div>
    </OnboardingShell>
  );
};

export default AnalysingAccount;
