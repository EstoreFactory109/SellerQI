import React, { useEffect, useState, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import axiosInstance from "../../config/axios.config";
import { mapAdsProfile } from '../../utils/adsProfiles.js';
import BrandSplash from '../../Components/Loader/BrandSplash.jsx';
import { devLog, devWarn } from "../../utils/devLogger.js";
import {
  pendingOnboardingTrip,
  completeAmazonTrip,
  errorMessage,
  CHECKLIST_PATH,
} from "../../utils/multiMarketplaceOnboarding.js";

const FetchingTokens = () => {
  const [showAccessText, setShowAccessText] = useState(true);
  const [error, setError] = useState(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const hasProcessed = useRef(false); // Prevent double processing

  // Extract 'code' and 'state' from URL
  const authCode = searchParams.get("spapi_oauth_code");
  const state = searchParams.get("state");
  const sellingPartnerId = searchParams.get("selling_partner_id"); // SP-API also returns this

  const amazonAdsAuthCode = searchParams.get("code");

  // Determine which service is being connected
  const isConnectingAds = localStorage.getItem('amazonAdsLoading') === 'true';

  useEffect(() => {
    // Toggle between different messages
    const interval = setInterval(() => {
      setShowAccessText((prev) => !prev);
    }, 2500);

    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const generateTokens = async () => {
      // Prevent double execution in React 18 StrictMode
      if (hasProcessed.current) return;
      
      if (!authCode || !sellingPartnerId) {
        console.error("Missing required parameters: authCode or state");
        setError("Invalid authorization response from Amazon");
        // Give user time to see the error before redirecting
        setTimeout(() => {
          navigate('/auth-error', { 
            state: { error: 'Missing authorization parameters' } 
          });
        }, 2000);
        return;
      }

      hasProcessed.current = true;

      try {
        devLog("Processing SP-API authorization callback...");

        // Validate state parameter (should match what was sent initially)
        const storedState = sessionStorage.getItem('spapi_oauth_state');
        if (storedState && storedState !== state) {
          throw new Error('Invalid state parameter - possible CSRF attack');
        }
        
        // Clear the stored state after validation
        sessionStorage.removeItem('spapi_oauth_state');
        
        
        // Send the authorization code and state to the backend
        const response = await axiosInstance.post('/app/token/generateSPAPITokens', {
          authCode: authCode,
          sellingPartnerId: sellingPartnerId, // Include if available
        });
        
        if (response.status === 200 && response.data) {
          devLog("Tokens generated successfully");
          
          // Store any necessary data from the response
          // The API returns ApiResponse structure: { statusCode, data, message }
          // The data contains sellerCentral with sellerAccount array
          const sellerCentralData = response.data.data;
          if (sellerCentralData && sellerCentralData.sellerAccount && sellerCentralData.sellerAccount.length > 0) {
            const firstAccount = sellerCentralData.sellerAccount[0];
            if (firstAccount.selling_partner_id) {
              sessionStorage.setItem('sp_seller_id', firstAccount.selling_partner_id);
            }
          }
          
          // Set a flag to indicate SP-API connection was just completed
          sessionStorage.setItem('sp_api_just_connected', 'true');
          
          // Check if this was an agency flow and redirect accordingly
          const agencySpApiConnectRaw = localStorage.getItem('agencySpApiConnect');
          const agencySpApiConnect = agencySpApiConnectRaw ? JSON.parse(agencySpApiConnectRaw) : null;

          if (agencySpApiConnect && agencySpApiConnect.clientId && agencySpApiConnect.agencyName) {
            localStorage.removeItem('agencySpApiConnect');
            const agencyBasePath = `/agency/${encodeURIComponent(agencySpApiConnect.agencyName)}/client/${agencySpApiConnect.clientId}`;
            const country = agencySpApiConnect.country || 'US';
            const agencyRegion = agencySpApiConnect.region || 'NA';
            navigate(`${agencyBasePath}/connect-accounts?country=${country}&region=${agencyRegion}&spApiConnected=true`);
          } else {
            localStorage.removeItem('agencySpApiConnect');

            // Preserve the marketplace that was in effect when the user
            // kicked off SP-API OAuth so the next step (Amazon Ads) picks the
            // correct region-specific LWA authorization host (EU/FE) instead
            // of silently falling back to the NA default.
            // `selectedMarketplace` is written by ConnectAccounts before the
            // redirect to Amazon, so it is guaranteed to be present here.
            let spApiRedirect = '/connect-accounts?spApiConnected=true';
            try {
              const selectedMarketplace = JSON.parse(
                localStorage.getItem('selectedMarketplace') || '{}'
              );
              const marketplaceCountry = selectedMarketplace.countryCode;
              const marketplaceRegion = selectedMarketplace.region;
              if (marketplaceCountry && marketplaceRegion) {
                spApiRedirect = `/connect-accounts?country=${encodeURIComponent(marketplaceCountry)}&region=${encodeURIComponent(marketplaceRegion)}&spApiConnected=true`;
              }
            } catch (e) {
              devWarn('FetchingTokens: could not parse selectedMarketplace from localStorage', e);
            }
            navigate(spApiRedirect);
          }
        }
      } catch (error) {
        console.error("Error generating tokens:", error);
        
        let errorMessage = "Failed to connect to Amazon Seller Central";
        let errorCode = 500;
        
        // Handle specific error cases
        if (error.response) {
          errorCode = error.response.status;
          
          // Extract message from ApiResponse structure
          const apiMessage = error.response.data?.message;
          
          switch (errorCode) {
            case 400:
              errorMessage = apiMessage || "Invalid authorization code or request parameters";
              break;
            case 401:
              errorMessage = apiMessage || "Authorization failed - please try again";
              break;
            case 403:
              errorMessage = apiMessage || "Access forbidden - check your permissions";
              break;
            case 404:
              errorMessage = apiMessage || "Account or configuration not found";
              break;
            case 409:
              errorMessage = apiMessage || "This seller account is already connected";
              break;
            case 422:
              errorMessage = apiMessage || "Invalid request parameters";
              break;
            case 429:
              errorMessage = apiMessage || "Too many requests - please try again later";
              break;
            case 500:
              errorMessage = apiMessage || "Server error during token generation";
              break;
            default:
              errorMessage = apiMessage || "Failed to connect to Amazon Seller Central";
          }
        } else if (error.message) {
          errorMessage = error.message;
        }
        
        setError(errorMessage);
       
        // Navigate to error page with context
        setTimeout(() => {
          navigate('/auth-error', {
            state: { 
              error: errorMessage,
              errorCode: errorCode,
              canRetry: errorCode !== 409 // Don't retry if already connected
            }
          });
        }, 2000);
        
      }
    };

   const generateAmazonAdsTokens = async () => {
      if (hasProcessed.current) return;
      
      if (!amazonAdsAuthCode) {
        console.error("Missing required parameters: authCode ");
        setError("Invalid authorization response from Amazon");
        // Give user time to see the error before redirecting
        setTimeout(() => {
          navigate('/auth-error', { 
            state: { error: 'Missing authorization parameters' } 
          });
        }, 2000);
        return;
      }

      hasProcessed.current = true;

      try {
        devLog("Processing Amazon Ads authorization callback...");
        

        // Check if this is an agency flow (context stored before OAuth redirect)
        const agencyAdsConnectRaw = localStorage.getItem('agencyAdsConnect');
        const agencyAdsConnect = agencyAdsConnectRaw ? JSON.parse(agencyAdsConnectRaw) : null;

        let response;

        if (agencyAdsConnect && agencyAdsConnect.clientId) {
          // Agency flow: use the agency-safe endpoint that authenticates via AdminToken
          devLog("Agency flow detected — using generateAdsTokensForClient");
          response = await axiosInstance.post('/app/token/generateAdsTokensForClient', {
            authCode: amazonAdsAuthCode,
            clientId: agencyAdsConnect.clientId,
            country: agencyAdsConnect.country,
            region: agencyAdsConnect.region,
          });
        } else {
          // Normal pro/individual flow — unchanged
          response = await axiosInstance.post('/app/token/generateAdsTokens', {
            authCode: amazonAdsAuthCode,
          });
        }

        devLog("Token generation response:", response);
        
        if (response.status === 200 && response.data) {
          devLog("Amazon Ads tokens generated and saved successfully");
          
          // Clear the amazonAdsLoading flag and agency context
          localStorage.removeItem('amazonAdsLoading');

          if (agencyAdsConnect) {
            localStorage.removeItem('agencyAdsConnect');

            // Agency flow: redirect back to the agency client's profile-selection page
            const agencyRegion = agencyAdsConnect.region || 'NA';
            const agencyBasePath = `/agency/${encodeURIComponent(agencyAdsConnect.agencyName)}/client/${agencyAdsConnect.clientId}`;
            navigate(`${agencyBasePath}/profile-selection?region=${agencyRegion}`);
            return;
          }
          
          // Get the stored marketplace info to determine region
          const selectedMarketplace = JSON.parse(localStorage.getItem('selectedMarketplace') || '{}');
          const region = selectedMarketplace.region || 'NA';
          
          // Step 2: Pre-fetch the profile IDs before redirecting
          devLog("Fetching profile IDs...");
          let profileData = null;
          
          try {
            const profileResponse = await axiosInstance.get('/app/profile/getProfileId');
            
            if (profileResponse.status === 200 && profileResponse.data) {
              const dataArray = profileResponse.data.data || profileResponse.data || [];
              
              if (Array.isArray(dataArray) && dataArray.length > 0) {
                // Same mapping as the profile page (keeps matchesSeller, so its own profile is pre-chosen).
                profileData = dataArray.map(mapAdsProfile);
                devLog("Profile IDs fetched successfully:", profileData.length, "profiles");
              }
            }
          } catch (profileError) {
            devWarn("Could not pre-fetch profile IDs:", profileError);
          }
          
          // Step 3: Navigate to profile selection page with pre-fetched data
          navigate(`/profile-selection?region=${region}`, {
            state: { profileData }
          });
        }
      } catch (error) {
        console.error("Error generating tokens:", error);
        
        let errorMessage = "Failed to connect to Amazon Ads";
        let errorCode = 500;
        
        // Handle specific error cases
        if (error.response) {
          errorCode = error.response.status;
          
          // Extract message from ApiResponse structure
          const apiMessage = error.response.data?.message;
          
          switch (errorCode) {
            case 400:
              errorMessage = apiMessage || "Invalid authorization code or request parameters";
              break;
            case 401:
              errorMessage = apiMessage || "Authorization failed - please try again";
              break;
            case 403:
              errorMessage = apiMessage || "Access forbidden - check your permissions";
              break;
            case 404:
              errorMessage = apiMessage || "Account or configuration not found";
              break;
            case 409:
              errorMessage = apiMessage || "This seller account is already connected";
              break;
            case 422:
              errorMessage = apiMessage || "Invalid request parameters";
              break;
            case 429:
              errorMessage = apiMessage || "Too many requests - please try again later";
              break;
            case 500:
              errorMessage = apiMessage || "Server error during ads token generation";
              break;
            default:
              errorMessage = apiMessage || "Failed to connect to Amazon Ads";
          }
        } else if (error.message) {
          errorMessage = error.message;
        }
        
        setError(errorMessage);
       
        // Navigate to error page with context
        setTimeout(() => {
          navigate('/auth-error', {
            state: { 
              error: errorMessage,
              errorCode: errorCode,
              canRetry: errorCode !== 409 // Don't retry if already connected
            }
          });
        }, 2000);
        
      }
    }

    // Multi-marketplace onboarding trips carry a server-issued state we remember; they go
    // back to the connect checklist instead of the single-marketplace flow below.
    const onboardingTrip = pendingOnboardingTrip(state);
    if (onboardingTrip) {
      if (hasProcessed.current) return;
      hasProcessed.current = true;
      const code = onboardingTrip.kind === 'spapi' ? authCode : amazonAdsAuthCode;
      if (!code) {
        navigate(CHECKLIST_PATH, { replace: true, state: { error: 'Amazon did not complete the connection. Please try again.' } });
        return;
      }
      completeAmazonTrip({ kind: onboardingTrip.kind, state, authCode: code, sellingPartnerId })
        .then((result) => navigate(CHECKLIST_PATH, {
          replace: true,
          state: { justConnected: { kind: onboardingTrip.kind, region: result?.region } },
        }))
        .catch((err) => navigate(CHECKLIST_PATH, {
          replace: true,
          state: { error: errorMessage(err, 'Could not finish connecting to Amazon. Please try again.') },
        }));
      return;
    }

    // Check which OAuth flow we're processing based on localStorage flag
    if (localStorage.getItem('amazonAdsLoading') === 'true') {
      generateAmazonAdsTokens();
    } else {
      generateTokens();
    }
  }, [authCode, amazonAdsAuthCode, state, sellingPartnerId, navigate]);

  const title = error
    ? 'Connection Error'
    : showAccessText
      ? (isConnectingAds ? 'Connecting to Amazon Ads' : 'Connecting to Amazon Seller Central')
      : 'Establishing Secure Connection';
  const detail = error
    ? `${error} Redirecting...`
    : showAccessText
      ? (isConnectingAds
          ? 'Securing your Amazon Ads account connection'
          : 'Securing your Seller Central account connection')
      : 'Please wait while we verify and secure your connection';

  return (
    <div className="fixed inset-0 z-[99]" style={{ background: '#0E1116' }}>
      <BrandSplash />
      <div className="absolute inset-x-0 bottom-[22%] px-6 text-center" role="status" aria-live="polite">
        <h2 className="text-xl font-semibold" style={{ color: error ? '#F2686C' : '#F8FAFC' }}>{title}</h2>
        <p className="mt-1 text-sm" style={{ color: '#9AA4B2' }}>{detail}</p>
      </div>
    </div>
  );
};

export default FetchingTokens;

// Example of how to store state before redirecting to Amazon (in your auth initiation component):
/*
const initiateAmazonAuth = () => {
  // Generate a random state parameter for CSRF protection
  const state = crypto.randomUUID();
  sessionStorage.setItem('spapi_oauth_state', state);
  
  // Construct the Amazon authorization URL
  const authUrl = new URL('https://sellercentral.amazon.com/apps/authorize/consent');
  authUrl.searchParams.append('application_id', YOUR_APP_ID);
  authUrl.searchParams.append('state', state);
  authUrl.searchParams.append('redirect_uri', YOUR_REDIRECT_URI);
  
  // Redirect to Amazon
  window.location.href = authUrl.toString();
};
*/