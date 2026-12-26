import { useEffect, useRef, useState, type ReactNode } from "react";
import { getTeamCap, type ExceptionState, type ExceptionType, type SalaryRule, type TeamCap } from "./api";
import {
  apronRoomId,
  dayText,
  editsTo,
  EMPTY_CAP_TOOLS,
  fromSheet,
  kindName,
  MAX_EXCEPTIONS,
  newId,
  putBack,
  sheetAmount,
  typedNumber,
  type CapTools,
  type ExceptionRow,
} from "./capTools";
import { animate } from "./motion";
import { millions } from "./results";
import { reloadCap, type ChangeTeam, type TeamDraft, type TeamPartProps } from "./teamDraft";
import { capState } from "./tradeState";
import { FadeOnChange } from "./VerdictLine";

/** What the API said about a team's exceptions. */
export type WalletCheck = {
  states: ExceptionState[];
  rules: SalaryRule[];
  /** The team's apron position was a guess. */
  assumed: boolean;
  /** The answer is for the trade before the last change. */
  muted: boolean;
};

const FIELD =
  "min-h-11 rounded-md border border-control bg-field px-3 text-base text-ink outline-none ring-accent/20 placeholder:text-muted focus:border-accent/40 focus:ring-2";
const LINK = "min-h-11 text-base font-semibold text-accent underline underline-offset-4";

/** Start from the cap sheet, or from a shared link's figures. Changing team or season replaces what was typed. */
export function useCapFigures(value: TeamDraft, leagueYear: number, onChange: ChangeTeam) {
  useEffect(() => {
    const linked = value.capTools.fromLink === leagueYear;
    let stale = false;
    onChange(linked ? { capSheet: undefined } : { capTools: EMPTY_CAP_TOOLS, capLoad: undefined, capSheet: undefined });
    getTeamCap(value.label, leagueYear)
      .then((row): Partial<TeamDraft> => {
        const capSheet = row.available ? row : undefined;
        // A link keeps its own figures. The sheet only shows where they differ.
        if (linked) return { capSheet };
        return { capSheet, capTools: fromSheet(row), capLoad: { year: leagueYear, state: row.available ? "ready" : "missing" } };
      })
      // Keep what was typed while waiting: there is nothing to replace it with.
      .catch((): Partial<TeamDraft> => (linked ? {} : { capLoad: { year: leagueYear, state: "failed" } }))
      .then((change) => !stale && onChange(change));
    return () => {
      stale = true;
    };
  }, [leagueYear, value.label, value.capTry]);
}

