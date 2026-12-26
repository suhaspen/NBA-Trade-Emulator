import { useEffect, useState } from "react";
import { getCashAndRights, type CashAndRights } from "./api";
import type { ChangeTeam, TeamPartProps } from "./teamDraft";

const EMPTY_EXTRAS: CashAndRights = { draft_rights: [], cash: null };

/** One request answers for both the draft rights and the cash limits. */
export function useCashAndRights(leagueYear: number, team: string, onChange: ChangeTeam): CashAndRights {
  const [extras, setExtras] = useState<CashAndRights>(EMPTY_EXTRAS);

  useEffect(() => {
    let stale = false;
    setExtras(EMPTY_EXTRAS);
    getCashAndRights(leagueYear, team)
      .then((r) => {
        if (stale) return;
        const ids = new Set(r.draft_rights.map((d) => d.id));
        setExtras(r);
        onChange((t) => ({ rightsIds: t.rightsIds.filter((id) => ids.has(id)) }));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [leagueYear, team]);

  return extras;
}

export function TeamRights({
  value,
  onChange,
  rights,
}: TeamPartProps & { rights: CashAndRights["draft_rights"] }) {
  if (rights.length === 0) return null;
  return (
    <label className="mt-5 block text-sm font-medium text-ink2">
      Draft rights to unsigned players (multi-select)
      <select
        multiple
        size={Math.min(5, Math.max(2, rights.length))}
        value={value.rightsIds}
        onChange={(e) => onChange({ rightsIds: Array.from(e.target.selectedOptions).map((o) => o.value) })}
        className="mt-2 w-full rounded-md border border-line bg-field px-2 py-2 text-sm text-ink2 outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
      >
        {rights.map((r) => (
          <option key={r.id} value={r.id}>
            {r.label}
          </option>
        ))}
      </select>
    </label>
  );
}
