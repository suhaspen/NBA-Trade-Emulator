import { useEffect, useRef, useState, type ReactNode } from "react";
import { getTeamRoster, type RosterPlayer } from "./api";
import { lineKey } from "./playerLines";
import { millions } from "./results";
import { rosterRows, rosterTags, type RosterRow, type SortBy } from "./rosterRows";
import { SendButton } from "./SendButton";
import { destination, focusTeam, type ChangeTeam, type TeamPartProps } from "./teamDraft";
import { travelBack, travelToBar } from "./travel";

const FIELD =
  "min-h-11 rounded-md border border-control bg-field px-3 text-base text-ink outline-none ring-accent/20 focus:border-accent/40 focus:ring-2";

export type Roster = { state: "loading" | "ready" | "failed"; players: RosterPlayer[]; reload: () => void };

export function useRoster(team: string, onChange: ChangeTeam): Roster {
  const [loaded, setLoaded] = useState<Omit<Roster, "reload">>({ state: "loading", players: [] });
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let stale = false;
    setLoaded({ state: "loading", players: [] });
    getTeamRoster(team)
      .then(({ players }) => {
        if (stale) return;
        setLoaded({ state: "ready", players });
        const ids = new Set(players.map((p) => p.player_id));
        // A shared trade can hold a player who has since left the list. Keep him in the trade as a typed line.
        onChange((t) => {
          const gone = players.length > 0 ? t.rosterIds.filter((id) => !ids.has(id)) : [];
          return {
            rosterIds: t.rosterIds.filter((id) => ids.has(id)),
            manualText: [t.manualText, ...gone.map((id) => `id:${id}`)].filter(Boolean).join("\n"),
          };
        });
      })
      .catch(() => !stale && setLoaded({ state: "failed", players: [] }));
    return () => {
      stale = true;
    };
  }, [team, tries]);

  return { ...loaded, reload: () => setTries((n) => n + 1) };
}

/** The team's players, each with a button that sends him. A sent player keeps his place. */
export function TeamRoster({
  value,
  onChange,
  roster,
  others,
  colors,
}: TeamPartProps & { roster: Roster; others: string[]; colors: Record<string, string> }) {
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("salary");
  const team = value.label;

  if (roster.state === "loading") return <p className="mt-5 text-base text-muted">Loading roster…</p>;
  if (roster.state === "failed") {
    return (
      <p className="mt-5 text-base text-wait">
        The {team} roster did not load.{" "}
        <button type="button" onClick={() => {
            // This button goes away while the roster loads.
            focusTeam(team);
            roster.reload();
          }}
          className="min-h-11 font-semibold text-accent underline">
          Load {team} roster
        </button>
      </p>
    );
  }
  if (roster.players.length === 0) {
    return <p className="mt-5 text-base text-wait">No players are on file for {team}. You can still type a name below.</p>;
  }

  const rows = rosterRows(roster.players, search, sortBy);
  return (
    <div className="mt-4 [container-type:inline-size]">
      <div className="flex flex-wrap gap-3">
        <input
          type="search"
          aria-label={`Search ${team} players`}
          placeholder={`Search ${team} players`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={`min-w-40 flex-1 placeholder:text-muted ${FIELD}`}
        />
        <label className="flex items-center gap-2 text-base text-muted">
          <span>
            Sort by<span className="sr-only"> for {team} players</span>
          </span>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} className={FIELD}>
            <option value="salary">Salary</option>
            <option value="value">Trade value</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>

      {/* Each row says what its numbers are, so these are only for the eye. */}
      <div className={`mt-3 hidden items-end pb-1 text-right text-sm leading-tight text-muted wide:grid ${COLUMNS}`} aria-hidden>
        <span className="pl-3 text-left">Player</span>
        <span>Age</span>
        <span>Salary</span>
        <span>Years left</span>
        <span>Trade value</span>
      </div>
      <ul aria-label={`${team} players`} className="border-b border-line narrow:mt-3">
        {rows.map((p) => (
          <Row key={p.player_id} player={p} value={value} onChange={onChange} others={others} colors={colors} />
        ))}
      </ul>
      {rows.length === 0 && <p className="mt-3 text-base text-muted">No {team} player matches “{search.trim()}”.</p>}
    </div>
  );
}

const COLUMNS = "wide:grid-cols-[minmax(0,1fr)_2rem_4.75rem_4.25rem_2.75rem_6.75rem] wide:gap-x-3";

