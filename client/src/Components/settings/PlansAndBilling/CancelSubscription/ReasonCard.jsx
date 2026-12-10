import React from 'react';

export default function ReasonCard({ label, selected, onSelect }) {
  return (
    <label
      className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all duration-200 ${
        selected ? 'bg-[#E5484D]/10 border-[#E5484D]/60' : 'bg-[#1B202A] border-dashed border-[#3A4352] hover:border-[#E5484D]/60'
      }`}
    >
      <input
        type="radio"
        name="cancel-reason"
        checked={selected}
        onChange={onSelect}
        className="accent-[#E5484D] w-4 h-4"
      />
      <span className="text-[0.875rem] text-[#F8FAFC]">{label}</span>
    </label>
  );
}
