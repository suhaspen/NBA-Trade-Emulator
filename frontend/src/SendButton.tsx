import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { animate } from "./motion";
import { NBA_TEAM_NAMES } from "./teamMeta";
import { FadeOnChange } from "./VerdictLine";

const BUTTON =
  "min-h-11 whitespace-nowrap rounded-md px-3 text-base font-semibold text-accent transition-transform duration-[--motion-press] hover:bg-panel active:scale-95 motion-reduce:transform-none";

/** Least space between the menu and the edge of the screen or the deal bar, in px. */
const GAP = 8;

/** A keyboard or screen reader click has no pointer behind it. */
const byPointer = (e: { detail: number }) => e.detail > 0;

/** Sends a player, or takes him back. With several teams to choose from it opens a menu of them. */
export function SendButton({
  name,
  sent,
  others,
  colors,
  onSend,
  onUndo,
}: {
  name: string;
  sent: boolean;
  others: string[];
  colors: Record<string, string>;
  /** `pointer` is false for a keyboard choice, which should not be animated. */
  onSend: (to: string, pointer: boolean) => void;
  onUndo: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ pointer: boolean } | null>(null);
  const choose = !sent && others.length > 1;
  const label = sent ? "Undo" : choose ? "Send" : `Send to ${others[0]}`;

  const close = () => {
    setMenu(null);
    button.current?.focus({ preventScroll: true });
  };

  return (
    <div>
      {/* One button for both, so that focus stays put when it changes. */}
      <button
        ref={button}
        type="button"
        aria-haspopup={choose ? "menu" : undefined}
        aria-expanded={choose ? menu !== null : undefined}
        onClick={(e) => {
          if (sent) onUndo();
          else if (!choose) onSend(others[0]!, byPointer(e));
          else setMenu(menu ? null : { pointer: byPointer(e) });
        }}
        className={BUTTON}
      >
        <FadeOnChange value={label}>{label}</FadeOnChange>
        <span className="sr-only">: {name}</span>
      </button>
      {choose && menu && (
        <Menu
          label={`Send ${name} to`}
          teams={others}
          colors={colors}
          pointer={menu.pointer}
          button={button.current!}
          onClose={close}
          onLeave={() => setMenu(null)}
          onChoose={(to, pointer) => {
            close();
            onSend(to, pointer);
          }}
        />
      )}
    </div>
  );
}

function Menu({
  label,
  teams,
  colors,
  pointer,
  button,
  onClose,
  onLeave,
  onChoose,
}: {
  label: string;
  teams: string[];
  colors: Record<string, string>;
  pointer: boolean;
  button: HTMLElement;
  /** Closes it and puts focus back on the button. */
  onClose: () => void;
  /** Closes it because the person went elsewhere. */
  onLeave: () => void;
  onChoose: (to: string, pointer: boolean) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; height: number; above: boolean } | null>(null);

  /** Under the button, or over it when the deal bar leaves no room below. */
  const putByButton = () => {
    const { offsetWidth: width, offsetHeight: height } = el.current!;
    const { top, bottom, right } = button.getBoundingClientRect();
    const bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--deal-bar")) || 0;
    const above = bottom + height + GAP > window.innerHeight - bar && top - height >= GAP;
    setPlace({ left: Math.max(GAP, right - width), top: above ? top - height : bottom, height, above });
  };

  useLayoutEffect(() => {
    const menu = el.current!;
    // On top of everything, so that the edge of the team's panel does not cut it off.
    menu.setAttribute("popover", "manual");
    menu.showPopover?.();
    putByButton();
    menu.querySelector("button")!.focus({ preventScroll: true });
    if (pointer) animate(menu, "enter", { from: { opacity: 0, transform: "scale(0.96)" }, to: { opacity: 1, transform: "none" } });
  }, []);

  useEffect(() => {
    const leave = (e: PointerEvent) => {
      const at = e.target as Node;
      if (!el.current?.contains(at) && !button.contains(at)) onLeave();
    };
    const moved = () => {
      const { top, bottom } = button.getBoundingClientRect();
      if (bottom < 0 || top > window.innerHeight) onLeave();
      else putByButton();
    };
    document.addEventListener("pointerdown", leave);
    document.addEventListener("scroll", moved);
    window.addEventListener("resize", moved);
    return () => {
      document.removeEventListener("pointerdown", leave);
      document.removeEventListener("scroll", moved);
      window.removeEventListener("resize", moved);
    };
  });

  const onKeyDown = (e: KeyboardEvent) => {
    const items = [...el.current!.querySelectorAll("button")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1 + items.length, Home: 0, End: items.length - 1 }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      items[next % items.length]!.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      // Tab goes on from the button.
      if (e.key === "Escape") e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      ref={el}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`fixed m-0 w-64 overflow-y-auto rounded-md border border-line bg-canvas p-0 py-1 text-left text-ink shadow-[0_4px_20px_rgb(0_0_0/0.22)] ${place?.above ? "origin-bottom-right" : "origin-top-right"}`}
      // The deal bar can grow while this is open, so CSS keeps the menu clear of it.
      style={{
        inset: "auto",
        maxHeight: `calc(100dvh - var(--deal-bar, 0px) - ${2 * GAP}px)`,
        ...(place && {
          left: place.left,
          top: `max(${GAP}px, min(${place.top}px, calc(100dvh - var(--deal-bar, 0px) - ${place.height + GAP}px)))`,
        }),
      }}
    >
      <p className="px-3 py-2 text-sm text-muted" aria-hidden>
        {label}
      </p>
      {teams.map((team) => (
        <button
          key={team}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={(e) => onChoose(team, byPointer(e))}
          className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-base hover:bg-panel focus-visible:-outline-offset-2"
        >
          <span className="size-4 shrink-0 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: colors[team] }} aria-hidden />
          <span className="font-semibold">{team}</span>
          <span className="truncate text-sm text-muted">{NBA_TEAM_NAMES[team]}</span>
        </button>
      ))}
    </div>
  );
}
