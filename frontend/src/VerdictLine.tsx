import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { TradeRules } from "./api";
import type { Face } from "./dealState";
import { animate } from "./motion";

type Status = TradeRules["status"];

export const STATUS_FILL: Record<Status, string> = {
  allowed: "bg-goodfill",
  conditional: "bg-waitfill",
  undecided: "bg-waitfill",
  not_allowed: "bg-badfill",
};

/** Status is never told by color alone. */
const ICONS: Record<Status, string> = {
  allowed: "M4.5 12.5l5 5 10-11",
  conditional: "M12 4v10M12 18.5v1",
  undecided: "M8 8.5a4 4 0 1 1 5.6 3.7c-1 .5-1.6 1.2-1.6 2.3M12 18.5v1",
  not_allowed: "M6 6l12 12M18 6L6 18",
};

export function StatusIcon({ status }: { status: Status }) {
  return (
    <svg viewBox="0 0 24 24" className="size-6 shrink-0" fill="none" stroke="currentColor" strokeWidth="3.5" aria-hidden>
      <path d={ICONS[status]} />
    </svg>
  );
}

/**
 * The answer in one line, on its status color. The color wipes in when the status changes and fades when
 * it only comes back, and stays gray for anything that is not a current verdict.
 */
export function VerdictLine({ face, onReasons, children }: { face: Face; onReasons: () => void; children?: ReactNode }) {
  const fill = useRef<HTMLDivElement>(null);
  /** The color on the fill. It stays while the fill fades out. */
  const color = useRef<Status | null>(face.status);
  const lit = face.status !== null && !face.muted;
  const before = useRef({ status: face.status, lit });
  if (face.status) color.current = face.status;

  useLayoutEffect(() => {
    const el = fill.current!;
    const last = before.current;
    before.current = { status: face.status, lit };
    const running = el.getAnimations().length > 0;
    if (lit && face.status !== last.status) {
      // With reduced motion the wipe is dropped, which leaves a fade.
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      animate(el, "move", { from: { transform: "translateX(-100%)", opacity: reduced ? 0 : 1 }, to: { opacity: 1 } });
    } else if (lit !== last.lit) {
      animate(el, "swap", { from: running ? {} : { opacity: lit ? 0 : 1 }, to: { opacity: lit ? 1 : 0 } });
    }
  }, [face.status, lit]);

  return (
    <div data-verdict className="relative overflow-hidden bg-idlefill text-white">
      <div
        ref={fill}
        aria-hidden
        className={`absolute inset-0 ${color.current ? STATUS_FILL[color.current] : ""}`}
        style={{ opacity: lit ? 1 : 0 }}
      />
      <div className="relative mx-auto flex max-w-[90rem] items-stretch gap-x-4 px-4 sm:px-8">
        {face.status ? (
          <button
            type="button"
            onClick={onReasons}
            className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 text-left focus-visible:-outline-offset-4 focus-visible:outline-current"
          >
            <StatusIcon status={face.status} />
            <span className="min-w-0">
              {face.muted && <span className="sr-only">Before your last change: </span>}
              <Headline text={face.text} />
              {face.detail && <span className="block text-sm font-semibold sm:text-base">{face.detail}</span>}
            </span>
            <span className={`ml-auto shrink-0 pl-2 text-base font-semibold ${face.busy ? "" : "underline underline-offset-4"}`}>
              {face.busy ? "Checking" : "See why"}
            </span>
          </button>
        ) : (
          <div className="flex min-h-14 min-w-0 flex-1 flex-col justify-center py-2">
            <Headline text={face.text} />
            {face.detail && <p className="text-sm sm:text-base">{face.detail}</p>}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

/** When only the amount changes, only the amount fades. */
function Headline({ text }: { text: string }) {
  const [, start, amount, end] = /^(.*?)(\$[\d.,]+M)(.*)$/.exec(text) ?? [null, text, "", ""];
  return (
    <span className="block font-display text-2xl font-extrabold leading-none sm:text-3xl">
      <FadeOnChange value={`${start}|${end}`}>
        {start}
        {amount && (
          <FadeOnChange value={amount} className="tabular-nums">
            {amount}
          </FadeOnChange>
        )}
        {end}
      </FadeOnChange>
    </span>
  );
}

/** Fades its contents in when `value` changes, but not when it first appears. */
export function FadeOnChange({ value, className = "", children }: { value: string; className?: string; children: ReactNode }) {
  const el = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  useLayoutEffect(() => {
    if (last.current === value) return;
    last.current = value;
    animate(el.current!, "swap", { from: { opacity: 0 }, to: { opacity: 1 } });
  }, [value]);
  return (
    <span ref={el} className={className}>
      {children}
    </span>
  );
}
