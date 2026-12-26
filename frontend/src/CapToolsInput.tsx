import { useEffect } from "react";
import { getTeamCap, type ExceptionType, type TeamCap } from "./api";
import type { ChangeTeam, TeamDraft } from "./teamDraft";
import type { CapState } from "./tradeState";

type ExceptionRow = { kind: string; amount: string; prior_season: boolean; note?: string };

/** Ways a team can take on salary besides matching it. Amounts stay as typed text until submit. */
export type CapTools = {
  apronRoom: string;
  hardCap: "" | "first" | "second";
  capRoom: string;
  rosterSize: string;
  exceptions: ExceptionRow[];
  /** Where the values came from; absent when the cap sheet does not cover the team. */
  sheet?: Pick<TeamCap, "as_of" | "doubts" | "credit">;
  /** Season end year of the shared link these came from; absent when they did not come from one. */
  fromLink?: number;
};

export const EMPTY_CAP_TOOLS: CapTools = { apronRoom: "", hardCap: "", capRoom: "", rosterSize: "", exceptions: [] };

const MAX_EXCEPTIONS = 8;

/** Lets a verdict that assumed the apron position lead to where it is entered. */
export const apronRoomId = (team: string) => `apron-room-${team}`;

export function fromSheet(row: TeamCap): CapTools {
  if (!row.available) return EMPTY_CAP_TOOLS;
  const text = (n: number | null | undefined) => (n == null ? "" : String(n));
  return {
    apronRoom: text(row.first_apron_room_mm),
    hardCap: row.hard_cap ?? "",
    capRoom: text(row.cap_room_mm),
    rosterSize: text(row.standard_players),
    exceptions: (row.exceptions ?? []).slice(0, MAX_EXCEPTIONS).map((e) => ({ ...e, amount: String(e.amount_mm) })),
    sheet: { as_of: row.as_of, doubts: row.doubts, credit: row.credit },
  };
}

export function parseAmount(text: string, what: string, allowNegative = false): number {
  const n = Number(text.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || (n < 0 && !allowNegative)) throw new Error(`${what}: enter an amount in $M, such as 14.1.`);
  return n;
}

/** Request fields for one side. Throws a readable error for an amount that is not a number. */
export function capToolsBody(v: CapTools, types: ExceptionType[]) {
  if (v.hardCap && !v.apronRoom.trim()) throw new Error("Enter the apron room so the hard cap can be checked.");
  const size = v.rosterSize.trim();
  if (size && !(/^\d+$/.test(size) && Number(size) <= 21)) throw new Error("Roster size: enter a whole number up to 21.");
  return {
    standard_players: size ? Number(size) : null,
    first_apron_room_mm: v.apronRoom.trim() ? parseAmount(v.apronRoom, "Apron room", true) : null,
    hard_cap: v.hardCap || null,
    cap_room_mm: v.capRoom.trim() ? parseAmount(v.capRoom, "Cap room") : null,
    exceptions: v.exceptions.map((e) => {
      const label = types.find((t) => t.id === e.kind)?.label ?? e.kind;
      if (!e.amount.trim()) throw new Error(`${label}: enter the amount left.`);
      return { kind: e.kind, amount_mm: parseAmount(e.amount, label), prior_season: e.prior_season };
    }),
  };
}

/** Start from the cap sheet, or from a shared link's figures. Changing team or season replaces what was typed. */
export function useCapFigures(value: TeamDraft, leagueYear: number, onChange: ChangeTeam) {
  useEffect(() => {
    if (value.capTools.fromLink === leagueYear) return;
    let stale = false;
    onChange({ capTools: EMPTY_CAP_TOOLS, capLoad: undefined });
    getTeamCap(value.label, leagueYear)
      .then((row): Partial<TeamDraft> => ({
        capTools: fromSheet(row),
        capLoad: { year: leagueYear, state: row.available ? "ready" : "missing" },
      }))
      // Keep what was typed while waiting: there is nothing to replace it with.
      .catch((): Partial<TeamDraft> => ({ capLoad: { year: leagueYear, state: "failed" } }))
      .then((change) => !stale && onChange(change));
    return () => {
      stale = true;
    };
  }, [leagueYear, value.label, value.capTry]);
}

