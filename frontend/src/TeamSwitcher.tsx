import { useLayoutEffect, useRef } from "react";

/** On a small screen, chooses which team's form shows. Wider screens show them all. */
export function TeamSwitcher({
  teams,
  colors,
  shown,
  onShow,
}: {
  teams: Array<{ id: number; label: string }>;
  colors: Record<string, string>;
  shown: number;
  onShow: (id: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null);

  // It wraps with many teams, and the page must know how much it covers. index.css uses it.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty("--team-switcher", `${el.current?.offsetHeight ?? 0}px`));
    observer.observe(el.current!);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--team-switcher");
    };
  }, []);

  return (
    <div
      ref={el}
      data-team-switcher
      role="group"
      aria-label="Team to edit"
      className="sticky top-0 z-10 -mx-4 flex flex-wrap bg-canvas px-4 py-2 sm:-mx-8 sm:px-8 short:static lg:hidden"
    >
      {teams.map((t) => (
        <button
          key={t.id}
          type="button"
          aria-pressed={t.id === shown}
          onClick={() => onShow(t.id)}
          className={`min-h-11 min-w-11 flex-1 border-b-4 font-display text-xl font-extrabold ${t.id === shown ? "text-white" : "bg-panel text-ink"}`}
          style={{ borderColor: t.id === shown ? "rgb(var(--ink))" : colors[t.label], backgroundColor: t.id === shown ? colors[t.label] : undefined }}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
