import React, { useState } from 'react';
import { Receipt, Loader2 } from 'lucide-react';
import axiosInstance from '../../../config/axios.config';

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
        className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${active ? 'bg-blue-600 border-blue-600 text-white' : 'border-[#2E3542] text-gray-300 hover:border-gray-500'}`}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="mt-3 p-3 bg-[#151922] rounded-xl border border-[#2E3542]" data-testid={`vat-setting-${account?.country}`}>
      <div className="flex items-center gap-2 mb-1">
        <Receipt className="w-4 h-4 text-gray-400" />
        <p className="text-xs font-medium text-gray-300">Do you get back the VAT / GST Amazon charges on its fees and ads?</p>
        {saving && <Loader2 className="w-3.5 h-3.5 animate-spin text-gray-400" />}
      </div>
      <p className="text-[11px] text-gray-500 mb-2">
        If you do, that tax is left out of your costs. If not, it counts as a cost in your profit.
      </p>
      <div className="flex gap-2">
        {option('Yes, I get it back', true)}
        {option("No, it's a cost", false)}
      </div>
      <p className="text-[11px] text-gray-500 mt-2">
        {value === null
          ? `Using the default for ${account?.country}: ${fallback ? 'reclaimed' : 'a cost'}.`
          : (
            <>
              Your choice. <button type="button" className="underline" disabled={saving} onClick={() => save(null)}>Use the default for {account?.country}</button>
            </>
          )}
      </p>
      {error && <p role="alert" className="text-[11px] text-red-400 mt-1">{error}</p>}
    </div>
  );
}
