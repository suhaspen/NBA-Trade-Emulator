import { defineConfig } from "vite";

/** The read-only trade page: static files with no API, for GitHub Pages. */
export default defineConfig({
  root: "viewer",
  base: "./",
  // The app's Tailwind setup does not apply here.
  css: { postcss: { plugins: [] } },
  build: { outDir: "../dist-viewer", emptyOutDir: true },
});
