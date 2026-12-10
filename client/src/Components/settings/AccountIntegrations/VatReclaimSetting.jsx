import React, { useState } from 'react';
import { Receipt, Loader2 } from 'lucide-react';
import axiosInstance from '../../../config/axios.config';
import '../settings.css';

/**
 * "Do you get back the VAT/GST Amazon charges on its fees and ads?" — per marketplace.
 * Yes: that tax is left out of your costs. No: it counts as a cost in your profit.
 * Not answered: the default for the country (a cost in the US, reclaimed elsewhere).
 */
export default function VatReclaimSetting({ account }) {
  const [value, setValue] = useState(typeof account?.reclaimsVat === 'boolean' ? account.reclaimsVat : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fallback = account?.defaultReclaimsVat !== false; // true = reclaimed by default
  const effective = value === null ? fallback : value;

  const save = async (next) => {
    if (saving || next === value) return;
    setSaving(true);
    setError('');
    try {
      await axiosInstance.put('/app/token/tax-reclaim', { country: account.country, region: account.region, reclaimsVat: next });
      setValue(next);
    } catch (e) {
      setError(e?.response?.status === 403 ? 'Only the account owner can change this.' : (e?.response?.data?.message || 'Could not save. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  const option = (label, isYes) => {
    const active = effective === isYes;
    return (
      <button
        type="button"
        disabled={saving}
        aria-pressed={active}
        onClick={() => save(isYes)}
        className={`flex-1 px-3 py-1.5 rounded-lg text-[0.75rem] font-semibold border transition-colors ${active ? 'bg-[#E5484D] border-[#E5484D] text-white' : 'bg-[#242A35] border-[#3A4352] text-[#D5DAE1] hover:border-[#4A5568]'}`}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="bbs-box" data-testid={`vat-setting-${account?.country}`}>
      <div className="flex items-center gap-2 mb-1">
        <Receipt className="w-4 h-4 text-[#9AA4B2]" />
        <p className="text-[0.8125rem] font-semibold text-[#F8FAFC]">Do you get back the VAT / GST Amazon charges on its fees and ads?</p>
        {saving && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#9AA4B2]" />}
      </div>
      <p className="text-[0.75rem] text-[#9AA4B2] mb-2">
        If you do, that tax is left out of your costs. If not, it counts as a cost in your profit.
      </p>
      <div className="flex gap-2">
        {option('Yes, I get it back', true)}
        {option("No, it's a cost", false)}
      </div>
      <p className="text-[0.75rem] text-[#9AA4B2] mt-2">
        {value === null
          ? `Using the default for ${account?.country}: ${fallback ? 'reclaimed' : 'a cost'}.`
          : (
            <>
              Your choice. <button type="button" className="underline text-[#F2686C] hover:text-white transition-colors" disabled={saving} onClick={() => save(null)}>Use the default for {account?.country}</button>
            </>
          )}
      </p>
      {error && <p role="alert" className="text-[0.75rem] text-[#F2686C] mt-1">{error}</p>}
    </div>
  );
}
