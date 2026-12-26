import { useEffect, useRef } from "react";
import type { BalanceSuggestion } from "./api";
import type { FixAction } from "./fixes";
import { animate } from "./motion";

/** What works comes first. The headline has already said what is wrong. */
const ORDER = ["salary_fix", "salary", "value"];
const rank = (s: BalanceSuggestion) => (ORDER.includes(s.category) ? ORDER.indexOf(s.category) : ORDER.length);

/** Whether the suggestions answer a trade that fails or favors one team, so they belong right under the verdict. */
export const needsFixing = (status: string, ideas: BalanceSuggestion[]) =>
  status === "not_allowed" || ideas.some((s) => s.category === "value");

/** Ideas for the trade. Those that name exact assets have a button that adds them. */
export function Suggestions({
  ideas,
  failing,
  names,
  onApply,
  paused,
}: {
  ideas: BalanceSuggestion[];
  failing: boolean;
  /** The assets of an action, in words. */
  names: (action: FixAction) => string;
  onApply: (action: FixAction) => void;
  /** The ideas are for the trade before the last change, so their buttons wait. */
  paused: boolean;
}) {
  const sorted = [...ideas].sort((a, b) => rank(a) - rank(b));
  return (
    <section>
      <h2 className="heading">{failing ? "Ways to fix it" : "Ways to balance it"}</h2>
      <ul className="mt-5 grid gap-x-16 gap-y-7 lg:grid-cols-2">
        {sorted.map((s, i) => (
          <li key={i}>
            <h3 className="text-lg font-semibold">{s.title}</h3>
            <p className="mt-1 max-w-prose text-ink2">{s.detail}</p>
            {s.action && (
              <button
                type="button"
                // Not `disabled`, which would drop the focus of someone using the keyboard.
                aria-disabled={paused}
                onClick={() => !paused && onApply(s.action!)}
                className={`mt-3 min-h-11 rounded-md bg-action px-4 text-base font-semibold text-onaction max-sm:w-full ${paused ? "cursor-default opacity-60" : "hover:opacity-90"}`}
              >
                Send {names(s.action)} to {s.action.to}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export type UndoLine = { id: number; text: string; onUndo: () => void };

/** What the buttons have added so far, each with a way back. */
export function AppliedFixes({ lines }: { lines: UndoLine[] }) {
  return (
    <ul>
      {lines.map((line) => (
        <Applied key={line.id} {...line} />
      ))}
    </ul>
  );
}

function Applied({ text, onUndo }: UndoLine) {
  const row = useRef<HTMLLIElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The button that was pressed goes away with its suggestion, so focus moves to the way back.
    undo.current!.focus({ preventScroll: true });
    animate(row.current!, "swap", { from: { opacity: 0 }, to: { opacity: 1 } });
  }, []);
  return (
    <li ref={row} className="flex flex-wrap items-center gap-x-4">
      <span className="text-base font-semibold">{text}</span>
      <button
        ref={undo}
        type="button"
        onClick={onUndo}
        aria-label={`Undo: ${text}`}
        className="min-h-11 text-base font-semibold text-accent underline"
      >
        Undo
      </button>
    </li>
  );
}
