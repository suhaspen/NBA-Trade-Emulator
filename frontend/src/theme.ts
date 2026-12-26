export type Theme = "light" | "dark";

/** index.html reads the same key before the first paint. */
const KEY = "theme";

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Storage can be blocked. The theme then lasts until the page is reloaded.
  }
}
