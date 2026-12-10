import React, { useCallback, useEffect, useState } from 'react';
import { COLORS } from '../../Shared/index.js';
import { SetHead } from '../SettingsUi.jsx';
import axiosInstance from '../../../config/axios.config.js';
import { useChangeRequest } from '../../Actions/ChangeRequestModal.jsx';
import useActionCapabilities from '../../../hooks/useActionCapabilities.js';

/**
 * "Live updates from Amazon": which events Amazon sends SellerQI as they happen.
 * Turning one on or off is a change on the seller's Amazon account, so it is
 * approved in the approval window like any other. Hidden until switched on.
 */
const LiveUpdatesPanel = () => {
  const { can } = useActionCapabilities();
  const { requestChange, changeModal } = useChangeRequest();
  const [state, setState] = useState(null);
  const enabled = can('notifications.create_subscription');

  const load = useCallback(() => {
    axiosInstance.get('/api/actions/notifications/subscriptions')
      .then((res) => setState(res.data?.data || null))
      .catch(() => setState(null));
  }, []);
  useEffect(() => { if (enabled) load(); }, [enabled, load]);

  if (!enabled || !state) return null;
  const toggle = async (t) => {
    const outcome = await requestChange({
      feature: 'notifications',
      actionType: t.on ? 'notifications.delete_subscription' : 'notifications.create_subscription',
      input: { notificationType: t.type },
    });
    if (outcome?.status === 'succeeded') load();
  };

  return (
    <section className="bbs-card mt-6" aria-labelledby="live-updates-title">
      {changeModal}
      <SetHead
        titleId="live-updates-title"
        title="Live updates from Amazon"
        subtitle="Amazon tells SellerQI as soon as these happen, instead of SellerQI finding out on its next scheduled read."
      />
      {!state.available && <p className="m-0 px-6 py-4 text-[0.875rem]" style={{ color: COLORS.textSecondary }}>Not set up for this region yet.</p>}
      {state.available && (
        <ul className="bbs-rows">
          {state.types.map((t) => (
            <li key={t.type} className="bbs-row" style={{ padding: '12.6px 21.6px' }}>
              <span className="flex-1 min-w-0 text-[0.875rem]" style={{ color: COLORS.textPrimary }}>{t.label}</span>
              {t.lastEventAt && <span className="text-[0.75rem]" style={{ color: COLORS.textMuted }}>last {new Date(t.lastEventAt).toLocaleString()}</span>}
              <span className={`bbs-pill ${t.on ? 'is-success' : ''}`}>{t.on ? 'On' : 'Off'}</span>
              <button type="button" onClick={() => toggle(t)} className="bbs-btn bbs-btn-gray bbs-btn-sm">
                {t.on ? 'Turn off' : 'Turn on'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default LiveUpdatesPanel;