/** Colors come from index.css, which sets them for each theme. */
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Sofia Sans Variable"', "system-ui", "sans-serif"],
        display: ['"Sofia Sans Extra Condensed Variable"', '"Arial Narrow"', "sans-serif"],
      },
      colors: Object.fromEntries(
        ["canvas", "panel", "field", "ink", "ink2", "muted", "line", "accent", "action", "onaction", "good", "wait", "bad", "goodfill", "waitfill", "badfill", "idlefill"].map(
          (name) => [name, token(name)],
        ),
      ),
    },
  },
  plugins: [],
};
