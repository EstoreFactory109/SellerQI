import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { MessageCircle, Phone, Mail, Clock, Users, ArrowRight, Send, FileText, AlertCircle } from 'lucide-react';

const AdminSupport = () => {
  const [ticketForm, setTicketForm] = useState({
    subject: '',
    category: 'technical',
    priority: 'medium',
    description: '',
    clientAffected: ''
  });
  const [loading, setLoading] = useState(false);

  const categories = [
    { value: 'technical', label: 'Technical Issue' },
    { value: 'billing', label: 'Billing & Payments' },
    { value: 'client-management', label: 'Client Management' },
    { value: 'api', label: 'API Support' },
    { value: 'account', label: 'Account Settings' },
    { value: 'feature-request', label: 'Feature Request' }
  ];

  const priorities = [
    { value: 'low', label: 'Low', color: 'text-[#32D583] bg-[#12B76A]/10' },
    { value: 'medium', label: 'Medium', color: 'text-[#FDB022] bg-[#F79009]/10' },
    { value: 'high', label: 'High', color: 'text-[#FDB022] bg-[#F79009]/10' },
    { value: 'urgent', label: 'Urgent', color: 'text-[#F2686C] bg-[#E5484D]/10' }
  ];

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setTicketForm(prev => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    
    try {
      // TODO: Submit support ticket
      await new Promise(resolve => setTimeout(resolve, 1000)); // Simulate API call
      
      // Reset form
      setTicketForm({
        subject: '',
        category: 'technical',
        priority: 'medium',
        description: '',
        clientAffected: ''
      });
      
      alert('Support ticket submitted successfully!');
    } catch (error) {
      console.error('Error submitting ticket:', error);
      alert('Failed to submit ticket. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-8">
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6 }}
        className="bg-gradient-to-br from-[#E5484D] to-[#B92B31] rounded-[0.6906rem] p-8 text-white"
      >
        <div className="flex items-center gap-6">
          <div className="w-20 h-20 bg-white/20 backdrop-blur-sm rounded-[0.6906rem] flex items-center justify-center">
            <MessageCircle className="w-10 h-10 text-white" />
          </div>
          <div>
            <h1 className="text-3xl font-bold mb-2">Agency Support</h1>
            <p className="text-white/80 text-lg">
              Get priority support for your agency and client accounts
            </p>
          </div>
        </div>
      </motion.div>

      {/* Support Options */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, delay: 0.1 }}
        className="grid grid-cols-1 md:grid-cols-3 gap-6"
      >
        <div className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] p-6">
          <div className="w-12 h-12 bg-[#12B76A]/15 rounded-xl flex items-center justify-center mb-4">
            <MessageCircle className="w-6 h-6 text-[#32D583]" />
          </div>
          <h3 className="text-lg font-bold text-[#F8FAFC] mb-2">Live Chat</h3>
          <p className="text-[#9AA4B2] mb-4">Get instant help from our support team</p>
          <div className="flex items-center justify-between">
            <span className="text-sm text-[#32D583] font-medium">Available 24/7</span>
            <button className="text-[#32D583] hover:text-[#32D583] font-medium">
              Start Chat →
            </button>
          </div>
        </div>

        <div className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] p-6">
          <div className="w-12 h-12 bg-[#E5484D]/15 rounded-xl flex items-center justify-center mb-4">
            <Phone className="w-6 h-6 text-[#F2686C]" />
          </div>
          <h3 className="text-lg font-bold text-[#F8FAFC] mb-2">Phone Support</h3>
          <p className="text-[#9AA4B2] mb-4">Speak directly with our experts</p>
          <div className="flex items-center justify-between">
            <span className="text-sm text-[#F2686C] font-medium">Mon-Fri 9AM-6PM</span>
            <button className="text-[#F2686C] hover:text-[#F2686C] font-medium">
              Call Now →
            </button>
          </div>
        </div>

        <div className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] p-6">
          <div className="w-12 h-12 bg-[#E5484D]/15 rounded-xl flex items-center justify-center mb-4">
            <Mail className="w-6 h-6 text-[#F2686C]" />
          </div>
          <h3 className="text-lg font-bold text-[#F8FAFC] mb-2">Email Support</h3>
          <p className="text-[#9AA4B2] mb-4">Send detailed inquiries via email</p>
          <div className="flex items-center justify-between">
            <span className="text-sm text-[#F2686C] font-medium">24h response</span>
            <button className="text-[#F2686C] hover:text-[#F2686C] font-medium">
              Send Email →
            </button>
          </div>
        </div>
      </motion.div>

      {/* Create Support Ticket */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, delay: 0.2 }}
        className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] p-8"
      >
        <div className="flex items-center gap-3 mb-6">
          <FileText className="w-6 h-6 text-[#F2686C]" />
          <h2 className="text-2xl font-bold text-[#F8FAFC]">Create Support Ticket</h2>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                Subject *
              </label>
              <input
                type="text"
                name="subject"
                value={ticketForm.subject}
                onChange={handleInputChange}
                required
                className="w-full px-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D]"
                placeholder="Brief description of the issue"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                Category *
              </label>
              <select
                name="category"
                value={ticketForm.category}
                onChange={handleInputChange}
                required
                className="w-full px-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D]"
              >
                {categories.map(cat => (
                  <option key={cat.value} value={cat.value}>{cat.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                Priority *
              </label>
              <select
                name="priority"
                value={ticketForm.priority}
                onChange={handleInputChange}
                required
                className="w-full px-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D]"
              >
                {priorities.map(priority => (
                  <option key={priority.value} value={priority.value}>{priority.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                Client Affected (Optional)
              </label>
              <input
                type="text"
                name="clientAffected"
                value={ticketForm.clientAffected}
                onChange={handleInputChange}
                className="w-full px-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D]"
                placeholder="Which client is affected by this issue?"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
              Description *
            </label>
            <textarea
              name="description"
              value={ticketForm.description}
              onChange={handleInputChange}
              required
              rows={6}
              className="w-full px-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D]"
              placeholder="Please provide detailed information about the issue, including steps to reproduce, error messages, and any relevant client information..."
            />
          </div>

          <div className="bg-[#E5484D]/10 rounded-xl p-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-[#F2686C] mt-0.5" />
              <div>
                <h4 className="font-medium text-[#F2686C] mb-1">Agency Priority Support</h4>
                <p className="text-[#F2686C] text-sm">
                  As an agency customer, your tickets receive priority handling with faster response times 
                  and dedicated support for client-related issues.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm text-[#9AA4B2]">
              <Clock className="w-4 h-4" />
              <span>Expected response within 2-4 hours</span>
            </div>
            
            <button
              type="submit"
              disabled={loading}
              className="flex items-center gap-2 bg-[#E5484D] hover:bg-[#DC3E42] disabled:opacity-60 text-white px-8 py-3 rounded-lg font-medium transition-colors"
            >
              {loading ? (
                <>
                  <div className="animate-spin w-4 h-4 border-2 border-white border-t-transparent rounded-full"></div>
                  Submitting...
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  Submit Ticket
                </>
              )}
            </button>
          </div>
        </form>
      </motion.div>

      {/* Agency Support Features */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, delay: 0.3 }}
        className="bg-[#E5484D]/10 rounded-[0.6906rem] p-8"
      >
        <div className="text-center mb-8">
          <h3 className="text-2xl font-bold text-[#F8FAFC] mb-2">Agency Support Benefits</h3>
          <p className="text-[#9AA4B2]">Exclusive support features for agency customers</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          <div className="text-center">
            <div className="w-16 h-16 bg-[#E5484D]/15 rounded-[0.6906rem] flex items-center justify-center mx-auto mb-4">
              <Clock className="w-8 h-8 text-[#F2686C]" />
            </div>
            <h4 className="font-bold text-[#F8FAFC] mb-2">Priority Response</h4>
            <p className="text-[#9AA4B2] text-sm">2-4 hour response time for all tickets</p>
          </div>

          <div className="text-center">
            <div className="w-16 h-16 bg-[#E5484D]/15 rounded-[0.6906rem] flex items-center justify-center mx-auto mb-4">
              <Users className="w-8 h-8 text-[#F2686C]" />
            </div>
            <h4 className="font-bold text-[#F8FAFC] mb-2">Dedicated Team</h4>
            <p className="text-[#9AA4B2] text-sm">Specialized support team for agencies</p>
          </div>

          <div className="text-center">
            <div className="w-16 h-16 bg-[#12B76A]/15 rounded-[0.6906rem] flex items-center justify-center mx-auto mb-4">
              <Phone className="w-8 h-8 text-[#32D583]" />
            </div>
            <h4 className="font-bold text-[#F8FAFC] mb-2">Phone Support</h4>
            <p className="text-[#9AA4B2] text-sm">Direct phone line for urgent issues</p>
          </div>

          <div className="text-center">
            <div className="w-16 h-16 bg-[#F79009]/15 rounded-[0.6906rem] flex items-center justify-center mx-auto mb-4">
              <FileText className="w-8 h-8 text-[#FDB022]" />
            </div>
            <h4 className="font-bold text-[#F8FAFC] mb-2">Account Manager</h4>
            <p className="text-[#9AA4B2] text-sm">Personal account manager for onboarding</p>
          </div>
        </div>
      </motion.div>
    </div>
  );
};

export default AdminSupport;