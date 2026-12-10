import React from 'react';
import { motion } from 'framer-motion';

export default function FeedbackTextarea({ value, onChange, placeholder }) {
  return (
    <motion.textarea
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      transition={{ duration: 0.25 }}
      rows={4}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full px-3 py-2 rounded-lg border border-[#2E3542] bg-[#1B202A] text-[0.875rem] text-gray-100 placeholder-gray-500 focus:outline-none focus:border-[#E5484D] focus:ring-2 focus:ring-[#E5484D]/20 resize-y"
    />
  );
}