export function CapToolsInput({
  team,
  state,
  onReload,
  value,
  onChange,
  types,
  leagueYear,
}: {
  team: string;
  state: CapState;
  onReload: () => void;
  value: CapTools;
  onChange: (v: CapTools) => void;
  types: ExceptionType[];
  leagueYear: number;
}) {
  const field =
    "rounded-md border border-line bg-field px-3 py-2 text-sm text-ink outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2";
  const seasonAmount = (kind: string) => {
    const amount = types.find((t) => t.id === kind)?.season_amounts_mm[String(leagueYear)];
    return amount != null ? String(amount) : "";
  };
  const setRow = (i: number, row: Partial<ExceptionRow>) =>
    onChange({ ...value, exceptions: value.exceptions.map((e, j) => (j === i ? { ...e, ...row } : e)) });

  return (
    <fieldset className="mt-5">
      <legend className="text-sm font-medium text-ink2">Cap room, exceptions and roster size for {team}</legend>
      {state === "loading" && <p className="mt-1.5 text-sm text-muted">Loading {team}'s cap figures…</p>}
      {state === "missing" && (
        <p className="mt-1.5 text-sm text-wait">
          The cap sheet does not cover {team} this season. Enter the figures you know.
        </p>
      )}
      {state === "failed" && (
        <p className="mt-1.5 text-sm text-wait">
          {team}'s cap figures did not load. Enter the figures you know, or{" "}
          <button type="button" onClick={onReload} className="min-h-11 font-semibold text-accent underline">
            load them again
          </button>
          .
        </p>
      )}
      {value.sheet && (
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          Filled in from public estimates by{" "}
          <a href={value.sheet.credit?.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
            {value.sheet.credit?.name}
          </a>{" "}
          ({value.sheet.credit?.license}), as of {value.sheet.as_of}. Edit anything that has changed.
          {(value.sheet.doubts ?? []).map((d) => (
            <span key={d} className="mt-1 block text-wait">
              Check: {d}.
            </span>
          ))}
        </p>
      )}
      {value.fromLink != null && (
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          Filled in from the shared link. The figures may have changed since it was made.
        </p>
      )}
      <label className="mt-2 flex items-center gap-3 text-sm text-ink2">
        Room under the first apron ($M, negative if over)
        <input
          id={apronRoomId(team)}
          inputMode="text"
          value={value.apronRoom}
          onChange={(e) => onChange({ ...value, apronRoom: e.target.value })}
          placeholder="unknown"
          className={`${field} w-24`}
        />
      </label>
      <label className="mt-2 flex items-center gap-3 text-sm text-ink2">
        Hard cap
        <select
          value={value.hardCap}
          onChange={(e) => onChange({ ...value, hardCap: e.target.value as CapTools["hardCap"] })}
          className={field}
        >
          <option value="">none</option>
          <option value="first">first apron</option>
          <option value="second">second apron</option>
        </select>
      </label>
      <label className="mt-2 flex items-center gap-3 text-sm text-ink2">
        Cap room before the trade ($M)
        <input
          inputMode="decimal"
          value={value.capRoom}
          onChange={(e) => onChange({ ...value, capRoom: e.target.value })}
          placeholder="none"
          className={`${field} w-24`}
        />
      </label>
      <label className="mt-2 flex items-center gap-3 text-sm text-ink2">
        Players on standard contracts (limit 15)
        <input
          inputMode="numeric"
          value={value.rosterSize}
          onChange={(e) => onChange({ ...value, rosterSize: e.target.value })}
          placeholder="unknown"
          className={`${field} w-24`}
        />
      </label>
      {value.exceptions.map((e, i) => (
        <div key={i} className="mt-2 flex flex-wrap items-center gap-2">
          <select
            aria-label="Exception"
            value={e.kind}
            onChange={(ev) =>
              setRow(i, { kind: ev.target.value, amount: seasonAmount(ev.target.value), prior_season: false, note: "" })
            }
            className={`${field} min-w-0 flex-1`}
          >
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
          <input
            aria-label="Amount left ($M)"
            inputMode="decimal"
            value={e.amount}
            onChange={(ev) => setRow(i, { amount: ev.target.value })}
            placeholder="$M left"
            className={`${field} w-24`}
          />
          <button
            type="button"
            aria-label="Remove exception"
            onClick={() => onChange({ ...value, exceptions: value.exceptions.filter((_, j) => j !== i) })}
            className="px-2 py-1 text-sm text-muted hover:text-ink"
          >
            ✕
          </button>
          {e.kind === "trade_exception" && (
            <label className="flex w-full items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={e.prior_season}
                onChange={(ev) => setRow(i, { prior_season: ev.target.checked })}
              />
              Created in an earlier season
              {e.note && <span>({e.note})</span>}
            </label>
          )}
        </div>
      ))}
      {types.length > 0 && value.exceptions.length < MAX_EXCEPTIONS && (
        <button
          type="button"
          onClick={() =>
            onChange({
              ...value,
              exceptions: [
                ...value.exceptions,
                { kind: types[0]!.id, amount: seasonAmount(types[0]!.id), prior_season: false },
              ],
            })
          }
          className="mt-2 text-sm font-medium text-accent hover:underline"
        >
          + Add exception
        </button>
      )}
    </fieldset>
  );
}
