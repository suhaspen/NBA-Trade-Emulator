import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { apronShort, type Apron, type ApronScale } from "./apron";
import { MiniLadder } from "./ApronLadder";
import { animate } from "./motion";
import { millions } from "./results";
import type { Face } from "./dealState";
import { FadeOnChange, VerdictLine } from "./VerdictLine";

/** One team's side of the deal, as the bar shows it. */
export type DealTeam = {
  label: string;
  color: string;
  /** Names of what it gets. */
  gets: string[];
  /** From the last check, in $M of known salary; absent until there is one for this deal. */
  salary?: {
    in: number;
    inUnknown: boolean;
    out: number;
    outUnknown: boolean;
    muted: boolean;
    /** Absent for a season whose aprons are not published. */
    apron?: Apron & { scale: ApronScale };
  };
};

/** How many names fit in a team's block before the rest are counted. */
const NAMES = (teams: number) => (teams <= 2 ? 4 : teams <= 4 ? 2 : 1);

const COLUMNS: Record<number, string> = {
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
  5: "grid-cols-3",
  6: "grid-cols-3",
  7: "grid-cols-4",
  8: "grid-cols-4",
};

/** The deal and its verdict, always in view along the bottom. The whole deal opens in a sheet. */
export function DealBar({
  face,
  pending,
  teams,
  onReasons,
  onRetry,
}: {
  face: Face;
  /** An answer is on its way. */
  pending: boolean;
  teams: DealTeam[];
  onReasons: () => void;
  onRetry: () => void;
}) {
  const bar = useRef<HTMLElement>(null);
  const [open, setOpen] = useState<{ pointer: boolean } | null>(null);
  /** A keyboard click has no pointer behind it, and what it opens shows at once. */
  const openDeal = (e: { detail: number }) => setOpen({ pointer: e.detail > 0 });

  // The page needs to know how much the bar covers. index.css and App.tsx use it.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const observer = new ResizeObserver(() =>
      root.style.setProperty("--deal-bar", `${bar.current?.offsetHeight ?? 0}px`),
    );
    observer.observe(bar.current!);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--deal-bar");
    };
  }, []);

  return (
    <section
      ref={bar}
      aria-label="The deal"
      className="fixed inset-x-0 bottom-0 z-20 bg-canvas pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_rgb(0_0_0/0.22)]"
    >
      <VerdictLine face={face} onReasons={onReasons}>
        <Retry
          face={face}
          pending={pending}
          onRetry={onRetry}
          className="my-1.5 min-h-11 shrink-0 self-center rounded-md bg-white px-4 text-base font-semibold text-idlefill focus-visible:outline-white aria-disabled:opacity-70"
        />
        <button
          type="button"
          aria-label="Open the deal"
          onClick={openDeal}
          className="hidden w-11 shrink-0 items-center justify-center focus-visible:-outline-offset-4 focus-visible:outline-current short:max-lg:flex"
        >
          <Chevron />
        </button>
        <button
          type="button"
          onClick={openDeal}
          className="shrink-0 text-base font-semibold underline underline-offset-4 focus-visible:-outline-offset-4 focus-visible:outline-current max-lg:hidden"
        >
          Open the deal
        </button>
      </VerdictLine>

      <div className={`grid text-white max-lg:hidden short:hidden ${COLUMNS[teams.length]}`}>
        {teams.map((t) => (
          <TeamBlock key={t.label} team={t} count={teams.length} />
        ))}
      </div>

      <button
        type="button"
        onClick={openDeal}
        className="flex min-h-12 w-full items-stretch text-left text-white focus-visible:-outline-offset-4 focus-visible:outline-white short:hidden lg:hidden"
      >
        <span className="sr-only">Open the deal. </span>
        {teams.map((t) => (
          <SmallBlock key={t.label} team={t} count={teams.length} />
        ))}
        <span className="flex w-11 shrink-0 items-center justify-center bg-idlefill">
          <Chevron />
        </span>
      </button>

      {open && (
        <DealSheet
          face={face}
          pending={pending}
          pointer={open.pointer}
          teams={teams}
          onClose={() => setOpen(null)}
          onReasons={onReasons}
          onRetry={onRetry}
        />
      )}
    </section>
  );
}

