import React, { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { Warehouse, Loader2 } from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';

function fmtDateTime(value) {
  if (!value) return '—';
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return String(value);
  }
}

function fmtNum(v) {
  return (Number(v) || 0).toLocaleString();
}

/**
 * FBA inventory summary from GET /api/fba-inventory/asin/:asin (aggregated across MSKUs for this ASIN).
 */
export default function FbaInventorySection({ asin }) {
  const [loading, setLoading] = useState(true);
  const [errorKind, setErrorKind] = useState(null);
  const [payload, setPayload] = useState(null);

  const fetchData = useCallback(async () => {
    if (!asin || !String(asin).trim()) {
      setLoading(false);
      setErrorKind('invalid');
      setPayload(null);
      return;
    }
    setLoading(true);
    setErrorKind(null);
    setPayload(null);
    try {
      const encoded = encodeURIComponent(String(asin).trim());
      const res = await axiosInstance.get(`/api/fba-inventory/asin/${encoded}`);
      const data = res?.data?.data;
      if (!data) {
        setErrorKind('empty');
        return;
      }
      setPayload(data);
    } catch (e) {
      const status = e?.response?.status;
      if (status === 404) {
        setErrorKind('not_found');
      } else {
        setErrorKind('error');
      }
    } finally {
      setLoading(false);
    }
  }, [asin]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const hasSummary =
    payload?.summary && Array.isArray(payload.items) && payload.items.length > 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay: 0.15 }}
      className="bg-[#151922] border border-[#2E3542] rounded-[0.6906rem] overflow-hidden"
    >
      <div className="border-b border-dashed border-[#3A4352] px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div className="flex items-center gap-3">
          <Warehouse className="w-5 h-5 text-[#F2686C] shrink-0" />
          <div>
            <h2 className="m-0 mb-0.5 text-[1.0563rem] leading-tight font-bold text-[#F8FAFC]">FBA inventory</h2>
            <p className="m-0 text-[0.7719rem] text-[#6F7887]">From last Amazon Inventory API sync for this marketplace</p>
          </div>
        </div>
        {payload?.marketplaceId ? (
          <span className="text-[0.75rem] text-[#6F7887]">Marketplace {payload.marketplaceId}</span>
        ) : null}
      </div>

      <div className="p-4">
        {loading && (
          <div className="flex items-center justify-center gap-2 py-8 text-[#9AA4B2] text-[0.875rem]">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading inventory…
          </div>
        )}

        {!loading && errorKind === 'not_found' && (
          <p className="text-[0.8125rem] text-[#6F7887] py-4 text-center">
            No FBA inventory snapshot for this ASIN yet. Run an inventory sync (or migration) for this marketplace, then refresh.
          </p>
        )}

        {!loading && errorKind === 'error' && (
          <p className="text-[0.8125rem] text-[#F2686C] py-4 text-center">Could not load FBA inventory. Try again later.</p>
        )}

        {!loading && errorKind === 'invalid' && (
          <p className="text-[0.8125rem] text-[#6F7887] py-4 text-center">Invalid ASIN.</p>
        )}

        {!loading && errorKind === 'empty' && (
          <p className="text-[0.8125rem] text-[#6F7887] py-4 text-center">Unexpected empty response.</p>
        )}

        {!loading && hasSummary && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {[
                { label: 'MSKUs', value: fmtNum(payload.summary.skuCount) },
                { label: 'Fulfillable', value: fmtNum(payload.summary.totalFulfillable), highlight: 'text-[#12B76A]' },
                { label: 'Total qty', value: fmtNum(payload.summary.totalQuantity) },
                { label: 'Reserved', value: fmtNum(payload.summary.totalReserved) },
                { label: 'Inbound', value: fmtNum(payload.summary.totalInbound) },
                { label: 'Unfulfillable', value: fmtNum(payload.summary.totalUnfulfillable), warn: true },
              ].map((cell) => (
                <div
                  key={cell.label}
                  className="bg-[#1B202A] border border-dashed border-[#3A4352] rounded-lg px-3 py-2.5 text-center"
                >
                  <p className="m-0 text-[0.8125rem] text-[#9AA4B2] mb-0.5">{cell.label}</p>
                  <p
                    className={`m-0 text-[1.25rem] leading-tight font-bold tabular-nums ${cell.highlight || ''} ${
                      cell.warn ? 'text-[#F5A524]' : 'text-[#F8FAFC]'
                    }`}
                  >
                    {cell.value}
                  </p>
                </div>
              ))}
            </div>

            {payload.summary?.latestFetchedAt && (
              <p className="text-[0.75rem] text-[#6F7887] mt-3">
                Last synced: {fmtDateTime(payload.summary.latestFetchedAt)}
              </p>
            )}
          </>
        )}
      </div>
    </motion.div>
  );
}
