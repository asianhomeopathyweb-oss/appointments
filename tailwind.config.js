/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{astro,html,js,jsx,md,mdx,svelte,ts,tsx,vue}",
  ],
  theme: {
    extend: {
      colors: {
        'accent': '#1d4ed8',
        'accent-hover': '#1e40af',
        'accent-soft': '#eff6ff',
        'mint': '#10b981',
        'mint-soft': '#ecfdf5',
        'mint-ink': '#047857',
        'sidebar': '#0f1f3d',
        'sidebar-border': '#1e3358',
        'ink': '#0f172a',
        'ink-mute': '#64748b',
        'ink-faint': '#94a3b8',
        'hairline': '#e2e8f0',
        'canvas': '#f3f7fc',
        'canvas-subtle': '#eaf1fa',
        'surface': '#ffffff',
        'surface-hover': '#f8fafc',
        'surface-press': '#f1f5f9',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        DEFAULT: '8px',
        lg: '10px',
        xl: '12px',
        '2xl': '16px',
      },
      boxShadow: {
        card: '0 1px 2px rgba(15, 23, 42, 0.04), 0 4px 12px rgba(29, 78, 216, 0.03)',
        sheet: '0 -8px 32px rgba(15, 23, 42, 0.08)',
        panel: '0 10px 30px rgba(15, 23, 42, 0.10)',
        fab: '0 6px 20px rgba(29, 78, 216, 0.26)',
        focus: '0 0 0 3px rgba(29, 78, 216, 0.16)',
      },
    },
  },
  plugins: [],
};