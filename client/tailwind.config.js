/**
 * SellerQI wears the Bid Bison theme (see client/src/styles/bidbison-theme.md for the rules).
 *
 * Instead of editing ~1,300 Tailwind colour classes one by one, the palettes the app already
 * uses are redefined here:
 *   gray        -> Bid Bison's dark neutrals (app bg, surface, raised, border, text tiers)
 *   blue / red  -> the Bid Bison brand red (primary, hover, active); the old accent blue is gone,
 *                  and errors share the brand red exactly as they do in Bid Bison
 *   green / emerald, amber / orange -> Bid Bison's success and warning
 * Keep the hex values in step with src/styles/tokens.js.
 */

const brand = {
  50: '#FFF1F1',
  100: '#FEE4E2',
  200: '#FECDCA',
  300: '#FDA29B',
  400: '#F2686C',
  500: '#E5484D', // primary
  600: '#DC3E42', // primary hover
  700: '#B92B31', // primary active
  800: '#912126',
  900: '#7A1F23',
  950: '#4A1012',
}

const gray = {
  50: '#F8FAFC', // text primary
  100: '#F2F4F7',
  200: '#E2E8F0',
  300: '#D5DAE1', // text secondary
  400: '#9AA4B2', // text muted
  500: '#6F7887', // text disabled
  600: '#4A5363',
  700: '#2E3542', // border
  800: '#1B202A', // surface raised
  900: '#151922', // surface
  950: '#0E1116', // app background
}

const success = {
  50: '#ECFDF3',
  100: '#D1FADF',
  200: '#A6F4C5',
  300: '#6CE9A6',
  400: '#32D583',
  500: '#12B76A',
  600: '#039855',
  700: '#027A48',
  800: '#05603A',
  900: '#054F31',
  950: '#053321',
}

const warning = {
  50: '#FFFAEB',
  100: '#FEF0C7',
  200: '#FEDF89',
  300: '#FEC84B',
  400: '#FDB022',
  500: '#F79009',
  600: '#DC6803',
  700: '#B54708',
  800: '#93370D',
  900: '#7A2E0E',
  950: '#4E1D09',
}

const info = {
  50: '#EFF8FF',
  100: '#D1E9FF',
  200: '#B2DDFF',
  300: '#84CAFF',
  400: '#53B1FD',
  500: '#2E90FA',
  600: '#1570EF',
  700: '#175CD3',
  800: '#1849A9',
  900: '#194185',
  950: '#102A56',
}

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'Helvetica', 'sans-serif'],
      },
      colors: {
        gray,
        slate: gray,
        zinc: gray,
        neutral: gray,
        stone: gray,
        blue: brand,
        // Purple/indigo/violet/pink accents fold into the brand red; sky/cyan/teal into info blue.
        purple: brand,
        violet: brand,
        indigo: brand,
        fuchsia: brand,
        pink: brand,
        rose: brand,
        sky: info,
        cyan: info,
        teal: success,
        lime: success,
        red: brand,
        green: success,
        emerald: success,
        amber: warning,
        yellow: warning,
        orange: { ...warning, 400: '#FB923C', 500: '#F97316', 600: '#EA580C' },

        brand,
        primary: { DEFAULT: '#E5484D', hover: '#DC3E42', active: '#B92B31' },
        app: {
          bg: '#0E1116',
          surface: '#151922',
          raised: '#1B202A',
          muted: '#242A35',
          border: '#2E3542',
          'border-strong': '#3A4352',
        },
        status: {
          success: '#12B76A',
          warning: '#F79009',
          error: '#E5484D',
          info: '#2E90FA',
        },

        // Legacy names the app already uses (bg-surface, border-border-dark, text-content-*...).
        surface: {
          DEFAULT: '#151922',
          base: '#0E1116',
          elevated: '#1B202A',
          hover: '#242A35',
        },
        border: {
          dark: '#2E3542',
          muted: '#1B202A',
        },
        content: {
          primary: '#F8FAFC',
          secondary: '#D5DAE1',
          muted: '#9AA4B2',
        },
        accent: {
          DEFAULT: '#E5484D',
          hover: '#F2686C',
          muted: '#DC3E42',
        },
      },
      // Bid Bison draws at 90% zoom, so its radii (cards 0.85rem of a 13px root, controls 8px) render about
      // 10px and 7px. Every box (rounded-xl, rounded-2xl) is a card, every control is rounded-md / lg.
      borderRadius: {
        sm: '3px',
        DEFAULT: '5px',
        md: '7px',
        lg: '8px',
        xl: '10px',
        '2xl': '10px',
        '3xl': '14px',
      },
      // Cards carry no shadow (a border instead); only floating panels (menus, popovers, modals) do.
      boxShadow: {
        sm: 'none',
        DEFAULT: 'none',
        md: 'none',
        lg: '0 0 30px rgba(0, 0, 0, 0.18)',
        xl: '0 0 30px rgba(0, 0, 0, 0.28)',
      },
      spacing: {
        'page': '0.75rem',
        'card': '0.5rem',
      },
      keyframes: {
        'bb-stroke': {
          '0%': { fill: 'rgba(229,72,77,0)', stroke: '#E5484D', strokeDashoffset: '25%', strokeDasharray: '0 50%', strokeWidth: '2' },
          '70%': { fill: 'rgba(229,72,77,0)', stroke: '#E5484D' },
          '80%': { fill: 'rgba(229,72,77,0)', stroke: '#E5484D', strokeWidth: '3' },
          '100%': { fill: '#E5484D', stroke: 'rgba(229,72,77,0)', strokeDashoffset: '-25%', strokeDasharray: '50% 0', strokeWidth: '0' },
        },
      },
      animation: {
        'bb-stroke': 'bb-stroke 2.5s infinite alternate',
      },
    },
  },
  plugins: [],
}