/** The team's exceptions and where each stands in this trade, with the figures the check rests on. */
export function ExceptionWallet({
  value: draft,
  onChange,
  types,
  leagueYear,
  color,
  check,
}: TeamPartProps & { types: ExceptionType[]; leagueYear: number; color: string; check?: WalletCheck }) {
  const team = draft.label;
  const value = draft.capTools;
  const state = capState(draft, leagueYear);
  const row = draft.capSheet;
  const sheet = row && fromSheet(row);
  const edits = sheet && editsTo(value, sheet);
  const linked = value.fromLink === leagueYear;
  const editButton = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const resetAll = () => {
    onChange({ capTools: sheet!, capLoad: { year: leagueYear, state: "ready" } });
    editButton.current?.focus();
  };

  return (
    <section className="mt-6 [container-type:inline-size]" aria-label={`${team} exceptions`}>
      <h4 ref={heading} tabIndex={-1} className="font-display text-2xl font-extrabold leading-none">{team} exceptions</h4>
      {state === "loading" && <p className="mt-2 text-base text-muted">Loading {team}'s cap figures…</p>}
      {state === "missing" && (
        <p className="mt-2 text-base text-wait">
          The cap sheet does not cover {team} this season. Enter the figures you know under “Edit figures”.
        </p>
      )}
      {state === "failed" && (
        <p className="mt-2 text-base text-wait">
          {team}'s cap figures did not load. Enter the figures you know, or{" "}
          <button type="button" onClick={() => {
              // This button goes away while they load.
              heading.current?.focus();
              onChange(reloadCap);
            }}
            className={LINK}>
            load them again
          </button>
          .
        </p>
      )}

      {state !== "loading" && (
        <>
          {value.exceptions.length === 0 ? (
            <p className="mt-2 text-base text-muted">
              {sheet && sheet.exceptions.length === 0 ? `The cap sheet lists none for ${team}.` : "None entered."}
            </p>
          ) : (
            <>
              {!check && <p className="mt-2 text-base text-muted">Which of these {team} can use depends on the trade.</p>}
              {check?.assumed && (
                <p className="mt-2 text-base text-wait">Assumes {team} stays below the first apron. Its apron room is unknown.</p>
              )}
              <ul className="mt-3 border-b border-line">
                {value.exceptions.map((e) => (
                  <Item
                    key={e.id}
                    exception={e}
                    {...describe(e, row, types, leagueYear, linked)}
                    mark={edits?.changed.includes(e) ? <Mark linked={linked} was={wasText(e, sheet!)} /> : null}
                    color={color}
                    check={check}
                  />
                ))}
              </ul>
            </>
          )}
          <Position value={value} sheet={sheet} edited={edits?.figures ?? []} linked={linked} />
        </>
      )}

      <EditFigures
        summary={editButton}
        team={team}
        value={value}
        onChange={(capTools) => onChange({ capTools })}
        types={types}
        leagueYear={leagueYear}
        row={row}
        sheet={sheet}
        linked={linked}
      />
      {edits && edits.count > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 text-base">
          <span className="text-ink2">
            {edits.count === 1 ? "1 figure differs" : `${edits.count} figures differ`} from the cap sheet.
          </span>
          <button type="button" onClick={resetAll} className={LINK}>
            Reset {team} to the cap sheet
          </button>
        </p>
      )}

      {linked && (
        <p className="mt-1 text-sm text-muted">
          These figures came from the shared link. They may have changed since it was made.
        </p>
      )}
      {row && (
        <>
          {(row.doubts ?? []).map((d) => (
            <p key={d} className="mt-1 text-sm text-wait">
              Check: {d}.
            </p>
          ))}
          <p className="mt-1 text-xs text-muted">
            Cap sheet: public estimates by{" "}
            <a href={row.credit?.url} target="_blank" rel="noreferrer" className="text-accent underline">
              {row.credit?.name}
            </a>{" "}
            ({row.credit?.license}), as of {row.as_of}.
          </p>
        </>
      )}
    </section>
  );
}

/** What tells an exception from the others, and what else is known of its origin. */
function describe(e: ExceptionRow, row: TeamCap | undefined, types: ExceptionType[], year: number, linked: boolean) {
  const kind = kindName(e.kind, types);
  const earlier = e.prior_season ? ", made in an earlier season" : "";
  const listed = row?.exceptions?.find((s) => s.id === e.id);
  if (listed?.player) return { name: `From trading ${listed.player}`, origin: kind + earlier };
  if (listed) {
    const full = types.find((t) => t.id === e.kind)?.season_amounts_mm[String(year)];
    const season = `For ${year - 1}-${String(year).slice(2)}`;
    return { name: kind, origin: full == null ? season : `${season}, ${millions(full)} in full` };
  }
  return { name: kind, origin: (linked && !e.id.startsWith("added_") ? "From the shared link" : "Added by you") + earlier };
}

/** What the cap sheet has where an exception was changed. */
function wasText(e: ExceptionRow, sheet: CapTools): string {
  const was = sheet.exceptions.find((s) => s.id === e.id)!;
  if (typedNumber(was.amount) !== typedNumber(e.amount)) return sheetAmount(was.amount, e.amount);
  return was.prior_season ? "made in an earlier season" : "made this season";
}

/** Says that a figure is not the cap sheet's, and what the sheet has. */
function Mark({ linked, was }: { linked: boolean; was: string }) {
  return (
    <span className="text-sm">
      <span className="font-semibold text-accent">{linked ? "From the link" : "Edited"}</span>
      <span className="text-muted">, cap sheet says {was}</span>
    </span>
  );
}

const STATES = {
  used: { word: "Used here", tone: "text-good", icon: "M5 13l5 5L19 7" },
  available: { word: "Available", tone: "text-ink2", icon: "M12 5v14M5 12h14" },
  blocked: { word: "Blocked", tone: "text-bad", icon: "M6 6l12 12M18 6L6 18" },
  undecided: { word: "Not decided", tone: "text-wait", icon: "M5 12h14" },
};

