/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#0b0f14',
        panel: '#12181f',
        panel2: '#171e27',
        edge: '#232d38',
        accent: '#f5b942',
        good: '#4ade80',
        bad: '#f87171',
        info: '#60a5fa',
      },
    },
  },
  plugins: [],
};