function Row({
  player: p,
  value,
  onChange,
  others,
  colors,
}: TeamPartProps & { player: RosterRow; others: string[]; colors: Record<string, string> }) {
  const name = useRef<HTMLSpanElement>(null);
  const id = p.player_id;
  const key = lineKey(p);
  const sent = value.rosterIds.includes(id);
  const to = destination(value, key, others);

  const send = (team: string, pointer: boolean) => {
    onChange((t) => ({ rosterIds: [...without(t.rosterIds, id), id], to: { ...t.to, [key]: team } }));
    if (pointer) travelToBar(key, name.current!, p.player_name, team, colors[team]!);
  };
  const undo = () => {
    // Consent was to this trade, so it does not carry over to the next one.
    onChange((t) => {
      const { [key]: _, ...rest } = t.to;
      return { rosterIds: without(t.rosterIds, id), agreedIds: without(t.agreedIds, id), to: rest };
    });
    travelBack(key);
  };

  const cell = "wide:text-right wide:text-base";
  const years = p.contract_years_remaining;
  return (
    <li className={`relative border-t border-line ${sent ? "bg-panel" : ""}`}>
      {sent && <span className="absolute inset-y-0 left-0 w-1 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: colors[to] }} aria-hidden />}
      <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 ${COLUMNS}`}>
        <div className="flex flex-wrap items-center gap-x-3 pl-3 narrow:pt-1.5 wide:py-1">
          <span ref={name} className="text-base font-semibold">
            {p.player_name}
          </span>
          {sent && (
            <span className="text-sm font-semibold">
              Going to{" "}
              <span className="inline-block px-1.5 text-white ring-1 ring-white/25" style={{ backgroundColor: colors[to] }}>
                {to}
              </span>
            </span>
          )}
          {rosterTags(p).map((tag) => (
            <span key={tag.text} className={`text-sm ${tag.kind === "limit" ? "font-semibold text-wait" : "text-muted"}`}>
              {tag.text}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap gap-x-3 pb-1.5 pl-3 text-sm tabular-nums text-ink2 narrow:row-start-2 wide:contents">
          <span className={cell}>
            <Unit>Age </Unit>
            {p.age ?? "unknown"}
          </span>
          <span className={`${cell} ${p.salary_mm != null ? "font-semibold text-ink" : p.two_way ? "" : "font-semibold text-wait"}`}>
            <span className="sr-only">Salary </span>
            {p.salary_mm != null ? millions(p.salary_mm) : p.two_way ? "no cap hit" : "unknown"}
          </span>
          <span className={cell}>
            {years == null && <Unit>Years left </Unit>}
            {years ?? "unknown"}
            {years != null && <Unit> {years === 1 ? "year" : "years"} left</Unit>}
          </span>
          <span className={cell}>
            <Unit>Trade value </Unit>
            {p.trade_value_score.toFixed(1)}
          </span>
        </div>
        <div className="text-right narrow:col-start-2 narrow:row-span-2 narrow:row-start-1">
          <SendButton name={p.player_name} sent={sent} others={others} colors={colors} onSend={send} onUndo={undo} />
        </div>
      </div>
      {sent && p.can_veto && (
        <Question ids={value.agreedIds} id={id} onIds={(agreedIds) => onChange({ agreedIds })}>
          {p.player_name} has agreed to this trade
        </Question>
      )}
      {/* The app recognises one-year minimum deals from the salary. Two-year ones have to be marked by hand. */}
      {sent && !p.one_year_minimum && p.salary_mm != null && p.salary_mm < 4 && (
        <Question ids={value.minimumIds} id={id} onIds={(minimumIds) => onChange({ minimumIds })}>
          {p.player_name} is on a two-year minimum contract
        </Question>
      )}
    </li>
  );
}

/** Says what a number is. Where the columns have headings, only a screen reader needs it. */
function Unit({ children }: { children: ReactNode }) {
  return <span className="wide:sr-only">{children}</span>;
}

function Question({
  ids,
  id,
  onIds,
  children,
}: {
  ids: number[];
  id: number;
  onIds: (ids: number[]) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 text-base">
      <input
        type="checkbox"
        className="size-5 shrink-0 accent-[rgb(var(--accent))]"
        checked={ids.includes(id)}
        onChange={(e) => onIds(e.target.checked ? [...ids, id] : without(ids, id))}
      />
      <span>{children}</span>
    </label>
  );
}

/** Typed names, for a player the roster does not list. Open from the start when the trade has some. */
export function ManualPlayers({ value, onChange }: TeamPartProps) {
  const [open, setOpen] = useState(false);
  const typed = value.manualText !== "";
  useEffect(() => {
    if (typed) setOpen(true);
  }, [typed]);

  return (
    <details className="mt-2" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex min-h-11 cursor-pointer items-center text-base font-semibold text-accent underline underline-offset-4">
        Can't find a player?<span className="sr-only"> {value.label}</span>
      </summary>
      <label className="block text-base">
        Type the players {value.label} sends, one per line
        <textarea
          value={value.manualText}
          onChange={(e) => onChange({ manualText: e.target.value })}
          rows={3}
          className="mt-2 w-full rounded-md border border-control bg-field px-3 py-2 text-base text-ink outline-none ring-accent/20 focus:border-accent/40 focus:ring-2"
        />
        <span className="block text-sm text-muted">
          A name, a name and team such as James|LAL, or an NBA.com player number such as id:2544.
        </span>
      </label>
    </details>
  );
}

const without = (ids: number[], id: number) => ids.filter((x) => x !== id);
