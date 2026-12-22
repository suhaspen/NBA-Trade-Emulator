import type { ExceptionType } from "./api";

type ExceptionRow = { kind: string; amount: string; prior_season: boolean };

/** Ways a team can take on salary besides matching it. Amounts stay as typed text until submit. */
export type CapTools = { capRoom: string; exceptions: ExceptionRow[] };

export const EMPTY_CAP_TOOLS: CapTools = { capRoom: "", exceptions: [] };

const MAX_EXCEPTIONS = 8;

function parseAmount(text: string, what: string): number {
  const n = Number(text.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0) throw new Error(`${what}: enter an amount in $M, such as 14.1.`);
  return n;
}

/** Request fields for one side. Throws a readable error for an amount that is not a number. */
export function capToolsBody(v: CapTools, types: ExceptionType[]) {
  return {
    cap_room_mm: v.capRoom.trim() ? parseAmount(v.capRoom, "Cap room") : null,
    exceptions: v.exceptions.map((e) => {
      const label = types.find((t) => t.id === e.kind)?.label ?? e.kind;
      if (!e.amount.trim()) throw new Error(`${label}: enter the amount left.`);
      return { kind: e.kind, amount_mm: parseAmount(e.amount, label), prior_season: e.prior_season };
    }),
  };
}

export function CapToolsInput({
  team,
  value,
  onChange,
  types,
  leagueYear,
}: {
  team: string;
  value: CapTools;
  onChange: (v: CapTools) => void;
  types: ExceptionType[];
  leagueYear: number;
}) {
  const field =
    "rounded-xl border border-line bg-elevated px-3 py-2 text-sm text-ink shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2";
  const seasonAmount = (kind: string) => {
    const amount = types.find((t) => t.id === kind)?.season_amounts_mm[String(leagueYear)];
    return amount != null ? String(amount) : "";
  };
  const setRow = (i: number, row: Partial<ExceptionRow>) =>
    onChange({ ...value, exceptions: value.exceptions.map((e, j) => (j === i ? { ...e, ...row } : e)) });

  return (
    <fieldset className="mt-5">
      <legend className="text-sm font-medium text-ink2">Cap room and exceptions {team} can use</legend>
      <label className="mt-2 flex items-center gap-3 text-sm text-ink2">
        Cap room before the trade ($M)
        <input
          inputMode="decimal"
          value={value.capRoom}
          onChange={(e) => onChange({ ...value, capRoom: e.target.value })}
          placeholder="none"
          className={`${field} w-24 font-mono`}
        />
      </label>
      {value.exceptions.map((e, i) => (
        <div key={i} className="mt-2 flex flex-wrap items-center gap-2">
          <select
            aria-label="Exception"
            value={e.kind}
            onChange={(ev) =>
              setRow(i, { kind: ev.target.value, amount: seasonAmount(ev.target.value), prior_season: false })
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
            className={`${field} w-24 font-mono`}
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
