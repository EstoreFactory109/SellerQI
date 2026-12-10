import React from 'react';
import '../../settings.css';

export default function FooterActions({ leftLabel, onLeft, rightLabel, onRight, rightDisabled, rightLoading, rightVariant = 'primary' }) {
  const rightClasses = rightVariant === 'destructive'
    ? 'bg-[#E5484D] hover:bg-[#DC3E42] text-white'
    : 'bg-[#E5484D] hover:bg-[#DC3E42] text-white';

  return (
    <div className="flex gap-3 mt-6">
      {leftLabel && (
        <button
          type="button"
          onClick={onLeft}
          className="bbs-btn bbs-btn-gray flex-1" style={{ padding: '9.9px 14.4px', fontSize: '0.875rem' }}
        >
          {leftLabel}
        </button>
      )}
      <button
        type="button"
        onClick={onRight}
        disabled={rightDisabled || rightLoading}
        className={`flex-1 py-2.5 px-4 rounded-lg text-[0.875rem] font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 ${rightClasses}`}
      >
        {rightLoading && <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
        {rightLabel}
      </button>
    </div>
  );
}