const Chevron = () => (
  <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
    <path d="M5 15l7-7 7 7" />
  </svg>
);

/** "Check again" after a failed check. It stays until the answer is in, then leaves its focus to the verdict. */
function Retry({ face, pending, onRetry, className }: { face: Face; pending: boolean; onRetry: () => void; className: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const [asked, setAsked] = useState(false);
  useLayoutEffect(() => {
    if (!asked || pending) return;
    if (!face.canRetry && document.activeElement === button.current) {
      // Without a verdict to open there is still the deal. A hidden button does not take focus.
      const near = ["[data-verdict]", "section, dialog"].flatMap((s) => [...button.current!.closest(s)!.querySelectorAll("button")]);
      near.find((b) => b !== button.current && (b.focus(), document.activeElement === b));
    }
    setAsked(false);
  }, [asked, pending, face.canRetry]);
  if (!face.canRetry && !asked) return null;
  return (
    <button
      ref={button}
      type="button"
      aria-disabled={pending}
      onClick={() => {
        if (pending) return;
        onRetry();
        setAsked(true);
      }}
      className={className}
    >
      Check again
    </button>
  );
}

function TeamBlock({ team: t, count }: { team: DealTeam; count: number }) {
  const shown = t.gets.slice(0, NAMES(count));
  const more = t.gets.length - shown.length;
  const compact = count > 4;
  return (
    <div
      className={`flex min-w-0 justify-between gap-x-6 px-4 sm:px-8 ${count > 2 ? "flex-col" : "items-end"} ${compact ? "py-2" : "min-h-24 py-3"}`}
      style={{ backgroundColor: t.color }}
    >
      <div className="min-w-0">
        <h3 className="text-base font-semibold">{t.label} gets</h3>
        {/* Where a player's name lands when he joins the deal. */}
        <ul
          data-deal-gets={t.label}
          className={`flex flex-wrap gap-x-4 font-display font-extrabold leading-tight ${compact ? "text-xl" : count > 2 ? "text-2xl" : "text-3xl"}`}
        >
          {t.gets.length === 0 && <li>Nothing yet</li>}
          {shown.map((name, i) => (
            <li key={i} className="max-w-full truncate">
              {name}
            </li>
          ))}
          {more > 0 && <li>and {more} more</li>}
        </ul>
      </div>
      <Money team={t} height={compact ? 3.5 : 4.25} compact={compact} right={count <= 2} />
    </div>
  );
}

/** The salary each way and where that leaves the team against the aprons. */
function Money({ team, height, compact = false, right = false }: { team: DealTeam; height: number; compact?: boolean; right?: boolean }) {
  const s = team.salary;
  if (!s) return null;
  const words = s.apron && apronShort(s.apron);
  return (
    <div className={`flex items-end justify-between gap-x-4 ${right ? "shrink-0 text-right" : ""}`}>
      <div>
        <Salary team={team} />
        {words && (
          <p className={compact ? "sr-only" : "text-base font-semibold tabular-nums"}>
            <FadeOnChange value={words}>{words}</FadeOnChange>
          </p>
        )}
      </div>
      {s.apron && (
        <div className={`${s.muted ? "opacity-70" : ""} ${compact ? "-mt-8" : ""}`}>
          <MiniLadder apron={s.apron} scale={s.apron.scale} height={height} />
        </div>
      )}
    </div>
  );
}

/** On a phone: the first name with two teams, and a count with more. A sent name lands here too. */
function SmallBlock({ team: t, count }: { team: DealTeam; count: number }) {
  const more = t.gets.length - 1;
  const apron = t.salary?.apron;
  return (
    <span
      className={`flex min-w-0 flex-1 items-center justify-between gap-2 py-1.5 ${count > 4 ? "px-1 text-center" : "px-4"}`}
      style={{ backgroundColor: t.color }}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">
          {t.label}
          <span className={count > 2 ? "sr-only" : ""}> gets</span>
        </span>
        <span data-deal-gets={t.label} className="flex gap-1.5 font-display text-xl font-extrabold leading-none max-[20rem]:text-base">
          {count === 2 ? (
            <>
              <span className="truncate">{t.gets[0] ?? "Nothing yet"}</span>
              {more > 0 && <span className="shrink-0">+{more}</span>}
            </>
          ) : (
            <span className={count > 4 ? "w-full" : ""}>{t.gets.length}</span>
          )}
        </span>
      </span>
      {/* With more teams there is no room for it, but the open deal has it. */}
      {apron && count <= 3 && (
        <span className={t.salary!.muted ? "opacity-70" : ""}>
          <MiniLadder apron={apron} scale={apron.scale} height={2.25} />
        </span>
      )}
    </span>
  );
}

function Salary({ team: { salary: s } }: { team: DealTeam }) {
  if (!s) return null;
  const amount = (known: number, unknown: boolean) =>
    unknown ? (known > 0 ? `${millions(known)} plus unknown` : "unknown") : millions(known);
  const [getting, sending] = [amount(s.in, s.inUnknown), amount(s.out, s.outUnknown)];
  return (
    <p className="shrink-0 text-base font-semibold tabular-nums">
      Salary in <FadeOnChange value={getting}>{getting}</FadeOnChange>, out{" "}
      <FadeOnChange value={sending}>{sending}</FadeOnChange>
    </p>
  );
}

/** How far the sheet fades as it comes and goes: only when reduced motion takes its slide away. */
const faded = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1);

