import React, { useState } from 'react';
import { Key, Lock, Loader2, CheckCircle, AlertCircle, Eye, EyeOff } from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { useEsfUser } from '../../contexts/EsfUserContext.js';

/**
 * Update-password card for the ESF portal.
 *
 * Staff who joined by invitation have no password (they sign in with an emailed
 * link), so for them this sets a first one and there is no current password to ask for.
 */
export default function EsfPassword() {
  const esfUser = useEsfUser();
  // Missing on older /me responses — assume a password exists, the old behaviour.
  const [hasPassword, setHasPassword] = useState(esfUser?.hasPassword !== false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if ((hasPassword && !currentPassword) || !newPassword || !confirmPassword) {
      setError('Please fill in all fields.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    setLoading(true);
    try {
      await axiosInstance.put('/app/esf/update-password', hasPassword ? { currentPassword, newPassword } : { newPassword });
      setSuccess(hasPassword ? 'Password updated successfully.' : 'Password set. You can now also sign in with it.');
      setHasPassword(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => setSuccess(''), 5000);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to update password. Please check your current password.');
    } finally {
      setLoading(false);
    }
  };

  const passwordField = (label, value, setValue, show, setShow, placeholder, autoComplete) => (
    <div>
      <label className="field-label block">{label}</label>
      <div className="field-wrap">
        <span className="field-icon"><Lock className="w-4 h-4" /></span>
        <input
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="field-input"
          placeholder={placeholder}
          autoComplete={autoComplete}
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          className="field-eye-btn"
          aria-label={show ? 'Hide password' : 'Show password'}
        >
          {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );

  return (
    <div className="bb-profile">
      <div className="profile-page-header">
        <div className="profile-page-header-icon"><Key className="w-5 h-5" /></div>
        <div>
          <p className="profile-page-header-title">{hasPassword ? 'Update password' : 'Set a password'}</p>
          <p className="profile-page-header-sub">
            {hasPassword
              ? 'Change your portal account password'
              : 'You sign in with an emailed link. Optionally set a password to sign in with it too.'}
          </p>
        </div>
      </div>
      <div className="profile-body-card">
        {success && (
          <div className="profile-alert ok"><CheckCircle className="w-4 h-4" /><span>{success}</span></div>
        )}
        {error && (
          <div className="profile-alert err"><AlertCircle className="w-4 h-4" /><span>{error}</span></div>
        )}
        <form onSubmit={handleSubmit}>
          <div className="profile-form-grid">
            {hasPassword && (
              <div style={{ gridColumn: '1 / -1' }}>
                {passwordField('Current password', currentPassword, setCurrentPassword, showCurrent, setShowCurrent, 'Enter current password', 'current-password')}
              </div>
            )}
            {passwordField('New password', newPassword, setNewPassword, showNew, setShowNew, 'At least 8 characters', 'new-password')}
            {passwordField('Confirm new password', confirmPassword, setConfirmPassword, showConfirm, setShowConfirm, 'Confirm new password', 'new-password')}
          </div>
          <div className="form-action-row">
            <button type="submit" disabled={loading} className="btn-primary-action">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              {hasPassword ? 'Update password' : 'Set password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
