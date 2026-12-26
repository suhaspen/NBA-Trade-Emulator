import { Fragment, useEffect, useRef, type CSSProperties, type ReactNode, type Ref, type RefObject } from "react";
import type { PickOption } from "./api";
import {
  CONDITIONS,
  firstName,
  flagFor,
  isGeneric,
  stepienLines,
  timelineCell,
  timelineYears,
  type Cell,
  type PickCheck,
  type PickSheet,
  type StepienLine,
  type TimelinePick,
} from "./timelinePicks";
import { dayName } from "./rosterRows";
import { SendButton } from "./SendButton";
import { destination, pickKey, type ChangeTeam, type TeamDraft } from "./teamDraft";
import { travelBack, travelToBar } from "./travel";
import { CHECK_LABELS } from "./verdict";

type Props = {
  drafts: TeamDraft[];
  sheets: Record<string, PickSheet>;
  colors: Record<string, string>;
  check: PickCheck;
  change: (id: number, change: Parameters<ChangeTeam>[0]) => void;
  onReload: (team: string) => void;
};

/** On a wide screen each part goes to its own place in the grid. Elsewhere the page order holds: year by year. */
const PLACED = "lg:[grid-area:var(--at)]";
const at = (row: number, column: number | string) => ({ "--at": `${row} / ${column}` }) as CSSProperties;
const ACROSS = "2 / auto / -1";

