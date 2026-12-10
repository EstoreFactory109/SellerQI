import React, { useEffect, useRef } from 'react';

// Bid Bison's chart palette (Dashboard "Daily Performance Trend"), in series order.
export const TREND_COLORS = ['#8992d4', '#ca8787', '#98cabb', '#d8b349'];

const BG = '#151922';
const TEXT = '#9AA4B2';
const GRID = '#2E3542';
const TOOLTIP_BG = '#1B202A';

/**
 * The same Highcharts chart Bid Bison draws on its Dashboard: dark surface, grouped columns, a "Date"
 * axis title, solid grid lines, a legend under the plot and one shared tooltip over the day.
 * Sizes are Bid Bison's x 0.9, because Bid Bison draws its pages at 90% zoom.
 * Highcharts is loaded when the chart first appears, so it is not part of the main bundle.
 *
 * categories   x labels, one per day
 * series       [{ name, data, kind?, type?, breakdown? }]
 *                kind: 'currency' | 'percent' | 'number'. Give any series a kind and the chart uses Bid Bison's
 *                three y axes (numbers on the left, currency and percentages on the right, as its Dashboard does
 *                for Spend / ACoS / RoAS); without kinds there is one axis, as before.
 *                type: overrides 'column' (Bid Bison draws its fourth series as a line).
 *                breakdown: [{ name, data }] parts of this series' value; the tooltip lists them under it.
 * formatValue  (number) => string, used in the tooltip
 * formatAxis   (number) => string, used on the y axis (default: plain thousands separators)
 */
const TrendChart = ({ categories, series, formatValue, formatAxis, height = 432 }) => {
  const hostRef = useRef(null);

  useEffect(() => {
    let chart = null;
    let cancelled = false;

    const multiAxis = series.some((s) => s.kind);
    const axisOf = (kind) => (kind === 'currency' ? 1 : kind === 'percent' ? 2 : 0);
    const formatOf = (kind, v) => {
      if (kind === 'percent') return `${Number(v ?? 0).toLocaleString()}%`;
      if (kind === 'number') return Number(v ?? 0).toLocaleString();
      return formatValue ? formatValue(v) : v?.toLocaleString();
    };
    const labelStyle = { color: TEXT, fontSize: '9.9px' };
    const yAxis = multiAxis
      ? [
        { title: { text: '' }, labels: { formatter() { return this.value?.toLocaleString(); }, style: labelStyle }, gridLineColor: GRID },
        { title: { text: '' }, opposite: true, labels: { formatter() { return formatAxis ? formatAxis(this.value) : this.value?.toLocaleString(); }, style: labelStyle }, gridLineColor: GRID },
        { title: { text: '' }, opposite: true, labels: { formatter() { return `${this.value?.toLocaleString()}%`; }, style: labelStyle }, gridLineColor: GRID },
      ]
      : {
        title: { text: '' },
        labels: {
          formatter() { return formatAxis ? formatAxis(this.value) : this.value?.toLocaleString(); },
          style: labelStyle,
        },
        gridLineColor: GRID,
      };

    import('highcharts').then((mod) => {
      const Highcharts = mod.default || mod;
      if (cancelled || !hostRef.current) return;
      try {
        chart = Highcharts.chart(hostRef.current, {
          chart: { height, backgroundColor: BG },
          credits: { enabled: false },
          title: { text: '' },
          xAxis: {
            title: { text: 'Date', style: { color: TEXT, fontSize: '10.8px' } },
            categories,
            labels: { style: { color: TEXT, fontSize: '9.9px' } },
            lineColor: GRID,
            gridLineColor: GRID,
          },
          yAxis,
          legend: { itemStyle: { color: TEXT, fontSize: '10.8px' }, itemHoverStyle: { color: TEXT } },
          series: series.map((s, i) => ({
            name: s.name,
            type: s.type || 'column',
            ...(multiAxis ? { yAxis: axisOf(s.kind) } : {}),
            kind: s.kind,
            breakdown: s.breakdown,
            color: TREND_COLORS[i] || '#A52A2A',
            data: s.data,
            borderColor: BG,
            borderWidth: 2,
          })),
          tooltip: {
            useHTML: true,
            shared: true,
            backgroundColor: TOOLTIP_BG,
            borderColor: GRID,
            style: { color: TEXT, fontSize: '12.6px', padding: '9px' },
            pointFormatter() {
              const opts = this.series.userOptions || {};
              const value = formatOf(opts.kind, this.y);
              // A series made of parts (Total Sales = Organic + PPC): the parts sit indented under it.
              const parts = (opts.breakdown || []).map((b) => (
                `<span style="padding-left:14px;color:${TEXT}">\u2514 ${b.name}: <b>${formatOf(opts.kind, b.data?.[this.index])}</b></span><br/>`
              )).join('');
              return `<span style="color:${this.color}">\u25CF</span> <span>${this.series.name}</span>: <b>${value}</b><br/>${parts}`;
            },
          },
        });
      } catch (e) {
        if (import.meta.env?.DEV) console.warn('TrendChart could not draw', e);
      }
    });

    return () => {
      cancelled = true;
      if (chart) chart.destroy();
    };
  }, [categories, series, formatValue, formatAxis, height]);

  return <div ref={hostRef} style={{ minHeight: height }} data-testid="trend-chart" />;
};

export default TrendChart;
