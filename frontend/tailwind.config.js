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
        ["canvas", "panel", "field", "ink", "ink2", "muted", "line", "control", "accent", "action", "onaction", "good", "wait", "bad", "goodfill", "waitfill", "badfill", "idlefill"].map(
          (name) => [name, token(name)],
        ),
      ),
    },
  },
  plugins: [
    // For parts that need room for columns, however wide the window is. Goes inside a container-type: inline-size element.
    ({ addVariant }) => {
      addVariant("wide", "@container (min-width: 34rem)");
      // A phone on its side, or a page zoomed far in: what is fixed must leave room for the rest.
      addVariant("short", "@media (max-height: 30rem)");
      addVariant("narrow", "@container not (min-width: 34rem)");
    },
  ],
};