/** Every first-round pick of the teams in the trade, by draft, and the generic seconds and swaps below. */
export function PickTimeline(props: Props) {
  const { drafts, sheets, colors, check, onReload } = props;
  const years = timelineYears(Object.values(sheets));
  const ready = Object.values(sheets).filter((s) => s.state === "ready");

  /** The button to load picks goes once they are in, so focus moves to the heading rather than nowhere. */
  const heading = useRef<HTMLHeadingElement>(null);
  const asked = useRef("");
  const arrived = sheets[asked.current]?.state === "ready";
  useEffect(() => {
    if (!arrived) return;
    asked.current = "";
    if (document.activeElement === document.body) heading.current!.focus({ preventScroll: true });
  }, [arrived]);
  const reload = (team: string) => {
    asked.current = team;
    onReload(team);
  };

  let next = 2;
  const rows = drafts.map((team) => {
    const sheet = sheets[team.label]!;
    const lines = stepienLines(team, check, sheet, years);
    const row = next;
    const onFile = sheet.state === "ready" && sheet.drafts.length > 0;
    next += 1 + (onFile ? lines.length : 0);
    return { team, sheet, lines, onFile, row };
  });
  const asOf = ready.map((s) => s.asOf).sort()[0];

  return (
    <section className="mt-12" aria-labelledby="draft-picks">
      <h2 id="draft-picks" ref={heading} tabIndex={-1} className="heading">
        Draft picks
      </h2>
      <p className="mt-2 text-base text-muted">
        First-round picks each team holds{asOf && `, as of ${dayName(asOf)}`}. “No first” means it was traded away or
        forfeited. A team can't be left without one in two drafts in a row, which is checked once it sends a pick.
      </p>

      <div
        className="mt-4 lg:grid lg:[grid-template-columns:var(--columns)]"
        style={{ "--columns": `4.5rem repeat(${Math.max(years.length, 1)}, minmax(0, 1fr))` } as CSSProperties}
      >
        {rows.map(({ team, sheet, lines, onFile, row }) => (
          <Fragment key={team.id}>
            <div className={`hidden border-t border-line py-3 lg:block ${PLACED}`} style={at(row, 1)} aria-hidden>
              <TeamName team={team.label} color={colors[team.label]!} />
            </div>
            {!onFile && (
              <SheetNote {...props} team={team} sheet={sheet} lines={lines} style={at(row, ACROSS)} onReload={reload} />
            )}
          </Fragment>
        ))}
        {years.map((year, i) => (
          <section key={year} className="max-lg:mt-5 lg:contents" aria-labelledby={`draft-${year}`}>
            <h3
              id={`draft-${year}`}
              className={`font-display text-2xl font-extrabold leading-none tabular-nums max-lg:pb-2 lg:px-1 lg:pb-2 ${PLACED}`}
              style={at(1, i + 2)}
            >
              {year}
            </h3>
            <ul className="lg:contents">
              {rows.map(({ team, lines, onFile, row }) => (
                <Fragment key={team.id}>
                  <YearCell {...props} team={team} year={year} lines={lines} style={at(row, i + 2)} />
                  {lines.map(
                    (line, n) =>
                      onFile &&
                      line.year === year && (
                        <li key={n} className={`pb-3 max-lg:pl-14 lg:px-1 ${PLACED}`} style={at(row + 1 + n, ACROSS)}>
                          <Result line={line} team={team.label} old={check.state === "old"} />
                        </li>
                      ),
                  )}
                </Fragment>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <Key sheets={ready} />
      <GenericPicks {...props} />
    </section>
  );
}


function TeamName({ team, color }: { team: string; color: string }) {
  return (
    <span className="flex items-center gap-1.5 text-base font-semibold">
      <span className="h-4 w-2 shrink-0 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: color }} aria-hidden />
      {team}
    </span>
  );
}

/** Stands in for a team's row while there is nothing to put in it. What the team already sends stays in reach. */
function SheetNote({
  team,
  sheet,
  lines,
  style,
  drafts,
  colors,
  check,
  change,
  onReload,
}: Props & { team: TeamDraft; sheet: PickSheet; lines: StepienLine[]; style: CSSProperties }) {
  const again = sheet.state === "loading" && sheet.again;
  return (
    <div className={`border-t border-line text-base lg:px-1 ${PLACED}`} style={style}>
      <p className="flex min-h-11 flex-wrap items-center gap-x-2">
        {sheet.state === "ready" ? (
          <span className="text-wait">Who holds {team.label}'s first-round picks is not on file for this season.</span>
        ) : sheet.state === "failed" || again ? (
          <>
            <span className="text-wait">The {team.label} picks did not load.</span>
            {/* Stays while it loads, so that it keeps focus. */}
            <button
              type="button"
              aria-disabled={again}
              onClick={() => !again && onReload(team.label)}
              className="min-h-11 font-semibold text-accent underline aria-disabled:text-muted aria-disabled:no-underline"
            >
              {again ? `Loading ${team.label} picks…` : `Load ${team.label} picks`}
            </button>
          </>
        ) : (
          <span className="text-muted">Loading {team.label} picks…</span>
        )}
      </p>
      {sheet.state !== "ready" && team.pickIds.length > 0 && (
        <ul className="mb-2 max-w-xl border-b border-line">
          {team.pickIds.map((id) => (
            <PickRow key={id} team={team} id={id} label={id.replaceAll("_", " ")} drafts={drafts} colors={colors} change={change} />
          ))}
        </ul>
      )}
      {lines.map((line, n) => (
        <div key={n} className="pb-3">
          <Result line={line} team={team.label} old={check.state === "old"} />
        </div>
      ))}
    </div>
  );
}

function YearCell({
  team,
  year,
  lines,
  style,
  ...props
}: Props & { team: TeamDraft; year: number; lines: StepienLine[]; style: CSSProperties }) {
  const cell = timelineCell(team, year, props.drafts, props.sheets);
  if (!cell) return null;
  const flag = props.check.state === "current" ? flagFor(lines, year) : undefined;
  return (
    <li className={`grid grid-cols-[3.5rem_minmax(0,1fr)] border-t border-line py-2 lg:block lg:px-1 ${PLACED}`} style={style}>
      <span className="pt-2 lg:sr-only">
        <TeamName team={team.label} color={props.colors[team.label]!} />
      </span>
      <div className="flex flex-col gap-1.5">
        {cell.held.map(({ pick, to }) => (
          <HeldPick key={pick.id} {...props} team={team} pick={pick} to={to} />
        ))}
        {cell.incoming.map(({ pick, from }) => (
          <PickBox key={pick.id} pick={pick} incoming color={props.colors[from]}>
            <Chip color={props.colors[from]!}>Coming from {from}</Chip>
          </PickBox>
        ))}
        <Gap cell={cell} year={year} flag={flag} />
      </div>
    </li>
  );
}

/** An outline where a first would be, and what the check says about that draft. */
function Gap({ cell, year, flag }: { cell: Cell; year: number; flag?: StepienLine["status"] }) {
  const [tone, note] =
    flag === "fail"
      ? ["border-bad text-bad", "Breaks the back-to-back rule"]
      : flag === "undecided"
        ? ["border-wait text-wait", "May break the back-to-back rule"]
        : ["border-muted text-muted", ""];
  if (cell.unknown) return <p className="py-2.5 text-base text-wait">Unknown until every team's picks load</p>;
  if (!cell.empty) return note ? <p className={`text-sm font-semibold ${tone}`}>{note}</p> : null;
  return (
    <div className={`min-h-11 border px-2 py-2.5 leading-tight ${note ? "border-2" : ""} ${tone}`}>
      <p className="text-base">{cell.held.length > 0 ? `No first left in ${year}` : `No first in ${year}`}</p>
      {note && <p className="text-sm font-semibold">{note}</p>}
    </div>
  );
}

function HeldPick({
  team,
  pick,
  to,
  drafts,
  colors,
  change,
}: Omit<Props, "sheets" | "check" | "onReload"> & { team: TeamDraft; pick: TimelinePick; to?: string }) {
  const name = useRef<HTMLSpanElement>(null);
  return (
    <PickBox
      pick={pick}
      name={name}
      color={to && colors[to]}
      action={
        pick.status !== "frozen" && (
          <SendPick team={team} id={pick.id} label={pick.label} name={name} drafts={drafts} colors={colors} change={change} />
        )
      }
    >
      {to && <Chip color={colors[to]!}>Going to {to}</Chip>}
    </PickBox>
  );
}

/** One first. A dashed outline is for a pick with conditions, which are also said in words. */
function PickBox({
  pick,
  incoming,
  name,
  color,
  action,
  children,
}: {
  pick: TimelinePick;
  incoming?: boolean;
  name?: Ref<HTMLSpanElement>;
  /** The other team's color, for a pick in the trade. */
  color?: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  const condition = pick.status && CONDITIONS[pick.status];
  return (
    <div
      className={`relative flex items-center gap-x-2 px-2 lg:flex-col lg:items-stretch ${condition ? "border-2 border-dashed border-muted" : "bg-panel"} ${color ? "pl-3.5" : ""}`}
    >
      {color && <span className="absolute inset-y-0 left-0 w-1.5 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: color }} aria-hidden />}
      <div className="min-w-0 flex-1 py-2 text-sm leading-tight">
        <span ref={name} className="text-base font-semibold leading-tight">
          {firstName(pick, incoming)}
        </span>
        {children && <p className="my-0.5 font-semibold">{children}</p>}
        {condition && <p className="text-ink2">{condition}</p>}
        {"trade_value" in pick && <p className="tabular-nums text-ink2">Trade value {pick.trade_value.toFixed(1)}</p>}
      </div>
      {action && <div className="shrink-0 lg:-ml-3 lg:-mr-2">{action}</div>}
    </div>
  );
}

/** "Going to DEN", with the team on its color. */
function Chip({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-block px-1.5 text-white ring-1 ring-white/25" style={{ backgroundColor: color }}>
      {children}
    </span>
  );
}

function SendPick({
  team,
  id,
  label,
  spoken = label,
  name,
  drafts,
  colors,
  change,
}: Pick<Props, "drafts" | "colors" | "change"> & {
  team: TeamDraft;
  id: string;
  label: string;
  /** Tells apart picks with the same label. */
  spoken?: string;
  /** Where the name sets off from on its way to the deal bar. */
  name: RefObject<HTMLElement>;
}) {
  const key = pickKey(id);
  return (
    <SendButton
      name={spoken}
      sent={team.pickIds.includes(id)}
      others={drafts.map((d) => d.label).filter((l) => l !== team.label)}
      colors={colors}
      onSend={(to, pointer) => {
        change(team.id, (t) => ({ pickIds: [...t.pickIds.filter((x) => x !== id), id], to: { ...t.to, [key]: to } }));
        if (pointer) travelToBar(key, name.current!, label, to, colors[to]!);
      }}
      onUndo={() => {
        change(team.id, (t) => {
          const { [key]: _, ...to } = t.to;
          return { pickIds: t.pickIds.filter((x) => x !== id), to };
        });
        travelBack(key);
      }}
    />
  );
}

const RESULT: Record<StepienLine["status"], { tone: string; icon: string; word: string }> = {
  fail: { tone: "text-bad", icon: "M6 6l12 12M18 6L6 18", word: CHECK_LABELS.fail },
  undecided: { tone: "text-wait", icon: "M8 8.5a4 4 0 1 1 5.6 3.7c-1 .5-1.6 1.2-1.6 2.3M12 18.5v1", word: CHECK_LABELS.undecided },
  unchecked: { tone: "text-wait", icon: "M12 4v10M12 18.5v1", word: CHECK_LABELS.unchecked },
  passes: { tone: "text-good", icon: "M4.5 12.5l5 5 10-11", word: "Passes" },
  waiting: { tone: "text-muted", icon: "", word: "" },
};

function Result({ line, team, old }: { line: StepienLine; team: string; old: boolean }) {
  const { tone, icon, word } = RESULT[line.status];
  return (
    <p className={`flex gap-2 text-base leading-snug ${old ? "text-muted" : "text-ink2"}`}>
      {icon && (
        <svg viewBox="0 0 24 24" className={`mt-0.5 size-5 shrink-0 ${old ? "" : tone}`} fill="none" stroke="currentColor" strokeWidth="3.5" aria-hidden>
          <path d={icon} />
        </svg>
      )}
      <span>
        {old && word && <span className="sr-only">Before your last change: </span>}
        {word ? <strong className={`font-semibold ${old ? "" : tone}`}>{word}. </strong> : <span className="sr-only">{team}: </span>}
        {line.text}
      </span>
    </p>
  );
}

/** The API's full reason for each kind of condition on screen. */
function Key({ sheets }: { sheets: Array<Extract<PickSheet, { state: "ready" }>> }) {
  const reasons = new Map(sheets.flatMap((s) => [...s.picks, ...s.frozen]).map((p) => [p.status!, p.status_reason]));
  const shown = (Object.keys(CONDITIONS) as Array<keyof typeof CONDITIONS>).filter((status) => reasons.has(status));
  if (shown.length === 0) return null;
  return (
    <dl className="mt-4 grid gap-x-8 gap-y-2 text-sm text-ink2 lg:grid-cols-3">
      {shown.map((status) => (
        <div key={status} className="border-l-2 border-dashed border-muted pl-3">
          <dt className="font-semibold">{CONDITIONS[status]}</dt>
          <dd>{reasons.get(status)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Seconds and swaps. Any team can send any of them, because nobody's are on record. */
function GenericPicks({ drafts, sheets, colors, change }: Props) {
  const lists = drafts.flatMap((team) => {
    const sheet = sheets[team.label]!;
    const picks = sheet.state === "ready" ? sheet.picks.filter(isGeneric) : [];
    return picks.length > 0 ? [{ team, picks }] : [];
  });
  if (lists.length === 0) return null;
  const chosen = lists.reduce((n, { team, picks }) => n + picks.filter((p) => team.pickIds.includes(p.id)).length, 0);
  return (
    <details className="mt-4">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 text-base">
        <span className="font-semibold text-accent underline underline-offset-4">Second-rounders and swaps</span>
        {chosen > 0 && <span className="text-ink2">{chosen} in the trade</span>}
      </summary>
      <p className="text-base text-muted">
        These are generic. The app does not track who holds them, so check that a team has one before you count on it.
      </p>
      <div className="mt-3 grid items-start gap-x-8 gap-y-6 lg:grid-cols-2 xl:grid-cols-3">
        {lists.map(({ team, picks }) => (
          <div key={team.id}>
            <h3 className="pb-2">
              <TeamName team={`${team.label} sends`} color={colors[team.label]!} />
            </h3>
            <ul className="border-b border-line">
              {picks.map((p) => (
                <PickRow key={p.id} team={team} id={p.id} label={p.label} pick={p} drafts={drafts} colors={colors} change={change} />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

/** A pick on a line of its own: a generic one, or one in the trade whose details have not loaded. */
function PickRow({
  team,
  id,
  label,
  pick,
  drafts,
  colors,
  change,
}: Pick<Props, "drafts" | "colors" | "change"> & { team: TeamDraft; id: string; label: string; pick?: PickOption }) {
  const name = useRef<HTMLSpanElement>(null);
  const sent = team.pickIds.includes(id);
  const to = destination(team, pickKey(id), drafts.map((d) => d.label).filter((l) => l !== team.label));
  return (
    <li className={`relative flex items-center gap-3 border-t border-line pl-3 ${sent ? "bg-panel" : ""}`}>
      {sent && <span className="absolute inset-y-0 left-0 w-1 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: colors[to] }} aria-hidden />}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 py-1">
        <span ref={name} className="text-base font-semibold">
          {label}
        </span>
        {sent && (
          <span className="text-sm font-semibold">
            <Chip color={colors[to]!}>Going to {to}</Chip>
          </span>
        )}
        {pick && (
          <>
            <span className="text-sm text-muted">Generic</span>
            <span className="text-sm tabular-nums text-ink2">Trade value {pick.trade_value.toFixed(1)}</span>
          </>
        )}
      </div>
      <SendPick
        team={team}
        id={id}
        label={label}
        spoken={`${label} from ${team.label}`}
        name={name}
        drafts={drafts}
        colors={colors}
        change={change}
      />
    </li>
  );
}
