import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  changeText,
  depth,
  freeTop,
  ZONE_EFFECT,
  type Apron,
  type ApronScale,
  type Bracket,
  type Span,
} from "./apron";
import { animate } from "./motion";
import { millions, type TeamResult } from "./results";
import { FadeOnChange } from "./VerdictLine";

/** Heights below are in rem, so that labels can be kept apart without measuring them. */
/** The zone between the aprons has to hold its words, which wrap on a phone. */
const REM_PER_MM = { narrow: 0.42, wide: 0.36 };
const MAX_HEIGHT = 70;
const SLAB = 1.375;
const AFTER_LABEL = 2.625;
const BEFORE_LABEL = 1.625;
const NOTE = 3.75;

/** Every team against the same two lines: hollow before the trade, filled after it. The text beside it says the same. */
export function ApronLadder({ teams, colors, scale }: { teams: TeamResult[]; colors: Record<string, string>; scale: ApronScale }) {
  const width = useWidth();
  // As many as leave room for the amounts, spread so that no row is left with one team.
  const perRow = Math.ceil(teams.length / Math.ceil(teams.length / { narrow: 3, middle: 4, wide: 8 }[width]));
  const tight = perRow > (width === "wide" ? 4 : 2);
  const height = Math.min((scale.high - scale.low) * REM_PER_MM[width === "narrow" ? "narrow" : "wide"], MAX_HEIGHT);
  const rows = Array.from({ length: Math.ceil(teams.length / perRow) }, (_, i) => teams.slice(i * perRow, (i + 1) * perRow));
  return (
    <div aria-hidden data-apron-ladder>
      <Key teams={teams} />
      {rows.map((row, i) => (
        <div
          key={i}
          className="mt-4 grid grid-cols-[6rem_1fr] sm:grid-cols-[13rem_1fr]"
          style={{ maxWidth: `${13 + 26 * perRow}rem` }}
        >
          <Zones scale={scale} height={height} narrow={width === "narrow"} />
          <div className="grid" style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}>
            {row.map((t) => (
              <Column key={t.label} team={t} color={colors[t.label]!} scale={scale} height={height} tight={tight} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

type Width = "narrow" | "middle" | "wide";
/** Tailwind's sm and lg. */
const widthNow = (): Width => (innerWidth >= 1024 ? "wide" : innerWidth >= 640 ? "middle" : "narrow");

function useWidth(): Width {
  const [width, setWidth] = useState(widthNow);
  useLayoutEffect(() => {
    const update = () => setWidth(widthNow());
    addEventListener("resize", update);
    return () => removeEventListener("resize", update);
  }, []);
  return width;
}

function Key({ teams }: { teams: TeamResult[] }) {
  const known = teams.some((t) => t.apron.before !== null);
  const guessed = teams.some((t) => t.apron.assumed || t.apron.chosen);
  const item = "flex items-center gap-2";
  return (
    <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-base text-ink2">
      {known && (
        <>
          <li className={item}>
            <span className="h-3 w-7 border-2 border-ink bg-canvas" /> Before
          </li>
          <li className={item}>
            <span className="h-3 w-7 bg-ink" /> After
          </li>
        </>
      )}
      {guessed && (
        <li className={item}>
          <span className="relative h-4 w-7 text-ink">
            <Hatch />
          </span>
          Not worked out from the team's salary
        </li>
      )}
    </ul>
  );
}

/** Each zone by what it stops, and each line by its amount. */
function Zones({ scale, height, narrow }: { scale: ApronScale; height: number; narrow: boolean }) {
  const line = (amount: number) => ({ bottom: `${height - depth(scale, height, amount)}rem` });
  const effect = (zone: Bracket) => <span className="block text-ink2">{ZONE_EFFECT[zone]}</span>;
  const room = depth(scale, height, scale.first) - depth(scale, height, scale.second);
  const first = <strong className="font-extrabold tabular-nums">First apron {millions(scale.first)}</strong>;
  const label = "absolute inset-x-0 border-b-2 border-ink pb-0.5 pr-1 font-display text-base leading-[1.05] sm:text-xl sm:leading-[1.1]";
  return (
    <div className="relative mt-10" style={{ height: `${height}rem` }}>
      <p className={label} style={line(scale.second)}>
        {effect("second_apron")}
        <strong className="font-extrabold tabular-nums">Second apron {millions(scale.second)}</strong>
      </p>
      <p className={label} style={line(scale.first)}>
        {/* Amounts far outside the usual range squeeze this zone. */}
        {room > (narrow ? 4.5 : 3) && effect("first_apron")}
        {room > 2.5 && first}
      </p>
      <p className={`${label} border-none pt-1.5`} style={{ top: `${depth(scale, height, scale.first)}rem` }}>
        {room <= 2.5 && first}
        {effect("below_first_apron")}
      </p>
    </div>
  );
}

/** Where the markers sit across a column, how wide they are, and where their labels start. */
const PLACES = {
  tight: { stem: "left-3", beside: "left-6 right-0", cap: "pl-7", marker: "-left-[0.5625rem] w-[1.125rem]", left: "-left-[0.625rem] w-2.5", right: "left-0 w-2.5" },
  roomy: {
    stem: "left-5 sm:left-10",
    beside: "left-9 right-0 sm:left-[4.75rem]",
    cap: "pl-10 sm:pl-20",
    marker: "-left-3.5 w-7 sm:-left-5 sm:w-10",
    left: "-left-3.5 w-3.5 sm:-left-5 sm:w-5",
    right: "left-0 w-3.5 sm:w-5",
  },
};

function Column({
  team: t,
  color,
  scale,
  height,
  tight,
}: {
  team: TeamResult;
  color: string;
  scale: ApronScale;
  height: number;
  tight: boolean;
}) {
  const place = PLACES[tight ? "tight" : "roomy"];
  const a = t.apron;
  const at = (amount: number) => depth(scale, height, amount);
  const cap = a.hardCap && at(scale[a.hardCap]);
  const [before, after] = [a.before, a.after].map((v) => (v === null ? null : at(v))) as [number | null, number | null];

  // Labels give way to the hard cap, then to each other, in this order.
  const taken: Span[] = cap === null ? [] : [{ top: cap - SLAB, height: SLAB }];
  const claim = (top: number, size: number) => {
    const free = freeTop(top, size, taken, height);
    taken.push({ top: free, height: size });
    return free;
  };
  const change = a.before !== null && a.after !== null ? changeText({ before: a.before, after: a.after }) : "";
  const afterLabel = after === null ? null : claim(after - AFTER_LABEL / 2, AFTER_LABEL);
  // Markers in nearly one place take half the width each, and the change says enough beside the amount after.
  const near = before !== null && after !== null && Math.abs(before - after) < 1;
  const beforeLabel = before === null || near ? null : claim(before - BEFORE_LABEL / 2, BEFORE_LABEL);
  const zone = a.assumed || a.chosen ? zoneSpan(a.bracket, at, scale, height) : null;
  const notes: Array<{ text: string; top: number }> = [];
  if (zone) {
    const text = a.assumed ? "Assumed below the first apron" : "Set in the form";
    notes.push({ text, top: claim(zone.top + Math.min(0.5, zone.height / 8), NOTE) });
  }
  if (after === null && !a.assumed) {
    const text = before === null ? "Apron salary unknown" : "After: unknown salary";
    notes.push({ text, top: claim(height - NOTE, NOTE) });
  }

  return (
    <div className="min-w-0" data-column>
      <h3 className="flex h-10 items-center px-2 font-display text-2xl font-extrabold text-white sm:px-4 sm:text-3xl" style={{ backgroundColor: color }}>
        {t.label}
      </h3>
      <div className="relative overflow-hidden bg-panel text-ink" style={{ height: `${height}rem` }}>
        {zone && (
          <div className="absolute inset-x-0" style={{ top: `${zone.top}rem`, height: `${zone.height}rem` }}>
            <Hatch />
          </div>
        )}
        <div className={`absolute inset-y-0 w-px bg-muted ${place.stem}`} />
        <ApronLine amount={scale.second} after={a.after} top={at(scale.second)} />
        <ApronLine amount={scale.first} after={a.after} top={at(scale.first)} />
        {cap !== null && (
          <div
            data-amount
            className={`absolute inset-x-0 whitespace-nowrap bg-ink font-display text-lg font-extrabold leading-[1.375rem] text-canvas ${place.cap}`}
            style={{ top: `${cap - SLAB}rem`, height: `${SLAB}rem` }}
          >
            {a.newHardCap && !tight ? "New hard cap" : "Hard cap"}
          </div>
        )}
        {before !== null && after !== null && <Path from={before} to={after} color={color} className={place.stem} />}
        {before !== null && (
          <Slide top={before} className={place.stem}>
            <Marker className={`bg-canvas ${near ? place.left : place.marker}`} />
          </Slide>
        )}
        {after !== null && (
          <Slide top={after} className={place.stem}>
            <Marker className={near ? place.right : place.marker} color={color} />
          </Slide>
        )}
        {beforeLabel !== null && (
          <Slide top={beforeLabel} className={place.beside}>
            <Amount className="text-lg leading-[1.625rem] text-ink2">{millions(a.before!)}</Amount>
          </Slide>
        )}
        {afterLabel !== null && (
          <Slide top={afterLabel} className={place.beside}>
            <Amount className={`font-extrabold leading-[1.375rem] ${tight ? "text-lg" : "text-2xl"}`}>{millions(a.after!)}</Amount>
            <Amount className="text-lg font-semibold leading-[1.25rem]">{change}</Amount>
          </Slide>
        )}
        {notes.map(({ text, top }) => (
          <p
            key={text}
            className={`absolute font-display text-lg font-semibold leading-[1.25rem] ${place.beside}`}
            style={{ top: `${top}rem` }}
          >
            <span className="box-decoration-clone bg-panel px-1">{text}</span>
          </p>
        ))}
      </div>
    </div>
  );
}

function zoneSpan(bracket: Bracket, at: (amount: number) => number, scale: ApronScale, height: number): Span {
  const [first, second] = [at(scale.first), at(scale.second)];
  if (bracket === "second_apron") return { top: 0, height: second };
  return bracket === "first_apron" ? { top: second, height: first - second } : { top: first, height: height - first };
}

function Marker({ className, color }: { className: string; color?: string }) {
  return (
    <span
      className={`absolute -top-2 h-4 border-2 border-ink ${className}`}
      style={{ backgroundColor: color }}
    />
  );
}

/** Keeps an amount readable where it crosses a line, and fades when it changes. */
function Amount({ className, children }: { className: string; children: string }) {
  return (
    <span data-amount className={`block w-fit whitespace-nowrap bg-panel px-1 font-display tabular-nums ${className}`}>
      <FadeOnChange value={children}>{children}</FadeOnChange>
    </span>
  );
}

/** Something at a height on the ladder, which slides when that changes. */
function Slide({ top, className, children }: { top: number; className: string; children: ReactNode }) {
  const el = useSlide(`translateY(${top}rem)`);
  return (
    <div ref={el} className={`absolute top-0 ${className}`} style={{ transform: `translateY(${top}rem)` }}>
      {children}
    </div>
  );
}

/** The stretch between before and after. */
function Path({ from, to, color, className }: { from: number; to: number; color: string; className: string }) {
  const transform = `translateY(${Math.min(from, to)}rem) scaleY(${Math.abs(to - from)})`;
  const el = useSlide(transform);
  return (
    <div className={`absolute top-0 ${className}`}>
      <div ref={el} className="absolute -left-1 h-[1rem] w-2 origin-top border-x border-ink/40" style={{ transform, backgroundColor: color }} />
    </div>
  );
}

/** Moves an element from where it last was, or from where it is now if it is still on its way. */
function useSlide(transform: string) {
  const el = useRef<HTMLDivElement>(null);
  const last = useRef(transform);
  useLayoutEffect(() => {
    if (last.current === transform) return;
    const from = last.current;
    last.current = transform;
    const moving = el.current!.getAnimations().length > 0;
    // Without movement, a short fade shows that it is in a new place.
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    animate(el.current!, "move", {
      from: { ...(moving ? {} : { transform: from }), ...(reduced ? { opacity: 0 } : {}) },
      // Named, or an animation already on its way would jump there with the new style.
      to: { transform, ...(reduced ? { opacity: 1 } : {}) },
    });
  }, [transform]);
  return el;
}

/** One team's piece of an apron line. It thickens once when the team's marker crosses it. */
function ApronLine({ amount, after, top, className = "h-0.5 bg-ink" }: { amount: number; after: number | null; top: number; className?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const last = useRef({ amount, after });
  useLayoutEffect(() => {
    const was = last.current;
    last.current = { amount, after };
    if (was.amount !== amount || was.after === null || after === null) return;
    if (was.after > amount !== after > amount) animate(el.current!, "move", { from: { transform: "scaleY(5)" } });
  }, [amount, after]);
  return <div ref={el} className={`absolute inset-x-0 ${className}`} style={{ top: `calc(${top}rem - 1px)` }} />;
}

function Hatch() {
  const id = useId();
  return (
    <svg className="absolute inset-0 size-full opacity-40">
      <pattern id={id} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="2" height="8" fill="currentColor" />
      </pattern>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

/**
 * The same ladder without words, in white on a team's color. `height` is in rem. Before sits left of the
 * stem and after right of it, so that a small change still shows both.
 */
export function MiniLadder({ apron: a, scale, height }: { apron: Apron; scale: ApronScale; height: number }) {
  const at = (amount: number) => depth(scale, height, amount);
  const zone = a.assumed || a.chosen ? zoneSpan(a.bracket, at, scale, height) : null;
  return (
    <span className="relative block w-9 shrink-0 text-white" style={{ height: `${height}rem` }} aria-hidden>
      {zone && (
        <span className="absolute inset-x-0" style={{ top: `${zone.top}rem`, height: `${zone.height}rem` }}>
          <Hatch />
        </span>
      )}
      <span className="absolute inset-y-0 left-1/2 w-px bg-white/60" />
      {(["second", "first"] as const).map((l) => (
        <ApronLine
          key={l}
          amount={scale[l]}
          after={a.after}
          top={at(scale[l]) - (a.hardCap === l ? 0.125 : 0)}
          className={a.hardCap === l ? "h-1 bg-white" : "h-px bg-white"}
        />
      ))}
      {a.before !== null && (
        <Slide top={at(a.before)} className="left-1/2">
          <span className="absolute -left-4 -top-1 h-2 w-4 border-2 border-white" />
        </Slide>
      )}
      {a.after !== null && (
        <Slide top={at(a.after)} className="left-1/2">
          <span className="absolute -top-1 left-px h-2 w-4 bg-white" />
        </Slide>
      )}
    </span>
  );
}