function DealSheet({
  face,
  pending,
  pointer,
  teams,
  onClose,
  onReasons,
  onRetry,
}: {
  face: Face;
  pending: boolean;
  /** Opened with a pointer, so it slides in. */
  pointer: boolean;
  teams: DealTeam[];
  onClose: () => void;
  onReasons: () => void;
  onRetry: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closing = useRef(false);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    if (pointer) animate(el, "enter", { from: { transform: "translateY(100%)", opacity: faded() }, to: { opacity: 1 } });
    return () => el.close();
  }, []);

  const close = (slide: boolean) => {
    if (closing.current) return;
    closing.current = true;
    const leaving =
      slide && animate(dialog.current!, "leave", { from: { opacity: 1 }, to: { transform: "translateY(100%)", opacity: faded() } });
    const end = () => {
      // Closing it while it is still on the page gives focus back to the button that opened it.
      dialog.current?.close();
      onClose();
    };
    if (leaving) leaving.onfinish = end;
    else end();
  };

  return (
    <dialog
      ref={dialog}
      aria-label="The deal"
      onCancel={(e) => {
        e.preventDefault();
        close(false);
      }}
      className="m-0 mt-auto h-dvh max-h-none w-full max-w-none flex-col bg-canvas p-0 text-ink backdrop:bg-black/50 open:flex lg:h-fit lg:max-h-[85dvh]"
    >
      <div className="flex items-center justify-between px-4 py-2 sm:px-8">
        <h2 className="heading">The deal</h2>
        <button type="button" onClick={(e) => close(e.detail > 0)} className="min-h-11 rounded-md px-3 text-base font-semibold text-accent hover:bg-panel">
          Close
        </button>
      </div>
      <div
        role="region"
        aria-label="What each team gets"
        className="grid flex-1 auto-rows-fr overflow-y-auto text-white focus-visible:-outline-offset-4 focus-visible:outline-white lg:grid-cols-2"
      >
        {teams.map((t) => (
          <section key={t.label} className="px-4 py-4 sm:px-8" style={{ backgroundColor: t.color }}>
            <h3 className="text-lg font-semibold">{t.label} gets</h3>
            <ul className={`font-display font-extrabold leading-tight ${teams.length === 2 && t.gets.length <= 3 ? "text-5xl" : "text-3xl"}`}>
              {t.gets.length === 0 && <li>Nothing yet</li>}
              {t.gets.map((name, i) => (
                <li key={i} className="break-words">
                  {name}
                </li>
              ))}
            </ul>
            <div className="mt-2">
              <Money team={t} height={5} />
            </div>
          </section>
        ))}
      </div>
      <VerdictLine
        face={face}
        onReasons={() => {
          // The page behind cannot take focus until the sheet is gone.
          dialog.current!.close();
          onClose();
          onReasons();
        }}
      >
        <Retry
          face={face}
          pending={pending}
          onRetry={onRetry}
          className="min-h-11 shrink-0 font-semibold underline focus-visible:-outline-offset-2 focus-visible:outline-white aria-disabled:opacity-70"
        />
      </VerdictLine>
    </dialog>
  );
}
