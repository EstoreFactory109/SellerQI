import React, { useState, useMemo, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Search, Globe, User, Check, Store } from 'lucide-react';
import { useSearchParams, useLocation } from 'react-router-dom';
import axios from 'axios';
import axiosInstance from '../../../config/axios.config.js';
import { loadAdsProfiles } from '../../../utils/adsProfiles.js';
import { TablePagination } from '../../../Components/Shared/index.js';


const BASE_URIS = {
  'NA': 'https://advertising-api.amazon.com',
  'EU': 'https://advertising-api-eu.amazon.com',
  'FE': 'https://advertising-api-fe.amazon.com'
};

const FLAG_MAP = {
  'US': '\u{1F1FA}\u{1F1F8}', 'United States': '\u{1F1FA}\u{1F1F8}',
  'CA': '\u{1F1E8}\u{1F1E6}', 'Canada': '\u{1F1E8}\u{1F1E6}',
  'GB': '\u{1F1EC}\u{1F1E7}', 'UK': '\u{1F1EC}\u{1F1E7}', 'United Kingdom': '\u{1F1EC}\u{1F1E7}',
  'DE': '\u{1F1E9}\u{1F1EA}', 'Germany': '\u{1F1E9}\u{1F1EA}',
  'FR': '\u{1F1EB}\u{1F1F7}', 'France': '\u{1F1EB}\u{1F1F7}',
  'IT': '\u{1F1EE}\u{1F1F9}', 'Italy': '\u{1F1EE}\u{1F1F9}',
  'ES': '\u{1F1EA}\u{1F1F8}', 'Spain': '\u{1F1EA}\u{1F1F8}',
  'JP': '\u{1F1EF}\u{1F1F5}', 'Japan': '\u{1F1EF}\u{1F1F5}',
  'AU': '\u{1F1E6}\u{1F1FA}', 'Australia': '\u{1F1E6}\u{1F1FA}',
  'IN': '\u{1F1EE}\u{1F1F3}', 'India': '\u{1F1EE}\u{1F1F3}',
  'BR': '\u{1F1E7}\u{1F1F7}', 'Brazil': '\u{1F1E7}\u{1F1F7}',
  'MX': '\u{1F1F2}\u{1F1FD}', 'Mexico': '\u{1F1F2}\u{1F1FD}',
  'NL': '\u{1F1F3}\u{1F1F1}', 'Netherlands': '\u{1F1F3}\u{1F1F1}',
  'SE': '\u{1F1F8}\u{1F1EA}', 'Sweden': '\u{1F1F8}\u{1F1EA}',
  'PL': '\u{1F1F5}\u{1F1F1}', 'Poland': '\u{1F1F5}\u{1F1F1}',
};

const getCountryFlag = (country) => FLAG_MAP[country] || '\u{1F30D}';

