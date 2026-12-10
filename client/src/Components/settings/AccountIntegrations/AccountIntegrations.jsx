import React,{useState, useEffect} from "react";
import { useNavigate } from "react-router-dom";
import AmazonConnectPopup from "./AmazonConnectPopup";
import { Link, Plus, ShoppingBag, CheckCircle, AlertCircle, Zap, Trash2, Loader2 } from "lucide-react";
import axiosInstance from "../../../config/axios.config";
import ConnectWhatsApp from "../WhatsApp/ConnectWhatsApp";
import VatReclaimSetting from "./VatReclaimSetting.jsx";
import { SetHead } from "../SettingsUi.jsx";

export default function AccountCards() {

  const [open,setOpen]=useState(false)
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const navigate = useNavigate()
  console.log(accounts)

  // Always fetch latest accounts directly from the database for this page
  useEffect(() => {
    let isMounted = true;

    const fetchAccounts = async () => {
      try {
        setLoading(true);
        setError("");

        const response = await axiosInstance.get("/app/token/seller-accounts");
        if (!isMounted) return;

        const fetched =
          response?.data?.data?.accounts && Array.isArray(response.data.data.accounts)
            ? response.data.data.accounts
            : [];

        setAccounts(fetched);
      } catch (err) {
        if (!isMounted) return;
        console.error("Error fetching seller accounts for Account Integrations:", err);
        setError(
          err?.response?.data?.message ||
          "Failed to load accounts. Please refresh the page."
        );
        setAccounts([]);
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    fetchAccounts();

    return () => {
      isMounted = false;
    };
  }, []);

  // Function to get the appropriate button configuration
  const getConnectButton = (spApiStatus, adsApiStatus) => {
    if (spApiStatus && adsApiStatus) {
      return null; // No button needed when fully connected
    } else if (spApiStatus && !adsApiStatus) {
      return {
        text: "Connect Ads Account",
        icon: <Zap className="w-4 h-4" />
      }
    } else if (!spApiStatus && adsApiStatus) {
      return {
        text: "Connect Seller Central",
        icon: <ShoppingBag className="w-4 h-4" />
      }
    } else {
      return {
        text: "Connect to Amazon",
        icon: <Plus className="w-4 h-4" />
      }
    }
  }

  const handleConnectAccount = (country, region, spApiConnected = false) => {
    const params = new URLSearchParams({
      country: country || '',
      region: region || ''
    });
    if (spApiConnected) {
      params.append('spApiConnected', 'true');
    }
    navigate(`/connect-accounts?${params.toString()}`)
  }
  const handleRemoveAllIntegrations = async () => {
    try {
      // These endpoints are mounted under /app/token and use IBEXLocationToken
      // (country/region) to determine which seller account to act on.
      await axiosInstance.delete('/app/token/deleteAllSellerRefreshTokens');

      // Reload to refresh integration statuses without touching other state
      window.location.reload();
    } catch (error) {
      console.error('Error applying account action:', error);
      alert(
        error?.response?.data?.message ||
        'Failed to update account tokens. Please try again.'
      );
    }
  };

  const handleAddAccount = (e) => {
    e.preventDefault();
    setOpen(true);
  };

  const closeAddAccount=(e)=>{
    e.preventDefault();
    setOpen(false);
  }

  return (
    <>
    {open &&<AmazonConnectPopup closeAddAccount={closeAddAccount}/>}
    <div className="bbs-card">
      {/* Header Section */}
      <SetHead
        title="Account Integrations"
        subtitle="Connect and manage your Amazon seller accounts"
        right={(
          <button onClick={handleAddAccount} className="bbs-btn bbs-btn-amber">
            <ShoppingBag className="w-4 h-4" />
            Add New Account
          </button>
        )}
      />

      {/* Content Section */}
      <div className="bbs-body" style={{ paddingTop: 7.2 }}>
        {loading ? (
          <div className="bbs-loading">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading your Amazon accounts...
          </div>
        ) : error ? (
          <div className="bbs-alert is-err" role="alert">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            {error}
          </div>
        ) : accounts && accounts.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="bb-table bb-table-roomy w-full" style={{ minWidth: 684 }}>
              <thead>
                <tr>
                  <th className="text-left">Brand</th>
                  <th className="text-left">Region</th>
                  <th className="text-left">Marketplace</th>
                  <th className="text-left">Status</th>
                  <th className="text-left">Actions</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((account, index) => {
                  const buttonInfo = getConnectButton(account.SpAPIrefreshTokenStatus, account.AdsAPIrefreshTokenStatus)
                  const statusLine = (connected, connectedText, missingText) => (
                    <span className={`bbs-pill ${connected ? 'is-success' : 'is-error'}`}>
                      {connected ? <CheckCircle className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                      <span className="whitespace-nowrap">{connected ? connectedText : missingText}</span>
                    </span>
                  )

                  return (
                    <React.Fragment key={index}>
                      <tr>
                        <td>
                          <div className="flex items-center gap-3">
                            <span className="bbs-icon-chip is-amber"><ShoppingBag className="w-4 h-4" /></span>
                            <div className="min-w-0">
                              <div className="font-semibold" style={{ color: '#F8FAFC' }}>{account?.brand || 'Not specified'}</div>
                              <div style={{ color: '#9AA4B2', fontSize: '0.75rem' }}>Amazon</div>
                            </div>
                          </div>
                        </td>
                        <td>{account?.region || 'Not specified'}</td>
                        <td>{account?.country || 'Not specified'}</td>
                        <td>
                          <div className="flex flex-col items-start gap-1.5">
                            {statusLine(account.SpAPIrefreshTokenStatus, 'Seller Account Connected', 'Seller Account Not Connected')}
                            {statusLine(account.AdsAPIrefreshTokenStatus, 'Ads Account Connected', 'Ads Account Not Connected')}
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-2">
                            {buttonInfo && (
                              <button
                                onClick={() => handleConnectAccount(account.country, account.region, account.SpAPIrefreshTokenStatus)}
                                className="bbs-btn bbs-btn-primary bbs-btn-sm"
                              >
                                {buttonInfo.icon}
                                {buttonInfo.text}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleRemoveAllIntegrations}
                              className="bbs-btn bbs-btn-danger bbs-btn-sm"
                              title="Disconnect Seller Central and Ads for this account"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Remove integrations
                            </button>
                          </div>
                        </td>
                      </tr>
                      <tr>
                        <td colSpan={5} style={{ padding: '0 10.8px 14.4px' }}>
                          <VatReclaimSetting account={account} />
                        </td>
                      </tr>
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          /* Empty state */
          <div className="bbs-empty">
            <div className="bbs-icon-chip is-grey mx-auto" style={{ width: 48, height: 48 }}>
              <Link className="w-6 h-6" />
            </div>
            <h3 className="bbs-empty-title" style={{ fontSize: '1rem' }}>No accounts connected</h3>
            <p className="bbs-empty-text" style={{ marginBottom: 14.4 }}>
              Connect your Amazon seller account to start analyzing your business performance and get insights.
            </p>
            <button
              onClick={() => handleConnectAccount('', '')}
              className="bbs-btn bbs-btn-primary mx-auto"
            >
              <Plus className="w-4 h-4" />
              Connect Your First Account
            </button>
          </div>
        )}
      </div>
    </div>
    {/* Additive: QMate on WhatsApp connection card */}
    <ConnectWhatsApp />
    </>
  );
}