/**
 * Bid Bison design tokens for SellerQI (dark theme).
 *
 * The single JS source for colours used in inline styles, SVG and charts. Tailwind reads the same
 * values from tailwind.config.js and the CSS variables in index.css; change all three together.
 * Ported from Bid Bison client/src/app/theme/tokens.tsx.
 */

export const BRAND = {
  primary: '#E5484D',
  primaryHover: '#DC3E42',
  primaryActive: '#B92B31',
  primaryLight: '#F2686C', // primary as text/icon on a dark surface
  primarySoft: 'rgba(229, 72, 77, 0.12)',
  primarySoftStrong: 'rgba(229, 72, 77, 0.18)',
  success: '#12B76A',
  warning: '#F5A524', // Bid Bison's BETA amber
  error: '#E5484D',
  info: '#2E90FA',
};

export const SURFACE = {
  appBg: '#0E1116',
  surface: '#151922',
  surfaceRaised: '#1B202A',
  surfaceMuted: '#242A35',
  border: '#2E3542',
  borderStrong: '#3A4352',
  hoverBg: 'rgba(255, 255, 255, 0.06)',
};

export const TEXT = {
  primary: '#F8FAFC',
  secondary: '#D5DAE1',
  muted: '#9AA4B2',
  disabled: '#6F7887',
};

export const FONT_FAMILY = 'Inter, Helvetica, sans-serif';

export const RADIUS = { sm: '4px', md: '6px', lg: '8px', xl: '12px', xxl: '16px' };

/**
 * Charts (recharts, ApexCharts). Same look as Bid Bison's Highcharts panels: surface background,
 * muted axis text, dashed grid in the border colour, raised tooltip, soft multi-series colours
 * with the brand red leading.
 */
export const CHART = {
  bg: SURFACE.surface,
  text: TEXT.muted,
  textStrong: TEXT.primary,
  grid: SURFACE.border,
  tooltipBg: SURFACE.surfaceRaised,
  tooltipBorder: SURFACE.border,
  series: ['#E5484D', '#8992d4', '#98cabb', '#d8b349', '#ca8787', '#c483cc', '#84cc94', '#F2686C'],
  positive: BRAND.success,
  negative: BRAND.error,
  warning: BRAND.warning,
  info: BRAND.info,
};

/** Recharts <Tooltip contentStyle> / ApexCharts tooltip, kept in one place. */
export const CHART_TOOLTIP_STYLE = {
  background: CHART.tooltipBg,
  border: `1px solid ${CHART.tooltipBorder}`,
  borderRadius: RADIUS.lg,
  color: TEXT.secondary,
  fontSize: '0.75rem',
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
};
