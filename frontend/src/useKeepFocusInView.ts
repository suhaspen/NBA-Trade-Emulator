import { useEffect, type RefObject } from "react";

/** Whether all of an element is between the team switcher and the deal bar. */
function inView(el: Element): boolean {
  const { top, bottom } = el.getBoundingClientRect();
  const height = (name: string) => parseFloat(document.documentElement.style.getPropertyValue(name)) || 0;
  const switcher = document.querySelector("[data-team-switcher]");
  const sticky = switcher !== null && getComputedStyle(switcher).position === "sticky";
  return top >= (sticky ? height("--team-switcher") : 0) && bottom <= window.innerHeight - height("--deal-bar");
}

/**
 * Keeps what has focus on the screen when an answer or a sent asset adds lines above it. It never
 * scrolls back to something the person has scrolled away from.
 */
export function useKeepFocusInView(page: RefObject<HTMLElement>) {
  useEffect(() => {
    const focused = () => {
      const el = document.activeElement;
      return el && el !== document.body && page.current?.contains(el) ? el : null;
    };
    let seen = false;
    const note = () => {
      const el = focused();
      seen = el !== null && inView(el);
    };
    const observer = new ResizeObserver(() => {
      const el = focused();
      if (seen && el && !inView(el)) el.scrollIntoView({ block: "nearest" });
      note();
    });
    observer.observe(page.current!);
    const bar = document.querySelector('[aria-label="The deal"]');
    if (bar) observer.observe(bar);
    document.addEventListener("focusin", note);
    document.addEventListener("scroll", note, { passive: true });
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", note);
      document.removeEventListener("scroll", note);
    };
  }, []);
}