// `analysingPath` lets other portals (e.g. the ESF staff portal) reuse this
// screen and return to their own "analysing account" page.
const AgencyProfileIDSelectionPage = ({ analysingPath = '/agency-analysing-account' }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [searchParams] = useSearchParams();
  const [profileId, setProfileId] = useState('');
  const [selectedProfile, setSelectedProfile] = useState(null);
  const [currencyCode, setCurrencyCode] = useState('');
  const [profileData, setProfileData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [dataLoading, setDataLoading] = useState(true);
  // Why the list is empty: 'none', 'reconnect', or 'unavailable' (Amazon failed for now).
  const [loadError, setLoadError] = useState(null);
  const [loadErrorMessage, setLoadErrorMessage] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [analysisStarted, setAnalysisStarted] = useState(false);
  const [waitingForAnalysis, setWaitingForAnalysis] = useState(false);

  const location = useLocation();
  const pollingRef = useRef(null);
  const timeoutRef = useRef(null);

  const prefetchedProfileData = location.state?.profileData;
  const region = searchParams.get('region') || 'NA';

  // ── Fetch profile data ───────────────────────────────────────────────────────
  // Choose the client's own profile when it is the only one in this marketplace (one click).
  const preselectOwn = (profiles) => {
    const own = profiles.filter((p) => p.matchesSeller);
    if (own.length === 1) {
      setSelectedProfile(own[0]);
      setProfileId(own[0].profileId);
      setCurrencyCode(own[0].currency);
    }
  };

  useEffect(() => {
    let cancelled = false;

    if (reloadKey === 0 && Array.isArray(prefetchedProfileData) && prefetchedProfileData.length > 0) {
      setProfileData(prefetchedProfileData);
      preselectOwn(prefetchedProfileData);
      setLoadError(null);
      setDataLoading(false);
      return undefined;
    }

    setDataLoading(true);
    setLoadError(null);
    setLoadAttempt(1);
    const start = setTimeout(async () => {
      const result = await loadAdsProfiles({
        onAttempt: (attempt) => { if (!cancelled) setLoadAttempt(attempt); },
        isCancelled: () => cancelled,
      });
      if (cancelled) return;
      if (result.profiles) {
        setProfileData(result.profiles);
        preselectOwn(result.profiles);
      } else {
        setProfileData([]);
        setLoadError(result.error);
        setLoadErrorMessage(result.message || '');
      }
      setDataLoading(false);
    }, 300);
    return () => { cancelled = true; clearTimeout(start); };
  }, [prefetchedProfileData, reloadKey]);

  // ── Wait for integration job to start ────────────────────────────────────────
  const waitForJobToStart = async (jobId) => {
    return new Promise((resolve) => {
      const maxWaitTime = 30000;
      const pollInterval = 2000;
      const startTime = Date.now();

      const checkStatus = async () => {
        try {
          const statusResponse = await axiosInstance.get(`/api/integration/status/${jobId}`);
          const status = statusResponse.data.data.status?.toLowerCase();

          if (['active', 'running', 'completed', 'failed'].includes(status) || Date.now() - startTime >= maxWaitTime) {
            if (pollingRef.current) { clearInterval(pollingRef.current); pollingRef.current = null; }
            if (timeoutRef.current) { clearTimeout(timeoutRef.current); timeoutRef.current = null; }
            resolve(true);
            return;
          }
        } catch {
          if (pollingRef.current) { clearInterval(pollingRef.current); pollingRef.current = null; }
          if (timeoutRef.current) { clearTimeout(timeoutRef.current); timeoutRef.current = null; }
          resolve(true);
        }
      };

      pollingRef.current = setInterval(checkStatus, pollInterval);
      checkStatus();
      timeoutRef.current = setTimeout(() => {
        if (pollingRef.current) { clearInterval(pollingRef.current); pollingRef.current = null; }
        resolve(true);
      }, maxWaitTime);
    });
  };

  useEffect(() => {
    return () => {
      if (pollingRef.current) { clearInterval(pollingRef.current); pollingRef.current = null; }
      if (timeoutRef.current) { clearTimeout(timeoutRef.current); timeoutRef.current = null; }
    };
  }, []);

  // ── Save profile + trigger integration + redirect ────────────────────────────
  const saveProfileId = async (pid, currency) => {
    setLoading(true);
    try {
      const response = await axios.post(
        `${import.meta.env.VITE_BASE_URI}/app/profile/saveProfileId`,
        { profileId: pid, currencyCode: currency },
        { withCredentials: true }
      );

      if (response.status === 200) {
        alert('Profile ID saved successfully');
        setSelectedProfile(null);
        setProfileId('');
        setCurrencyCode('');

        setWaitingForAnalysis(true);
        try {
          const activeResponse = await axiosInstance.get('/api/integration/active');
          let jobId = null;

          if (activeResponse.status === 200 && activeResponse.data.data.hasActiveJob) {
            const existingStatus = activeResponse.data.data.status?.toLowerCase();
            if (['active', 'running', 'waiting', 'delayed'].includes(existingStatus)) {
              console.log('[AgencyProfileID] Job already in progress');
              setWaitingForAnalysis(false);
              window.location.href = analysingPath;
              return;
            }
          }

          const triggerResponse = await axiosInstance.post('/api/integration/trigger');
          if (triggerResponse.status === 202 || triggerResponse.status === 200) {
            jobId = triggerResponse.data.data.jobId;
            console.log('[AgencyProfileID] Integration triggered, jobId:', jobId);
          }

          if (jobId) {
            await waitForJobToStart(jobId);
            setAnalysisStarted(true);
            console.log('[AgencyProfileID] Analysis started, redirecting to manage-agency-users');
          }
        } catch (integrationError) {
          console.warn('[AgencyProfileID] Integration trigger failed (non-blocking):', integrationError.message);
        }

        setWaitingForAnalysis(false);
        window.location.href = analysingPath;
      }
    } catch (error) {
      console.error('Error saving profile ID:', error);
      alert('Failed to save profile ID. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // ── Handlers ─────────────────────────────────────────────────────────────────
  const handleProfileSelect = (profile) => {
    setSelectedProfile(profile);
    setProfileId(String(profile.profileId || ''));
    setCurrencyCode(String(profile.currency || ''));
  };

  const handleConfirm = () => {
    if (profileId) saveProfileId(profileId, currencyCode);
  };

  // ── Filtering + pagination ───────────────────────────────────────────────────
  const filteredProfiles = useMemo(() => {
    if (!searchQuery.trim()) return profileData;
    const query = searchQuery.toLowerCase();
    return profileData.filter(p =>
      String(p.profileId || '').toLowerCase().includes(query) ||
      String(p.name || '').toLowerCase().includes(query) ||
      String(p.country || '').toLowerCase().includes(query)
    );
  }, [searchQuery, profileData]);

  const paginatedProfiles = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredProfiles.slice(start, start + pageSize);
  }, [currentPage, pageSize, filteredProfiles]);

  useEffect(() => { setCurrentPage(1); }, [searchQuery]);

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-[#0E1116] w-full p-6 overflow-y-auto">
      <style>{'.bb-table tbody tr[data-selected] > td, .bb-table tbody tr[data-selected]:hover > td { background: rgba(229, 72, 77, 0.10); }'}</style>
      <div className="max-w-[1600px] mx-auto">
        {dataLoading ? (
          <div className="flex items-center justify-center min-h-[60vh]">
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col items-center gap-4">
              <div className="w-12 h-12 border-4 border-[#E5484D]/20 border-t-[#E5484D] rounded-full animate-spin"></div>
              <div className="text-center">
                <h3 className="text-[1rem] font-bold text-[#F8FAFC] mb-2">Loading Profile Data</h3>
                <p className="text-[0.875rem] text-[#9AA4B2]">
                  {loadAttempt > 1
                    ? `Amazon is taking longer than usual — still loading (attempt ${loadAttempt} of 4)…`
                    : 'Please wait while we fetch your profile information...'}
                </p>
              </div>
            </motion.div>
          </div>
        ) : (
          <>
            {/* Header */}
            <motion.div initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="mb-8">
              <div className="flex items-center gap-3 mb-2">
                <User className="w-5 h-5 text-[#F2686C]" />
                <div>
                  <h1 className="text-[1.0563rem] font-bold text-[#F8FAFC] m-0">Profile ID Selection</h1>
                  <p className="text-[0.7719rem] text-[#9AA4B2] mt-1 mb-0">Select your Amazon marketplace profile ID and country</p>
                </div>
              </div>
            </motion.div>

            {/* Waiting banner */}
            {waitingForAnalysis && (
              <motion.div initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }}
                className="mb-6 bg-[#F5A524]/10 border border-[#F5A524]/40 rounded-lg p-4">
                <div className="flex items-center gap-3">
                  <motion.div className="w-5 h-5 border-2 border-[#F5A524] border-t-transparent rounded-full flex-shrink-0"
                    animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }} />
                  <div className="flex-1">
                    <h3 className="text-[0.875rem] font-semibold text-[#F5A524] mb-1">Starting Analysis...</h3>
                    <p className="text-[0.8125rem] text-[#F5A524]">Please wait while we start the account analysis. You will be redirected shortly.</p>
                  </div>
                </div>
              </motion.div>
            )}

            {/* Analysis started banner */}
            {analysisStarted && !waitingForAnalysis && (
              <motion.div initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }}
                className="mb-6 bg-[#E5484D]/10 border border-[#E5484D]/40 rounded-lg p-4">
                <div className="flex items-center gap-3">
                  <motion.div className="w-5 h-5 border-2 border-[#F2686C] border-t-transparent rounded-full flex-shrink-0"
                    animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }} />
                  <div className="flex-1">
                    <h3 className="text-[0.875rem] font-semibold text-[#F2686C] mb-1">Analysis Started</h3>
                    <p className="text-[0.8125rem] text-[#F2686C]">Account analysis is running in the background. Redirecting...</p>
                  </div>
                </div>
              </motion.div>
            )}

            {/* Search + stats */}
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.05 }}
              className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] p-4 mb-6">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="relative flex-1 max-w-md">
                  <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-[#9AA4B2]" />
                  <input type="text" placeholder="Search by name, profile ID, or country..."
                    className="pl-9 pr-3 py-2 border border-[#2E3542] bg-[#0E1116] text-[#F8FAFC] rounded-lg text-[0.8125rem] focus:outline-none focus:border-[#E5484D] w-full transition-colors placeholder-[#6F7887]"
                    value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
                </div>
                <div className="flex items-center gap-6">
                  <div className="text-center">
                    <div className="text-[0.7813rem] text-[#9AA4B2]">Total Profiles</div>
                    <div className="text-[1.25rem] font-bold text-[#F8FAFC]">{profileData.length}</div>
                  </div>
                  <div className="w-px h-12 bg-[#2E3542]"></div>
                  <div className="text-center">
                    <div className="text-[0.7813rem] text-[#9AA4B2]">Filtered Results</div>
                    <div className="text-[1.25rem] font-bold text-[#F2686C]">{filteredProfiles.length}</div>
                  </div>
                </div>
              </div>
            </motion.div>

            {/* Empty state */}
            {profileData.length === 0 ? (
              <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.1 }}
                className="bg-[#151922] rounded-[0.6906rem] border border-dashed border-[#3A4352] p-8 text-center">
                <User className="w-8 h-8 text-[#9AA4B2] mx-auto mb-4" />
                <h3 className="text-[1.0563rem] font-bold text-[#F8FAFC] mb-2">
                  {loadError === 'unavailable'
                    ? 'Couldn\u2019t load the profiles from Amazon'
                    : loadError === 'reconnect' ? 'Reconnect Amazon Ads' : 'No Profiles Found'}
                </h3>
                <p className="text-[0.7719rem] text-[#9AA4B2] mb-4">
                  {loadError === 'unavailable'
                    ? 'Amazon is slow to respond right now — this happens most with logins that hold many profiles. The profiles are still there: please try again in a moment.'
                    : loadError === 'reconnect'
                      ? (loadErrorMessage || 'Amazon Ads did not accept this connection. Please reconnect Amazon Ads.')
                      : 'Amazon returned no advertising profiles for this login and marketplace.'}
                </p>
                <button onClick={() => setReloadKey((k) => k + 1)}
                  className="px-6 py-2 bg-[#E5484D] text-white rounded-lg hover:bg-[#DC3E42] transition-colors duration-200 font-semibold">
                  {loadError === 'unavailable' ? 'Try again' : 'Retry'}
                </button>
              </motion.div>
            ) : (
              <>
                {/* Table */}
                <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.1 }}
                  className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] overflow-hidden">
                  <div className="overflow-x-auto px-4 pt-4">
                    <table className="bb-table min-w-full w-full">
                      <thead>
                        <tr>
                          <th className="text-left">Brand Name</th>
                          <th className="text-left">Profile ID</th>
                          <th className="text-left">Country</th>
                          <th className="text-center">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        <AnimatePresence>
                          {paginatedProfiles.map((profile, index) => (
                            <motion.tr key={profile.id}
                              initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }}
                              transition={{ duration: 0.3, delay: index * 0.05 }}
                              className="transition-colors duration-200 cursor-pointer"
                              data-selected={selectedProfile?.id === profile.id ? 'true' : undefined}
                              onClick={() => handleProfileSelect(profile)}>
                              <td>
                                <div className="flex items-center gap-2">
                                  <Store className="w-4 h-4 text-[#9AA4B2] flex-shrink-0" />
                                  <span className="text-[0.875rem] font-semibold text-[#F8FAFC]">{String(profile.name || 'N/A')}</span>
                                  {profile.matchesSeller && (
                                    <span
                                      title="This profile belongs to this client's Seller Central account in this marketplace."
                                      className="ml-2 rounded px-1.5 py-px text-[0.625rem] font-bold uppercase tracking-wide"
                                      style={{ background: 'rgba(18, 183, 106,.16)', color: '#12B76A' }}
                                    >
                                      Matches account
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>
                                <div className="flex items-center gap-3">
                                  <Globe className="w-4 h-4 text-[#9AA4B2] flex-shrink-0" />
                                  <div>
                                    <p className="text-[0.8125rem] font-medium text-[#F8FAFC] font-mono m-0">{String(profile.profileId || 'N/A')}</p>
                                    <p className="text-[0.75rem] text-[#9AA4B2] m-0">ID: {String(profile.id || 'N/A')}</p>
                                  </div>
                                </div>
                              </td>
                              <td>
                                <div className="flex items-center gap-2">
                                  <span className="text-lg">{getCountryFlag(String(profile.country || ''))}</span>
                                  <span className="text-[0.875rem] text-[#D5DAE1]">{String(profile.country || 'N/A')}</span>
                                </div>
                              </td>
                              <td className="text-center">
                                <button onClick={(e) => { e.stopPropagation(); handleProfileSelect(profile); }}
                                  className={`px-4 py-2 rounded-lg text-[0.8125rem] font-semibold ${selectedProfile?.id === profile.id ? 'bg-[#E5484D] text-white' : 'bb-btn-gray'}`}>
                                  {selectedProfile?.id === profile.id ? (
                                    <div className="flex items-center gap-1"><Check className="w-4 h-4" />Selected</div>
                                  ) : 'Select'}
                                </button>
                              </td>
                            </motion.tr>
                          ))}
                        </AnimatePresence>
                      </tbody>
                    </table>
                  </div>

                  {/* Pagination, as Bid Bison's table footer */}
                  <div className="px-4 pb-4">
                    <TablePagination
                      page={currentPage}
                      pageSize={pageSize}
                      total={filteredProfiles.length}
                      shown={paginatedProfiles.length}
                      onPage={setCurrentPage}
                      onPageSize={(n) => { setPageSize(n); setCurrentPage(1); }}
                    />
                  </div>
                </motion.div>

                {/* Selected profile confirm */}
                {selectedProfile && (
                  <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}
                    className="mt-6 bg-[#E5484D]/10 rounded-[0.6906rem] border border-[#E5484D]/40 p-5">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="text-[1.0563rem] font-bold text-[#F8FAFC] mb-2">Selected Profile</h3>
                        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-sm">
                          <div>
                            <span className="text-[#9AA4B2]">Brand Name:</span>
                            <p className="font-medium text-[#F8FAFC]">{String(selectedProfile.name || 'N/A')}</p>
                          </div>
                          <div>
                            <span className="text-[#9AA4B2]">Profile ID:</span>
                            <p className="font-medium text-[#F8FAFC] font-mono">{String(selectedProfile.profileId || 'N/A')}</p>
                          </div>
                          <div>
                            <span className="text-[#9AA4B2]">Country:</span>
                            <p className="font-medium text-[#F8FAFC]">{getCountryFlag(String(selectedProfile.country || ''))} {String(selectedProfile.country || 'N/A')}</p>
                          </div>
                        </div>
                      </div>
                      <div className="flex gap-3">
                        <button onClick={handleConfirm} disabled={loading}
                          className="px-6 py-2 bg-[#E5484D] text-white rounded-lg hover:bg-[#DC3E42] transition-colors duration-200 font-semibold disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2">
                          {loading ? (
                            <><div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>Saving...</>
                          ) : (
                            <><Check className="w-4 h-4" />Confirm Selection</>
                          )}
                        </button>
                        <button onClick={() => { setSelectedProfile(null); setProfileId(''); setCurrencyCode(''); }}
                          className="bb-btn-gray px-6 py-2 font-semibold">
                          Clear
                        </button>
                      </div>
                    </div>
                  </motion.div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default AgencyProfileIDSelectionPage;
