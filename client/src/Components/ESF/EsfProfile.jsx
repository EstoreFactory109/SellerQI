import React, { useState, useEffect } from 'react';
import { User, Mail, Phone, Loader2, CheckCircle, AlertCircle, Save } from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';

// One field in the same look as the Profile page (bb-profile): small label, raised box with an icon.
const Field = ({ label, icon: Icon, children }) => (
  <div>
    <label className="field-label block">{label}</label>
    <div className={`field-wrap${children.props.disabled ? ' readonly' : ''}`}>
      <span className="field-icon"><Icon className="w-4 h-4" /></span>
      {children}
    </div>
  </div>
);

/** Profile card for the ESF portal. */
export default function EsfProfile() {
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', phone: '' });
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const load = async () => {
      try {
        const res = await axiosInstance.get('/app/esf/me');
        const me = res.data?.data;
        if (me) {
          setForm({
            firstName: me.firstName || '',
            lastName: me.lastName || '',
            email: me.email || '',
            phone: me.phone || '',
          });
        }
      } catch (err) {
        setError(err.response?.data?.message || 'Failed to load your profile');
      }
    };
    load();
  }, []);

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value });
    setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    // Staff who joined by invitation may have a single name, so only the first is required.
    if (!form.firstName.trim()) {
      setError('First name is required.');
      return;
    }
    setLoading(true);
    try {
      await axiosInstance.put('/app/esf/profile', {
        firstName: form.firstName,
        lastName: form.lastName,
        phone: form.phone,
      });
      setSuccess('Profile updated successfully.');
      setTimeout(() => setSuccess(''), 5000);
    } catch (err) {
      const errors = err.response?.data?.errors;
      setError(errors?.[0]?.msg || err.response?.data?.message || 'Failed to update your profile');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bb-profile">
      <div className="profile-page-header">
        <div className="profile-page-header-icon"><User className="w-5 h-5" /></div>
        <div>
          <p className="profile-page-header-title">My profile</p>
          <p className="profile-page-header-sub">Your details in the eStore Factory portal</p>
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
            <Field label="First name" icon={User}>
              <input type="text" name="firstName" value={form.firstName} onChange={handleChange} className="field-input" placeholder="First name" />
            </Field>
            <Field label="Last name" icon={User}>
              <input type="text" name="lastName" value={form.lastName} onChange={handleChange} className="field-input" placeholder="Last name" />
            </Field>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Email" icon={Mail}>
                <input type="email" value={form.email} className="field-input" disabled />
              </Field>
              <p className="m-0 mt-1.5 text-[0.75rem]" style={{ color: '#6F7887' }}>Email cannot be changed.</p>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Phone" icon={Phone}>
                <input type="tel" name="phone" value={form.phone} onChange={handleChange} className="field-input" placeholder="Phone number" />
              </Field>
            </div>
          </div>

          <div className="form-action-row">
            <button type="submit" disabled={loading} className="btn-primary-action">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Save changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