function Item({
  exception: e,
  name,
  origin,
  mark,
  color,
  check,
}: {
  exception: ExceptionRow;
  name: string;
  origin: string;
  mark: ReactNode;
  color: string;
  check?: WalletCheck;
}) {
  const amount = typedNumber(e.amount);
  const found = check?.states.find((s) => s.id === e.id);
  const look = found && STATES[found.state ?? "undecided"];
  const used = found?.state === "used";
  const takes = used ? check!.rules.filter((r) => r.exception_id === e.id) : [];
  const why = used
    ? takes.map((r) => `Takes on ${r.players.join(", ")}, ${millions(r.salary_mm)}.`).join(" ")
    : (found?.reason ?? "");
  return (
    <li className={`relative grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 border-t border-line py-2.5 pl-3 pr-2 ${used ? "bg-panel" : ""}`}>
      {used && <span className="absolute inset-y-0 left-0 w-1 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: color }} aria-hidden />}
      <p className="text-right">
        <span className="block font-display text-2xl font-extrabold leading-6 tabular-nums">
          {amount === null ? <span className="text-wait">unknown</span> : millions(amount)}
        </span>
        <span className="text-sm text-muted">left</span>
      </p>
      <div className="min-w-0">
        <p className="text-base font-semibold leading-6">{name}</p>
        <p className="text-sm text-ink2">
          {origin}. {e.expires ? `Expires ${dayText(e.expires)}.` : "Expiry date unknown."}
        </p>
        {mark && <p>{mark}</p>}
        {look && (
          <p className="mt-0.5 text-sm">
            {check!.muted && <span className="sr-only">Before your last change: </span>}
            <FadeOnChange value={`${look.word}${why}`}>
              <span className={`font-semibold ${check!.muted ? "text-muted" : look.tone}`}>
                <svg viewBox="0 0 24 24" className="mr-1 inline size-4 align-[-0.2em]" fill="none" stroke="currentColor" strokeWidth="3.5" aria-hidden>
                  <path d={look.icon} />
                </svg>
                {look.word}
              </span>
              {why && <span className={check!.muted ? "text-muted" : "text-ink2"}>. {why}</span>}
            </FadeOnChange>
          </p>
        )}
      </div>
    </li>
  );
}

type Figure = "apronRoom" | "hardCap" | "capRoom" | "rosterSize";
const HARD_CAPS = { "": "None", first: "First apron", second: "Second apron" };

/** A figure in words. Without a cap sheet, a blank one is unknown rather than none. */
function figureText(figure: Figure, v: CapTools, covered: boolean): string {
  const none = covered ? "None" : "Unknown";
  const n = typedNumber(v[figure]);
  if (figure === "hardCap") return v.hardCap ? HARD_CAPS[v.hardCap] : none;
  if (figure === "capRoom") return n === null ? none : millions(n);
  if (figure === "rosterSize") return n === null ? "Unknown" : `${n} of 15`;
  return n === null ? "Unknown" : n < 0 ? `${millions(-n)} over` : `${millions(n)} under`;
}

/** The rest of what the check rests on, to read. */
function Position({ value, sheet, edited, linked }: { value: CapTools; sheet?: CapTools; edited: Figure[]; linked: boolean }) {
  const facts: Array<[Figure, string]> = [
    ["apronRoom", "First apron"],
    ["hardCap", "Hard cap"],
    ["capRoom", "Cap room"],
    ["rosterSize", "Standard contracts"],
  ];
  return (
    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 wide:grid-cols-4">
      {facts.map(([figure, name]) => (
        <div key={figure}>
          <dt className="text-sm text-muted">{name}</dt>
          <dd className="text-base font-semibold tabular-nums">{figureText(figure, value, sheet !== undefined)}</dd>
          {edited.includes(figure) && (
            <dd className="text-sm font-semibold text-accent">{linked ? "From the link" : "Edited"}</dd>
          )}
        </div>
      ))}
    </dl>
  );
}

/** Every figure as a field, with the cap sheet's own beside those that differ from it. */
function EditFigures({
  summary,
  team,
  value,
  onChange,
  types,
  leagueYear,
  row,
  sheet,
  linked,
}: {
  summary: React.RefObject<HTMLElement>;
  team: string;
  value: CapTools;
  onChange: (v: CapTools) => void;
  types: ExceptionType[];
  leagueYear: number;
  row?: TeamCap;
  sheet?: CapTools;
  linked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  /** Opened with a pointer. What the keyboard opens shows at once. */
  const pointer = useRef(false);
  const list = useRef<HTMLHeadingElement>(null);
  const edits = sheet && editsTo(value, sheet);
  const full = value.exceptions.length >= MAX_EXCEPTIONS;

  const seasonAmount = (kind: string) => String(types.find((t) => t.id === kind)?.season_amounts_mm[String(leagueYear)] ?? "");
  const setRow = (id: string, change: Partial<ExceptionRow>) =>
    onChange({ ...value, exceptions: value.exceptions.map((e) => (e.id === id ? { ...e, ...change } : e)) });
  const add = () => {
    const kind = types[0]!.id;
    const row = { id: newId(value.exceptions), kind, amount: seasonAmount(kind), prior_season: false };
    onChange({ ...value, exceptions: [...value.exceptions, row] });
    if (value.exceptions.length + 1 >= MAX_EXCEPTIONS) toList();
  };
  /** For when the button that was pressed goes away. */
  const toList = () => list.current?.focus();

  /** Shown under a figure that differs from the cap sheet's. */
  const reset = (id: string, what: string, was: string, undo: () => void) => (
    <span className="flex flex-wrap items-center gap-x-3">
      <Mark linked={linked} was={was} />
      <button
        type="button"
        onClick={() => {
          undo();
          document.getElementById(id)?.focus();
        }}
        className={LINK}
      >
        Reset<span className="sr-only"> {what}</span>
      </button>
    </span>
  );
  const resetFigure = (figure: Figure, id: string, what: string) => {
    if (!edits?.figures.includes(figure)) return null;
    const typed = value[figure];
    const was =
      figure === "apronRoom" && sheet![figure]
        ? `${sheetAmount(sheet![figure].replace("-", ""), typed.replace("-", ""))} ${sheet![figure].startsWith("-") ? "over" : "under"}`
        : figureText(figure, sheet!, true).toLowerCase();
    return reset(id, what, was, () => onChange({ ...value, [figure]: sheet![figure] }));
  };

  const id = (what: string) => `${what}-${team}`;
  const LABEL = "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-base text-ink2";
  return (
    <details
      className="mt-2"
      open={open}
      onToggle={(e) => {
        const now = e.currentTarget.open;
        if (now && !open && pointer.current) animate(panel.current!, "enter", { from: { opacity: 0 }, to: { opacity: 1 } });
        setOpen(now);
      }}
    >
      <summary ref={summary} onClick={(e) => (pointer.current = e.detail > 0)} className="flex min-h-11 w-fit cursor-pointer items-center text-base font-semibold text-accent underline underline-offset-4">
        Edit figures<span className="sr-only"> for {team}</span>
      </summary>
      <div ref={panel} className="grid gap-3 pb-3">
        <div>
          <label className={LABEL}>
            <span>
              Room under the first apron ($M, negative if over)<span className="sr-only"> for {team}</span>
            </span>
            <input
              id={apronRoomId(team)}
              inputMode="text"
              value={value.apronRoom}
              onChange={(e) => onChange({ ...value, apronRoom: e.target.value })}
              placeholder="unknown"
              className={`${FIELD} w-28`}
            />
          </label>
          {resetFigure("apronRoom", apronRoomId(team), "apron room")}
        </div>
        <div>
          <label className={LABEL}>
            <span>
              Hard cap<span className="sr-only"> for {team}</span>
            </span>
            <select
              id={id("hard-cap")}
              value={value.hardCap}
              onChange={(e) => onChange({ ...value, hardCap: e.target.value as CapTools["hardCap"] })}
              className={FIELD}
            >
              {Object.entries(HARD_CAPS).map(([cap, name]) => (
                <option key={cap} value={cap}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {resetFigure("hardCap", id("hard-cap"), "hard cap")}
        </div>
        <div>
          <label className={LABEL}>
            <span>
              Cap room before the trade ($M)<span className="sr-only"> for {team}</span>
            </span>
            <input
              id={id("cap-room")}
              inputMode="decimal"
              value={value.capRoom}
              onChange={(e) => onChange({ ...value, capRoom: e.target.value })}
              placeholder={sheet ? "none" : "unknown"}
              className={`${FIELD} w-28`}
            />
          </label>
          {resetFigure("capRoom", id("cap-room"), "cap room")}
        </div>
        <div>
          <label className={LABEL}>
            <span>
              Players on standard contracts (limit 15)<span className="sr-only"> for {team}</span>
            </span>
            <input
              id={id("roster-size")}
              inputMode="numeric"
              value={value.rosterSize}
              onChange={(e) => onChange({ ...value, rosterSize: e.target.value })}
              placeholder="unknown"
              className={`${FIELD} w-28`}
            />
          </label>
          {resetFigure("rosterSize", id("roster-size"), "players on standard contracts")}
        </div>

        <h5 ref={list} tabIndex={-1} className="mt-2 text-base font-semibold">
          Exceptions, amount left ($M)
        </h5>
        {value.exceptions.map((e, n) => {
          const listed = row?.exceptions?.find((s) => s.id === e.id);
          const name = `${listed?.player ? `${listed.player} ` : ""}${listed?.player ? "trade exception" : kindName(e.kind, types)}`;
          const field = id(`exception-${e.id}`);
          return (
            <div key={e.id} className="border-t border-line pt-3">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {listed || !types.some((t) => t.id === e.kind) ? (
                  <label htmlFor={field} className="min-w-40 flex-1 text-base text-ink2">
                    {name}
                  </label>
                ) : (
                  <select
                    aria-label={`Kind of exception ${n + 1} for ${team}`}
                    value={e.kind}
                    onChange={(ev) =>
                      setRow(e.id, { kind: ev.target.value, amount: seasonAmount(ev.target.value), prior_season: false, expires: null })
                    }
                    className={`${FIELD} min-w-40 flex-1`}
                  >
                    {types.map((t) => (
                      <option key={t.id} value={t.id}>
                        {kindName(t.id, types)}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  id={field}
                  aria-label={`${name}, amount left ($M)`}
                  inputMode="decimal"
                  value={e.amount}
                  onChange={(ev) => setRow(e.id, { amount: ev.target.value })}
                  placeholder="unknown"
                  className={`${FIELD} w-28`}
                />
                <button
                  type="button"
                  onClick={() => {
                    onChange({ ...value, exceptions: value.exceptions.filter((x) => x.id !== e.id) });
                    toList();
                  }}
                  className={LINK}
                >
                  Remove<span className="sr-only"> {name}</span>
                </button>
              </div>
              {e.kind === "trade_exception" && (
                <label className="flex min-h-11 w-fit items-center gap-3 text-base text-ink2">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-[rgb(var(--accent))]"
                    checked={e.prior_season}
                    onChange={(ev) => setRow(e.id, { prior_season: ev.target.checked })}
                  />
                  <span>
                    Made in an earlier season<span className="sr-only">: {name}</span>
                  </span>
                </label>
              )}
              {edits?.changed.includes(e) &&
                reset(field, name, wasText(e, sheet!), () => setRow(e.id, sheet!.exceptions.find((s) => s.id === e.id)!))}
            </div>
          );
        })}
        {edits?.removed.map((e) => {
          const player = row!.exceptions!.find((s) => s.id === e.id)?.player;
          const name = `${player ? `${player} trade exception` : kindName(e.kind, types)}, ${millions(Number(e.amount))}`;
          return (
            <p key={e.id} className="flex flex-wrap items-center gap-x-3 border-t border-line pt-1 text-base text-muted">
              <span>
                {linked ? "Not in the link" : "Removed"}: {name}
              </span>
              {!full && (
                <button
                  type="button"
                  onClick={() => {
                    onChange(putBack(value, e, sheet!));
                    toList();
                  }}
                  className={LINK}
                >
                  Put back<span className="sr-only"> {name}</span>
                </button>
              )}
            </p>
          );
        })}
        {full ? (
          <p className="text-sm text-muted">A check takes at most {MAX_EXCEPTIONS} exceptions for each team.</p>
        ) : (
          types.length > 0 && (
            <button type="button" onClick={add} className={`${LINK} justify-self-start`}>
              Add an exception<span className="sr-only"> for {team}</span>
            </button>
          )
        )}
      </div>
    </details>
  );
}
