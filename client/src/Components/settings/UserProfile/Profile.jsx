import React, { useState, useEffect } from "react";
import ProfilePic from "./ProfilePic";
import Upload from "./Upload";
import Preview from "./Preview";
import { useSelector, useDispatch } from 'react-redux';
import { updateProfileDetails } from '../../../redux/slices/authSlice.js';
import axios from 'axios';
import BeatLoader from "react-spinners/BeatLoader";
import { User, Phone, Mail, Lock, Eye, EyeOff, Shield, CheckCircle, AlertCircle, UserCircle, KeyRound } from "lucide-react";

export default function ProfileForm() {
  const dispatch = useDispatch();
  const Details = useSelector((state) => state.Auth.user);
  const pic = useSelector(state => state.profileImage?.imageLink);

  const [firstname, setFirstname] = useState('');
  const [lastname, setLastname] = useState('');
  const [phone, setPhone] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [email, setEmail] = useState('');

  const [loading, setLoading] = useState(false);
  const [image, setImage] = useState(null);
  const [close, setClose] = useState(true);

  // Super Admin Password Update States
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState('');
  const [passwordError, setPasswordError] = useState('');

  // Check if current session is a super admin session
  const isSuperAdminSession = Details?.isSuperAdminSession === true;
  // A member signed in to this account sees the owner's details but cannot change
  // them (the server refuses too - middlewares/Auth/ownerOnly.js).
  const isMemberSession = Details?.isMemberSession === true;

  useEffect(() => {
    if (Details) {
      setFirstname(Details.firstName || '');
      setLastname(Details.lastName || '');
      setPhone(Details.phone || '');
      setWhatsapp(Details.whatsapp || '');
      setEmail(Details.email || '');
    }
  }, [Details]);

  const handleFile = (file) => {
    if (file && file.type.startsWith('image/')) {
      const preview = URL.createObjectURL(file);
      setImage({ file, preview });
      setClose(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);

    const data = {
      firstName: firstname,
      lastName: lastname,
      phone: phone,
      whatsapp: whatsapp,
      email: email,
    };

    try {
      const response = await axios.put(`${import.meta.env.VITE_BASE_URI}/app/updateDetails`, data, { withCredentials: true });
      if (response.status === 200) {
        dispatch(updateProfileDetails(response.data.data.UpdateInfo));
       
      }
    } catch (error) {
      console.error(error);
    }
    setLoading(false);
  };

  // Super Admin: Update user password
  const handlePasswordUpdate = async (e) => {
    e.preventDefault();
    setPasswordError('');
    setPasswordSuccess('');

    // Validation
    if (!newPassword || !confirmPassword) {
      setPasswordError('Please fill in both password fields');
      return;
    }

    if (newPassword.length < 8) {
      setPasswordError('Password must be at least 8 characters long');
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordError('Passwords do not match');
      return;
    }

    setPasswordLoading(true);

    try {
      const response = await axios.put(
        `${import.meta.env.VITE_BASE_URI}/app/super-admin/update-user-password`,
        { 
          userId: Details?.userId,
          newPassword: newPassword 
        },
        { withCredentials: true }
      );

      if (response.status === 200) {
        setPasswordSuccess('Password updated successfully!');
        setNewPassword('');
        setConfirmPassword('');
        // Clear success message after 5 seconds
        setTimeout(() => setPasswordSuccess(''), 5000);
      }
    } catch (error) {
      console.error('Password update error:', error);
      setPasswordError(error.response?.data?.message || 'Failed to update password. Please try again.');
    } finally {
      setPasswordLoading(false);
    }
  };

  return (
    <div className="bb-profile">
      {/* Page header */}
      <div className="profile-page-header">
        <div className="profile-page-header-icon"><UserCircle className="w-5 h-5" /></div>
        <div>
          <p className="profile-page-header-title">Profile Details</p>
          <p className="profile-page-header-sub">Manage your personal information and account settings</p>
        </div>
      </div>

      {/* Main body card */}
      <div className="profile-body-card">
        {isMemberSession ? (
          <div className="profile-note">
            <Lock className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--color-primary-text, #F2686C)' }} />
            <span>You are signed in as a member. These are the account owner&apos;s details — only the owner can change them.</span>
          </div>
        ) : (
          <>
            {(!pic || pic.length === 0) && <Upload handleFile={handleFile} />}
            {!close && <Preview image={image} setImage={setImage} setClose={setClose} />}
            {(pic !== null && pic !== undefined && pic.length !== 0) && <ProfilePic handleFile={handleFile} setClose={setClose} />}
          </>
        )}

        <form onSubmit={handleSubmit}>
          <div className="profile-form-grid">
            <Field label="First Name" icon={User} name="firstName" value={firstname} onChange={(e) => setFirstname(e.target.value)} placeholder="First name" readOnly={isMemberSession} />
            <Field label="Last Name" icon={User} name="lastName" value={lastname} onChange={(e) => setLastname(e.target.value)} placeholder="Last name" readOnly={isMemberSession} />
            <Field label="Phone" icon={Phone} name="phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone number" readOnly={isMemberSession} />
            <Field label="Whatsapp" icon={Phone} name="whatsapp" type="tel" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="Whatsapp number" readOnly={isMemberSession} />
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Email" icon={Mail} name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email address" readOnly={isMemberSession} />
            </div>
          </div>

          {!isMemberSession && (
            <div className="form-action-row">
              <button type="submit" className="btn-primary-action" disabled={loading}>
                {loading ? <BeatLoader color="#fff" size={8} /> : (<><User className="w-4 h-4" />Save Information</>)}
              </button>
            </div>
          )}
        </form>
      </div>

      {/* Super Admin: update the user's password */}
      {isSuperAdminSession && (
        <div className="profile-section-card">
          <div className="pw-header">
            <div className="pw-avatar"><Shield className="w-5 h-5" /></div>
            <div>
              <p className="pw-title">Super Admin: Update User Password</p>
              <p className="pw-sub">Set a new password for this user account</p>
            </div>
          </div>

          <form onSubmit={handlePasswordUpdate}>
            {passwordSuccess && (
              <div className="profile-alert ok"><CheckCircle className="w-4 h-4" /><span>{passwordSuccess}</span></div>
            )}
            {passwordError && (
              <div className="profile-alert err"><AlertCircle className="w-4 h-4" /><span>{passwordError}</span></div>
            )}

            <div className="profile-form-grid">
              <Field
                label="New Password" icon={Lock} name="newPassword"
                type={showNewPassword ? 'text' : 'password'}
                value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Enter new password"
                trailing={(
                  <button type="button" className="field-eye-btn" aria-label={showNewPassword ? 'Hide password' : 'Show password'} onClick={() => setShowNewPassword(!showNewPassword)}>
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                )}
              />
              <Field
                label="Confirm Password" icon={Lock} name="confirmPassword"
                type={showConfirmPassword ? 'text' : 'password'}
                value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Confirm new password"
                trailing={(
                  <button type="button" className="field-eye-btn" aria-label={showConfirmPassword ? 'Hide password' : 'Show password'} onClick={() => setShowConfirmPassword(!showConfirmPassword)}>
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                )}
              />
            </div>

            <div className="form-action-row">
              <button type="submit" className="btn-primary-action" disabled={passwordLoading}>
                {passwordLoading ? <BeatLoader color="#fff" size={8} /> : (<><KeyRound className="w-4 h-4" />Update Password</>)}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

// One field in Bid Bison's look: small uppercase label, raised box with an icon, red focus ring.
const Field = ({ label, icon: Icon, name, value, onChange, placeholder, type = 'text', readOnly = false, trailing = null }) => (
  <div>
    <label className="field-label block" htmlFor={`profile-${name}`}>{label}</label>
    <div className={`field-wrap${readOnly ? ' readonly' : ''}`}>
      <span className="field-icon"><Icon className="w-4 h-4" /></span>
      <input
        id={`profile-${name}`}
        className="field-input"
        type={type}
        name={name}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        readOnly={readOnly}
      />
      {trailing}
    </div>
  </div>
);
