import React, { useState } from "react";
import { useSelector } from "react-redux";
import { MessageCircle, ExternalLink } from "lucide-react";
import axiosInstance from "../../../config/axios.config";
import { SetHead } from "../SettingsUi.jsx";

/**
 * Connect WhatsApp card (additive).
 *
 * Mints a one-time link token from the authenticated web session and opens a
 * wa.me deep link pre-filled with "LINK-<token>". Sending that message from the
 * user's WhatsApp completes the account binding on the server webhook. After
 * that, the user can chat with QMate directly from WhatsApp.
 */
export default function ConnectWhatsApp() {
  const user = useSelector((state) => state.Auth.user);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleConnect = async () => {
    try {
      setLoading(true);
      setError("");

      const response = await axiosInstance.post("/api/whatsapp/mint-link-token");
      const data = response?.data?.data || {};

      // Prefer the server-built deep link (authoritative bot number); fall back
      // to building it from the public env var if provided.
      let deepLink = data.deepLink;
      if (!deepLink) {
        const botNumber = import.meta.env.VITE_WHATSAPP_BOT_NUMBER;
        if (botNumber && data.token) {
          deepLink = `https://wa.me/${botNumber}?text=${encodeURIComponent(`LINK-${data.token}`)}`;
        }
      }

      if (!deepLink) {
        setError("WhatsApp is not configured yet. Please try again later.");
        return;
      }

      window.open(deepLink, "_blank", "noopener,noreferrer");
    } catch (err) {
      console.error("Error creating WhatsApp link:", err);
      setError(
        err?.response?.data?.message ||
          "Failed to start WhatsApp connection. Please try again."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bbs-card mt-6">
      {/* Header */}
      <SetHead
        title="Chat with QMate on WhatsApp"
        subtitle="Connect your WhatsApp to ask QMate about your Amazon business right from your chats"
      />

      {/* Content */}
      <div className="bbs-body">
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[0.875rem]" style={{ color: '#D5DAE1' }}>
            Tap connect to open WhatsApp with a pre-filled message. Send it to link this
            account{user?.whatsapp ? ` (WhatsApp on file: ${user.whatsapp})` : ""}. You can
            disconnect anytime by sending <span className="font-semibold" style={{ color: '#F8FAFC' }}>"unlink"</span> in the chat.
          </p>

          {error && (
            <div className="bbs-alert is-err" role="alert">
              {error}
            </div>
          )}

          <button
            onClick={handleConnect}
            disabled={loading}
            className="bbs-btn bbs-btn-primary w-full sm:w-auto self-start"
          >
            <MessageCircle className="w-4 h-4" />
            {loading ? "Opening WhatsApp..." : "Connect WhatsApp"}
            {!loading && <ExternalLink className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}