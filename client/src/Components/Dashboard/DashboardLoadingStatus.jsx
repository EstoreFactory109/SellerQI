import React, { useEffect, useState } from 'react'

// After this long, the line adds that large accounts take longer, so a slow load never looks stuck.
export const SLOW_LOAD_MS = 15000

/**
 * What the Dashboard's loading line says. Pure, so the wording is tested without timers.
 *
 * sections: [{ key, label, ready, failed }]. A failed section counts as settled, so the line never
 *   says "Loading" forever when a request has failed.
 * isUpdate: the first load has finished and the seller changed the date range since.
 * rangeLabel: the window being loaded, e.g. "Nov 1, 2026 - Nov 30, 2026".
 */
export function describeDashboardLoading({ sections = [], isUpdate = false, rangeLabel = '', elapsedMs = 0 }) {
  const settled = sections.filter((s) => s.ready || s.failed).length
  const failed = sections.some((s) => s.failed)
  const total = sections.length
  if (total === 0 || settled === total) {
    return failed
      ? { visible: true, busy: false, text: 'Some figures could not load. Refresh the page to try again.', hint: null }
      : { visible: false, busy: false, text: '', hint: null }
  }
  const text = isUpdate
    ? `Updating figures for ${rangeLabel || 'the selected dates'}…`
    : total > 1 ? `Loading your data… ${settled} of ${total} sections ready` : 'Loading your data…'
  return {
    visible: true,
    busy: true,
    text,
    hint: elapsedMs >= SLOW_LOAD_MS ? 'Large accounts can take up to a minute.' : null,
  }
}

/**
 * One line under the page title saying the figures are on their way, so the grey placeholder boxes
 * do not read as missing data. Hidden once everything has loaded.
 */
export default function DashboardLoadingStatus({ sections, isUpdate = false, rangeLabel = '' }) {
  const pending = sections.some((s) => !s.ready && !s.failed)
  const [startedAt, setStartedAt] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())

  // The slow-load hint counts from when the current load (first open or a date change) started.
  useEffect(() => {
    if (!pending) return undefined
    const t0 = Date.now()
    setStartedAt(t0)
    setNow(t0)
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [pending, isUpdate, rangeLabel])

  const state = describeDashboardLoading({ sections, isUpdate, rangeLabel, elapsedMs: now - startedAt })
  if (!state.visible) return null

  return (
    <div
      role='status'
      aria-live='polite'
      className='mb-[14px] flex items-center gap-2 flex-wrap text-[0.8125rem] text-[#9AA4B2]'
    >
      {state.busy ? (
        <span
          aria-hidden='true'
          className='inline-block w-3 h-3 rounded-full border-2 border-[#3A4352] border-t-[#60A5FA] animate-spin'
        />
      ) : null}
      <span className={state.busy ? '' : 'text-[#F59E0B]'}>{state.text}</span>
      {state.hint ? <span className='text-[#6B7280]'>{state.hint}</span> : null}
    </div>
  )
}
