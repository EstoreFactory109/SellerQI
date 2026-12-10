import React, { useMemo } from 'react'
import { COLORS, CardHeading, TrendChart } from '../Shared/index.js'
import { formatCurrencyWithLocale } from '../../utils/currencyUtils.js'
import { formatDateDisplay } from '../../utils/dateUtils.js'

/**
 * Daily Total sales, PPC sales, Gross profit and Ad spend — every marketplace added together, in USD.
 *
 * Drawn with the same shared Highcharts chart as the Profitability page (TrendChart): its card, its
 * palette, its tooltip and its legend. One USD axis (two axes would let the lines and bars suggest
 * relationships that aren't there). Columns are the two revenue measures, which compare directly
 * with each other; lines are the two measures read as a trend over them: gross profit (what's kept)
 * and ad spend (what ads cost).
 */

const USD = '$'

// Order = legend order (and the order of TrendChart's palette). `kind`: 'bar' is a column, 'line' a line.
export const SERIES = [
  { key: 'totalSales', label: 'Total sales', kind: 'bar' },
  { key: 'ppcSales', label: 'PPC sales', kind: 'bar' },
  { key: 'grossProfit', label: 'Gross profit', kind: 'line' },
  { key: 'adSpend', label: 'Ad spend', kind: 'line' },
]

/** "2026-09-14" -> "Sep 14". Parsed as a plain date so the timezone can't shift the day. */
export const formatDay = (ymd) => {
  const [y, m, d] = String(ymd || '').split('-').map(Number)
  if (!y || !m || !d) return String(ymd || '')
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** Show roughly 8 date labels however many days there are. */
export const tickInterval = (count) => (count <= 10 ? 0 : Math.ceil(count / 8) - 1)

/** Drops rows that have nothing at all in them, and reports whether anything is left to draw. */
export const shapeChartData = (daily) => {
  const rows = (daily || []).filter((d) => d && d.date && SERIES.some((s) => Number(d[s.key]) !== 0 && d[s.key] !== null && d[s.key] !== undefined))
  return { rows, hasData: rows.length > 0 }
}

/** "$1,250.50" / "-$20.60" — the sign goes in front of the symbol, not after it. */
export const money = (v) => {
  const n = Number(v) || 0
  return `${n < 0 ? '-' : ''}${formatCurrencyWithLocale(Math.abs(n), USD, 2)}`
}

/** Axis tick: $950, $1.2k, -$3.4k. (A loss day pushes gross profit below zero.) */
export const compactUsd = (v) => {
  const n = Number(v) || 0
  const abs = Math.abs(n)
  const body = abs >= 1000 ? `${(abs / 1000).toFixed(abs >= 10000 ? 0 : 1)}k` : String(Math.round(abs))
  return `${n < 0 ? '-' : ''}${USD}${body}`
}

const GlobalDailyChart = ({ daily, ratesAsOf, windowsDiffer }) => {
  const { rows, hasData } = useMemo(() => shapeChartData(daily), [daily])

  // TrendChart redraws whenever these change identity, so they are built once per data set.
  const categories = useMemo(() => rows.map((r) => formatDateDisplay(r.date)), [rows])
  const series = useMemo(
    () => SERIES.map((s) => ({
      name: s.label,
      data: rows.map((r) => Number(r[s.key]) || 0),
      ...(s.kind === 'line' ? { type: 'line' } : {}),
    })),
    [rows]
  )

  const subtitle = `All marketplaces, in USD. ${ratesAsOf ? `Converted at the ECB reference rate of ${ratesAsOf}. ` : ''}${
    windowsDiffer ? 'Each marketplace uses its own data window; a day with no data for a marketplace adds nothing.' : 'A day with no data for a marketplace adds nothing.'
  }`

  return (
    <div className='rounded-[10px] border overflow-hidden h-full flex flex-col' style={{ background: COLORS.surface, borderColor: COLORS.border }}>
      <div className='px-5 py-4' style={{ borderBottom: `1px dashed ${COLORS.borderStrong}` }}>
        <CardHeading title='Daily sales, profit and ad spend' subtitle={subtitle} />
      </div>
      <div className='py-2 px-2 flex-1'>
        {hasData ? (
          <TrendChart categories={categories} series={series} formatValue={money} formatAxis={compactUsd} />
        ) : (
          <div className='min-h-[225px] flex items-center justify-center text-sm' style={{ color: COLORS.textMuted }}>
            No daily data available for this period yet.
          </div>
        )}
      </div>
    </div>
  )
}

export default GlobalDailyChart
