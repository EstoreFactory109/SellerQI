import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { 
  Send, 
  CheckCircle,
  ArrowRight,
  AlertCircle,
  ChevronDown
} from 'lucide-react';
import axiosInstance from '../../../config/axios.config';
import { SetHead } from '../SettingsUi.jsx';
import { supportPrefill, openChat } from '../../../utils/supportPrefill.js';

const Support = ({ consultationPath = '/seller-central-checker/consultation' }) => {
  // The signed-in seller's name and email, so the form does not ask for what the app already knows.
  const user = useSelector((state) => state.Auth?.user);
  const prefill = supportPrefill(user);
  const [form, setForm] = useState({ 
    name: prefill.name, 
    email: prefill.email, 
    subject: '', 
    message: '', 
    helpType: '' 
  });
  const [chatBlocked, setChatBlocked] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = useRef(null);

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value });
    // Clear error when user starts typing
    if (error) {
      setError('');
    }
  };

  const handleTopicSelect = (topic) => {
    setForm({ ...form, helpType: topic });
    setIsDropdownOpen(false);
    if (error) {
      setError('');
    }
  };

  // The user can finish loading after the form is shown: fill the name and email in then, but never over
  // something the seller has already typed.
  useEffect(() => {
    setForm((f) => ({
      ...f,
      name: f.name || prefill.name,
      email: f.email || prefill.email,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill.name, prefill.email]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError('');
    
    try {
      // Prepare the data for the backend
      const supportTicketData = {
        name: form.name.trim(),
        email: form.email.trim(),
        subject: form.subject.trim(),
        message: form.message.trim(),
        topic: form.helpType.trim() // Backend expects 'topic', frontend uses 'helpType'
      };

      // Validate required fields before sending
      if (!supportTicketData.name || !supportTicketData.email || !supportTicketData.subject || !supportTicketData.message || !supportTicketData.topic) {
        setError('Please fill in all required fields.');
        setIsSubmitting(false);
        return;
      }

      console.log('Submitting support ticket:', supportTicketData);

      // Send data to the backend
      const response = await axiosInstance.post('/app/support', supportTicketData);
      
      if (response.status === 201) {
        setSubmitted(true);
        // Reset form
        setForm({ name: prefill.name, email: prefill.email, subject: '', message: '', helpType: '' });
      }
    } catch (error) {
      console.error('Error submitting support ticket:', error);
      
      // Handle different types of errors
      if (error.response?.status === 401) {
        setError('Please log in to submit a support ticket.');
      } else if (error.response?.status === 400) {
        // Check if there are validation errors
        if (error.response?.data?.errors && Array.isArray(error.response.data.errors)) {
          // Extract validation error messages
          const validationErrors = error.response.data.errors.map(err => err.msg || err.message).join(', ');
          setError(`Validation error: ${validationErrors}`);
        } else if (error.response?.data?.message) {
          setError(error.response.data.message);
        } else {
          setError('Please fill in all required fields correctly.');
        }
      } else if (error.response?.data?.message) {
        setError(error.response.data.message);
      } else {
        setError('Something went wrong. Please try again or contact us directly at support@sellerqi.com');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const helpTopics = [
    "I need product optimization help", 
    "SellerQI fails to analyze my product",
    "I want to report a bug",
    "Billing and subscription questions",
    "Partnership opportunities",
    "Suggest new feature",
    "Other"
  ];

  return (
    <div className="space-y-4">
      {/* Which way to get help: one place that says when to use each */}
      <div className="bbs-card" data-testid="help-options">
        <SetHead
          title="How would you like help?"
          subtitle="Pick the one that fits. They all reach the SellerQI team."
        />
        <div className="bbs-body">
          <div className="grid md:grid-cols-3 gap-3">
            <div style={{ border: '1px dashed #3A4352', borderRadius: '7.2px', background: '#1B202A', padding: '12.6px 14.4px' }}>
              <div className="text-[0.875rem] font-semibold" style={{ color: '#F8FAFC' }}>Chat with us</div>
              <p className="bbs-muted text-[0.8125rem] mt-1 mb-2">For a quick question while you are in the app.</p>
              <button
                type="button"
                onClick={() => setChatBlocked(!openChat())}
                className="text-[0.875rem] font-semibold"
                style={{ color: '#F2686C' }}
              >
                Open chat
              </button>
              {chatBlocked && (
                <p className="text-[0.75rem] mt-1" style={{ color: '#F5A524' }}>The chat could not open. Use the form below instead.</p>
              )}
            </div>
            <div style={{ border: '1px dashed #3A4352', borderRadius: '7.2px', background: '#1B202A', padding: '12.6px 14.4px' }}>
              <div className="text-[0.875rem] font-semibold" style={{ color: '#F8FAFC' }}>Send a message</div>
              <p className="bbs-muted text-[0.8125rem] mt-1 mb-2">For something we need to look into, like a bug, a figure that looks wrong, or billing. Use the form below.</p>
              <a href="#support-form" className="text-[0.875rem] font-semibold" style={{ color: '#F2686C' }}>Go to the form</a>
            </div>
            <div style={{ border: '1px dashed #3A4352', borderRadius: '7.2px', background: '#1B202A', padding: '12.6px 14.4px' }}>
              <div className="text-[0.875rem] font-semibold" style={{ color: '#F8FAFC' }}>Book a call</div>
              <p className="bbs-muted text-[0.8125rem] mt-1 mb-2">To talk it through with a person.</p>
              <Link to={consultationPath} className="text-[0.875rem] font-semibold" style={{ color: '#F2686C' }}>Pick a time</Link>
            </div>
          </div>
        </div>
      </div>

      {/* Contact Form Section */}
      <div className="bbs-card">
        <SetHead
          title="Support"
          subtitle="Get help and support for your SellerQI account"
        />
        <div className="bbs-body">
            <h3 className="bbs-h3" style={{ fontSize: '1.125rem' }}>Send us a Message</h3>
            <p className="bbs-muted mb-4 text-[0.875rem]">
              Fill out the form below and we'll get back to you within 24 hours.
            </p>
            
            <AnimatePresence mode="wait">
              {submitted ? (
                <motion.div
                  key="success"
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                  className="bbs-empty"
                >
                  <div className="w-14 h-14 bg-[#12B76A] rounded-full flex items-center justify-center mx-auto mb-3">
                    <CheckCircle className="w-7 h-7 text-white" />
                  </div>
                  <h3 className="text-[1.125rem] font-bold text-[#F8FAFC] mb-1">Message Sent!</h3>
                  <p className="bbs-muted mb-4 text-[0.875rem]">
                    Thank you for reaching out. We've received your message and will get back to you soon.
                  </p>
                  <button
                    onClick={() => {
                      setSubmitted(false);
                      setError('');
                      setForm({ name: '', email: '', subject: '', message: '', helpType: '' });
                    }}
                    className="bbs-btn bbs-btn-gray"
                  >
                    Send Another Message
                  </button>
                </motion.div>
              ) : (
                <motion.form
                  key="form"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onSubmit={handleSubmit}
                  id="support-form"
                  className="space-y-4"
                >
                  {/* Error Message */}
                  {error && (
                    <motion.div
                      initial={{ opacity: 0, y: -10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="bbs-alert is-err"
                    >
                      <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                      <div>
                        <h4 className="font-semibold mb-1 mt-0 text-[0.875rem]">Error</h4>
                        <p className="m-0 text-[0.8125rem]">{error}</p>
                      </div>
                    </motion.div>
                  )}
                  
                  <div className="relative" ref={dropdownRef}>
                    <label className="bbs-label">
                      How can we help you? *
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                      className={`bbs-input flex items-center justify-between text-left ${
                        !form.helpType ? 'text-[#6F7887]' : 'text-[#F8FAFC]'
                      }`}
                    >
                      <span>{form.helpType || 'Select a topic...'}</span>
                      <ChevronDown 
                        className={`w-4 h-4 text-[#9AA4B2] transition-transform duration-200 ${
                          isDropdownOpen ? 'transform rotate-180' : ''
                        }`} 
                      />
                    </button>
                    
                    <AnimatePresence>
                      {isDropdownOpen && (
                        <motion.div
                          initial={{ opacity: 0, y: -10 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -10 }}
                          transition={{ duration: 0.2 }}
                          className="absolute z-50 w-full mt-2 bg-[#151922] border border-[#2E3542] rounded-lg shadow-lg overflow-hidden"
                        >
                          <div className="max-h-60 overflow-y-auto">
                            {helpTopics.map((topic, index) => (
                              <button
                                key={index}
                                type="button"
                                onClick={() => handleTopicSelect(topic)}
                                className={`w-full px-3 py-2.5 text-left text-[0.875rem] transition-colors duration-150 ${
                                  form.helpType === topic 
                                    ? 'bg-[#E5484D] text-white hover:bg-[#DC3E42]' 
                                    : 'text-[#F8FAFC] hover:bg-[#1B202A]'
                                } ${index !== helpTopics.length - 1 ? 'border-b border-[#2E3542]' : ''}`}
                              >
                                {topic}
                              </button>
                            ))}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                    
                    {/* Hidden input for form validation */}
                    <input
                      type="hidden"
                      name="helpType"
                      value={form.helpType}
                      required
                    />
                  </div>
                  
                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="bbs-label">
                        Name *
                      </label>
                      <input
                        type="text"
                        name="name"
                        value={form.name}
                        onChange={handleChange}
                        required
                        className="bbs-input"
                        placeholder="Your full name"
                      />
                    </div>
                    <div>
                      <label className="bbs-label">
                        Email *
                      </label>
                      <input
                        type="email"
                        name="email"
                        value={form.email}
                        onChange={handleChange}
                        required
                        className="bbs-input"
                        placeholder="your.email@example.com"
                      />
                    </div>
                  </div>
                  
                  <div>
                    <label className="bbs-label">
                      Subject *
                    </label>
                    <input
                      type="text"
                      name="subject"
                      value={form.subject}
                      onChange={handleChange}
                      required
                      className="bbs-input"
                      placeholder="Brief description of your inquiry"
                    />
                  </div>
                  
                  <div>
                    <label className="bbs-label">
                      Message *
                    </label>
                    <textarea
                      name="message"
                      value={form.message}
                      onChange={handleChange}
                      required
                      rows={5}
                      className="bbs-input resize-y"
                      placeholder="Please provide as much detail as possible..."
                    />
                  </div>
                  
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="bbs-btn bbs-btn-primary w-full"
                    style={{ height: 44, fontSize: '0.875rem' }}
                  >
                    {isSubmitting ? (
                      <>
                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                        Sending...
                      </>
                    ) : (
                      <>
                        Send Message
                        <Send className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </motion.form>
              )}
            </AnimatePresence>
        </div>
      </div>

      {/* Use Cases */}
      <div className="bbs-card">
        <div className="bbs-body">
          <div className="text-center mb-4">
            <h3 className="bbs-title" style={{ fontSize: '1.125rem' }}>
              Need Quick Answers?
            </h3>
            <p className="bbs-muted mb-4 text-[0.875rem]">
              Discover how SellerQI can help you optimize your Amazon business and drive growth.
            </p>
            
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <a
                href="https://www.sellerqi.com/use-cases"
                target="_blank"
                rel="noopener noreferrer"
                className="bbs-btn bbs-btn-primary no-underline"
              >
                View Use Cases
                <ArrowRight className="w-4 h-4" />
              </a>
              <Link
                to={consultationPath}
                className="bbs-btn bbs-btn-gray no-underline"
              >
                Book a call
              </Link>
            </div>
          </div>

          {/* Use Cases Preview */}
          <div className="grid md:grid-cols-3 gap-4">
            {[
              {
                title: "Account Health Monitoring",
                description: "Stay ahead of account health issues and avoid penalties with real-time monitoring and early alerts."
              },
              {
                title: "PPC Optimization",
                description: "Reduce wasted spend, identify high-performing keywords, and optimize your campaigns for better ROI."
              },
              {
                title: "Profitability Analysis",
                description: "Get detailed per-ASIN profitability breakdowns to focus on winners and fix underperformers."
              }
            ].map((useCase, index) => (
              <div
                key={index}
                className="bbs-box bbs-box-hover"
                style={{ padding: 14.4 }}
              >
                <h4 className="font-semibold text-[#F8FAFC] mb-2 mt-0 text-[1rem]">{useCase.title}</h4>
                <p className="bbs-muted m-0 text-[0.875rem] leading-relaxed">{useCase.description}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Support;