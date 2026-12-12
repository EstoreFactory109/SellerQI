import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Eye, EyeOff, Mail, Lock, ArrowRight, Loader2, AlertCircle, Send, CheckCircle, ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import axiosInstance from '../../config/axios.config.js';
import EsfSignInRedirect from '../../Components/Auth/EsfSignInRedirect.jsx';
import { isEsfLoginEnabled } from '../../utils/esfSession.js';

function EsfLoginForm() {
  const [formData, setFormData] = useState({ email: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState({});
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  // 'password' — the usual form. 'link' — "Log in as a member": staff who joined by
  // invitation have no password, so they get a one-time sign-in link by email.
  const [mode, setMode] = useState('password');
  const [linkSentMessage, setLinkSentMessage] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Already signed in (here or in another portal)? LoginPageGuard in App.jsx has
  // already sent the visitor on before this renders.

  const switchMode = (next) => {
    setMode(next);
    setErrors({});
    setErrorMessage('');
    setLinkSentMessage('');
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    setErrors((prev) => ({ ...prev, [name]: '' }));
    if (errorMessage) setErrorMessage('');
  };

  const handleFocus = (e) => {
    setErrors((prev) => ({ ...prev, [e.target.name]: '' }));
  };

  const validateForm = () => {
    const newErrors = {};
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!formData.email) {
      newErrors.email = 'Email is required';
    } else if (!emailRegex.test(formData.email)) {
      newErrors.email = 'Please enter a valid email address';
    }
    if (mode === 'password' && !formData.password) {
      newErrors.password = 'Password is required';
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSendLink = async () => {
    setIsLoading(true);
    setErrorMessage('');
    try {
      const res = await axiosInstance.post('/app/esf/login-link', { email: formData.email });
      setLinkSentMessage(res.data?.message || 'Check your inbox for a sign-in link.');
    } catch (err) {
      const status = err.response?.status;
      setErrorMessage(
        status === 429
          ? 'Too many attempts. Please wait a moment and try again.'
          : err.response?.data?.message || 'Could not send the sign-in link. Please try again.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validateForm()) return;
    if (mode === 'link') {
      handleSendLink();
      return;
    }
    setIsLoading(true);
    setErrorMessage('');
    try {
      const res = await axiosInstance.post('/app/esf/login', {
        email: formData.email,
        password: formData.password,
      });

      if (res.data?.statusCode === 200) {
        localStorage.setItem('isEsfAuth', 'true');
        navigate('/esf/clients');
      } else {
        setErrorMessage(res.data?.message || 'Login failed. Please try again.');
      }
    } catch (err) {
      const status = err.response?.status;
      if (status === 403) {
        setErrorMessage(err.response?.data?.message || 'This account does not have access to the eStore Factory portal.');
      } else if (status === 404) {
        setErrorMessage('No portal account found with this email.');
      } else if (status === 401 && err.response?.data?.data?.useLoginLink) {
        // Joined by invitation, so there is no password to type — offer the link.
        switchMode('link');
        setErrorMessage(err.response.data.message);
      } else if (status === 401) {
        setErrorMessage('Invalid email or password.');
      } else if (status === 429) {
        setErrorMessage('Too many attempts. Please wait a moment and try again.');
      } else {
        setErrorMessage(err.response?.data?.message || 'Login failed. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const inputClass = (hasError, extraPadding) =>
    `w-full pl-10 ${extraPadding} py-2.5 border rounded-lg text-gray-100 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500/10 focus:border-blue-500/70 transition-all duration-300 ${
      hasError ? 'border-red-500 bg-red-500/10' : 'border-white/10 bg-white/[0.04] hover:border-white/20'
    }`;

  return (
    <div className="min-h-screen bg-[#0E1116] flex items-center justify-center">
      <div className="relative w-full flex items-center justify-center px-4 py-4 lg:py-8">
        <div className="w-full max-w-lg">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
            className="bg-[#151922]/90 rounded-2xl border border-white/10 shadow-2xl shadow-black/20 backdrop-blur p-6"
          >
            <div className="text-center mb-6">
              <motion.div
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.5, delay: 0.1 }}
                className="flex justify-center mb-4"
              >
                <img
                  src="https://res.cloudinary.com/ddoa960le/image/upload/v1749657303/Seller_QI_Logo_Final_1_1_tfybls.png"
                  alt="SellerQI Logo"
                  className="h-10 w-auto"
                />
              </motion.div>
              <h1 className="text-xl lg:text-2xl font-bold text-gray-100 mb-2">
                {mode === 'link' ? 'Log in as a member' : 'Welcome Back'}
              </h1>
              <p className="text-gray-500 text-sm">
                {mode === 'link'
                  ? 'Enter your email and we will send you a one-time sign-in link'
                  : 'Sign in to the eStore Factory portal'}
              </p>
            </div>

            {errorMessage && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/30 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <p className="text-red-400 text-sm">{errorMessage}</p>
              </motion.div>
            )}

            {linkSentMessage && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                className="mb-4 p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2"
              >
                <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <p className="text-emerald-300 text-sm">{linkSentMessage}</p>
              </motion.div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">Email Address</label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                  <input
                    type="email"
                    name="email"
                    value={formData.email}
                    onChange={handleChange}
                    onFocus={handleFocus}
                    className={inputClass(!!errors.email, 'pr-4')}
                    placeholder="Enter your email"
                  />
                </div>
                {errors.email && (
                  <motion.p
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="text-red-500 text-xs mt-1"
                  >
                    {errors.email}
                  </motion.p>
                )}
              </div>

              {mode === 'password' && (
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">Password</label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    value={formData.password}
                    onChange={handleChange}
                    onFocus={handleFocus}
                    className={inputClass(!!errors.password, 'pr-12')}
                    placeholder="Enter your password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-300 transition-colors"
                  >
                    {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
                {errors.password && (
                  <motion.p
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="text-red-500 text-xs mt-1"
                  >
                    {errors.password}
                  </motion.p>
                )}
              </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors shadow-lg shadow-blue-950/30 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : mode === 'link' ? (
                  <>
                    <Send className="w-4 h-4" />
                    {linkSentMessage ? 'Send again' : 'Send link'}
                  </>
                ) : (
                  <>
                    Sign in
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>

            <div className="mt-4 text-center">
              {mode === 'password' ? (
                <button
                  type="button"
                  onClick={() => switchMode('link')}
                  className="text-sm font-medium text-blue-400 hover:text-blue-300 hover:underline transition-colors"
                >
                  Log in as a member
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => switchMode('password')}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-400 hover:text-gray-200 transition-colors"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Sign in with a password instead
                </button>
              )}
            </div>

            <p className="mt-4 text-xs text-gray-500 border-t border-white/10 pt-4 text-center">
              Internal portal. Accounts are created by an existing team member.
            </p>
          </motion.div>
        </div>
      </div>
    </div>
  );
}

/** Once the eStore Factory sign-in page is on (VITE_ESF_URL), it is the one login for everyone; this screen sends people there. */
export default function EsfLogin() {
  return isEsfLoginEnabled() ? <EsfSignInRedirect /> : <EsfLoginForm />;
}
