import React, { useMemo, useState } from 'react';
import axiosInstance from '../../config/axios.config.js';

const EMAIL_REGEX = /^([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})$/;

const UnsubscribeAlerts = () => {
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [status, setStatus] = useState({ type: 'idle', message: '' }); // idle | success | error
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const normalizedEmail = useMemo(() => email.trim().toLowerCase(), [email]);

  const onSubmit = async (e) => {
    e.preventDefault();
    setStatus({ type: 'idle', message: '' });

    if (!normalizedEmail) {
      setStatus({ type: 'error', message: 'Email is required.' });
      return;
    }
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      setStatus({ type: 'error', message: 'Please enter a valid email address.' });
      return;
    }

    setIsConfirmOpen(true);
  };

  const onConfirmUnsubscribe = async () => {
    try {
      setIsSubmitting(true);
      await axiosInstance.post('/api/alerts/unsubscribe', { email: normalizedEmail });
      setStatus({ type: 'success', message: 'You have been unsubscribed from alerts.' });
    } catch (err) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        'Failed to unsubscribe. Please try again.';
      setStatus({ type: 'error', message: msg });
    } finally {
      setIsSubmitting(false);
      setIsConfirmOpen(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: '#0E1116',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 520,
          background: '#151922',
          border: '1px solid #2E3542',
          borderRadius: '0.6906rem',
          padding: 24,
          color: '#F8FAFC',
        }}
      >
        <div style={{ paddingBottom: 16, marginBottom: 18, borderBottom: '1px dashed #3A4352' }}>
          <h2 style={{ margin: 0, marginBottom: 4, fontSize: '1.0563rem', fontWeight: 700, color: '#F8FAFC' }}>Unsubscribe from alerts</h2>
          <p style={{ margin: 0, color: '#6F7887', fontSize: '0.7719rem', lineHeight: 1.5 }}>
            Enter your account email and we’ll stop sending alerts to you.
          </p>
        </div>

        <form onSubmit={onSubmit}>
          <label style={{ display: 'block', marginBottom: 8, fontSize: '0.875rem', fontWeight: 600, color: '#D5DAE1' }}>
            Email
          </label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
            autoComplete="email"
            disabled={isSubmitting}
            style={{
              width: '100%',
              height: 40,
              padding: '0 12px',
              fontSize: '0.875rem',
              borderRadius: 7.2,
              border: '1px solid #2E3542',
              background: '#0E1116',
              color: '#F8FAFC',
              outline: 'none',
              transition: 'border-color .18s',
            }}
            onFocus={(e) => { e.target.style.borderColor = '#E5484D'; }}
            onBlur={(e) => { e.target.style.borderColor = '#2E3542'; }}
          />

          <button
            type="submit"
            disabled={isSubmitting}
            className="hover:!bg-[#DC3E42]"
            style={{
              marginTop: 14,
              width: '100%',
              height: 40,
              borderRadius: 7.2,
              border: 'none',
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
              background: isSubmitting ? 'rgba(229, 72, 77,0.55)' : '#E5484D',
              color: '#fff',
              fontWeight: 600,
              fontSize: '0.875rem',
              transition: 'background-color .18s',
            }}
          >
            {isSubmitting ? 'Unsubscribing…' : 'Unsubscribe'}
          </button>
        </form>

        {isConfirmOpen && (
          <div
            role="dialog"
            aria-modal="true"
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(0,0,0,0.6)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 16,
              zIndex: 9999,
            }}
            onClick={() => {
              if (!isSubmitting) setIsConfirmOpen(false);
            }}
          >
            <div
              style={{
                width: '100%',
                maxWidth: 520,
                background: '#151922',
                border: '1px solid #2E3542',
                borderRadius: '0.6906rem',
                padding: 20,
                color: '#F8FAFC',
                boxShadow: '0 20px 60px rgba(0,0,0,0.45)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ fontSize: '1.0563rem', fontWeight: 700, paddingBottom: 12, borderBottom: '1px dashed #3A4352' }}>Confirm unsubscribe</div>
              <div style={{ marginTop: 12, color: '#D5DAE1', fontSize: '0.875rem', lineHeight: 1.5 }}>
                Are you sure you want to unsubscribe <b>{normalizedEmail}</b> from alerts?
              </div>

              <div style={{ display: 'flex', gap: 10, marginTop: 16, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setIsConfirmOpen(false)}
                  className="bb-btn-gray"
                  style={{
                    padding: '9px 16px',
                    cursor: isSubmitting ? 'not-allowed' : 'pointer',
                    fontSize: '0.875rem',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={onConfirmUnsubscribe}
                  className="hover:!bg-[#DC3E42]"
                  style={{
                    padding: '9px 16px',
                    borderRadius: 7.2,
                    border: 'none',
                    background: isSubmitting ? 'rgba(229, 72, 77,0.55)' : '#E5484D',
                    color: '#fff',
                    cursor: isSubmitting ? 'not-allowed' : 'pointer',
                    fontWeight: 600,
                    fontSize: '0.875rem',
                    transition: 'background-color .18s',
                  }}
                >
                  {isSubmitting ? 'Unsubscribing…' : 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        )}

        {status.type !== 'idle' && (
          <div
            style={{
              marginTop: 16,
              padding: 12,
              borderRadius: 7.2,
              fontSize: '0.875rem',
              border: `1px dashed ${status.type === 'success' ? 'rgba(18, 183, 106,0.5)' : 'rgba(229, 72, 77,0.5)'}`,
              background: status.type === 'success' ? 'rgba(18, 183, 106,0.10)' : 'rgba(229, 72, 77,0.10)',
              color: status.type === 'success' ? '#32D583' : '#F2686C',
            }}
          >
            {status.message}
          </div>
        )}
      </div>
    </div>
  );
};

export default UnsubscribeAlerts;

