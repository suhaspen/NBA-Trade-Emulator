import { useEffect, useState } from "react";
import { getPicks } from "./api";
import type { ChangeTeam, TeamPartProps } from "./teamDraft";

export type PickOption = { id: string; label: string; trade_value: number };

/** Each team lists its own picks. Selections that are no longer offered are dropped. */
export function usePicks(leagueYear: number, team: string, onChange: ChangeTeam): PickOption[] {
  const [picks, setPicks] = useState<PickOption[]>([]);

  useEffect(() => {
    let stale = false;
    getPicks(leagueYear, team)
      .then((r) => {
        if (stale) return;
        const ids = new Set(r.picks.map((p) => p.id));
        setPicks(r.picks);
        onChange((t) => ({ pickIds: t.pickIds.filter((id) => ids.has(id)) }));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [leagueYear, team]);

  return picks;
}

export function TeamPicks({ value, onChange, picks }: TeamPartProps & { picks: PickOption[] }) {
  return (
    <label className="mt-5 block text-sm font-medium text-ink2">
      Draft picks (multi-select)
      {picks.length === 0 ? (
        <p className="mt-2 rounded-md border border-line bg-panel px-3 py-2.5 text-xs text-wait">
          No picks left for this season year in the catalog. Try a lower year or add picks in{" "}
          <code className=" text-wait">picks.py</code>.
        </p>
      ) : (
        <select
          multiple
          size={7}
          value={value.pickIds}
          onChange={(e) => onChange({ pickIds: Array.from(e.target.selectedOptions).map((o) => o.value) })}
          className="mt-2 w-full rounded-md border border-line bg-field px-2 py-2 text-sm text-ink2 outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
        >
          {picks.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label} (TV {p.trade_value})
            </option>
          ))}
        </select>
      )}
    </label>
  );
}
