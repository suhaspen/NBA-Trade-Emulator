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
  const chosen = value.rightsIds.length;
  return (
    <details className="mt-5">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 text-base">
        <span className="font-semibold text-accent underline underline-offset-4">
          Draft rights to unsigned players<span className="sr-only"> of {value.label}</span>
        </span>
        {chosen > 0 && <span className="text-ink2">{chosen} in the trade</span>}
      </summary>
      <ul className="border-b border-line">
        {rights.map((r) => (
          <li key={r.id} className="border-t border-line">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1 text-base">
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-[rgb(var(--accent))]"
                checked={value.rightsIds.includes(r.id)}
                onChange={(e) => {
                  const add = e.target.checked;
                  onChange((t) => ({ rightsIds: [...t.rightsIds.filter((id) => id !== r.id), ...(add ? [r.id] : [])] }));
                }}
              />
              <span>{r.label}</span>
            </label>
          </li>
        ))}
      </ul>
    </details>
  );
}
