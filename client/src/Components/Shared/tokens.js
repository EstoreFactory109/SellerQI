import { BRAND, SURFACE, TEXT } from '../../styles/tokens.js';

// Redesign design tokens (SellerQI Redesign — Design Documentation, section 1.3/1.4).
// Kept as plain JS (not Tailwind config) so this library stays self-contained
// and doesn't require touching the app's existing tailwind.config.js / index.css.

export const COLORS = {
  bgBase: SURFACE.appBg,
  surface: SURFACE.surface,
  surfaceElevated: SURFACE.surfaceRaised,
  border: SURFACE.border,
  borderStrong: SURFACE.borderStrong,
  textPrimary: TEXT.primary,
  textSecondary: TEXT.secondary,
  textMuted: TEXT.disabled,
  good: BRAND.success,
  watch: BRAND.warning,
  fix: BRAND.error,
  setup: BRAND.info,
  accent: BRAND.primary,
};

export const STATUS = {
  GOOD: 'good',
  WATCH: 'watch',
  FIX: 'fix',
  SETUP: 'setup',
};

// Word label always pairs with color + icon (never color alone) per the
// three-tier status rule — keeps this accessible to color-blind users.
const STATUS_CONFIG = {
  [STATUS.GOOD]: { label: 'Good', color: COLORS.good, bg: 'rgba(18,183,106,0.14)', icon: '●' },
  [STATUS.WATCH]: { label: 'Watch', color: COLORS.watch, bg: 'rgba(245,165,36,0.14)', icon: '⚑' },
  [STATUS.FIX]: { label: 'Fix', color: COLORS.fix, bg: 'rgba(229,72,77,0.14)', icon: '▲' },
  [STATUS.SETUP]: { label: 'Set up', color: COLORS.setup, bg: 'rgba(46,144,250,0.14)', icon: '◆' },
};

export const getStatusConfig = (status) => STATUS_CONFIG[status] || STATUS_CONFIG[STATUS.SETUP];

export const TYPOGRAPHY = {
  pageTitle: 'text-2xl font-semibold leading-8 tracking-tight',
  sectionTitle: 'text-lg font-semibold leading-6 tracking-tight',
  kpiValue: 'text-[1.875rem] leading-9 font-bold tracking-tight tabular-nums',
  cardLabel: 'text-xs font-semibold uppercase tracking-wide',
  body: 'text-sm leading-5',
  caption: 'text-xs leading-4',
};
