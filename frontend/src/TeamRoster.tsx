import { useEffect, useMemo, useState } from "react";
import { getTeamRoster, type RosterPlayer } from "./api";
import type { ChangeTeam, TeamPartProps } from "./teamDraft";

export function useRoster(team: string, onChange: ChangeTeam) {
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [rosterLoading, setRosterLoading] = useState(false);

  useEffect(() => {
    let stale = false;
    setRosterLoading(true);
    getTeamRoster(team)
      .catch(() => ({ players: [] as RosterPlayer[] }))
      .then(({ players }) => {
        if (stale) return;
        setRoster(players);
        setRosterLoading(false);
        const ids = new Set(players.map((p) => p.player_id));
        // A shared trade can hold a player who has since left the list. Keep him in the trade as a typed line.
        onChange((t) => {
          const gone = players.length > 0 ? t.rosterIds.filter((id) => !ids.has(id)) : [];
          return {
            rosterIds: t.rosterIds.filter((id) => ids.has(id)),
            manualText: [t.manualText, ...gone.map((id) => `id:${id}`)].filter(Boolean).join("\n"),
          };
        });
      });
    return () => {
      stale = true;
    };
  }, [team]);

  return { roster, rosterLoading };
}

export function TeamRoster({
  value,
  onChange,
  roster,
  rosterLoading,
}: TeamPartProps & { roster: RosterPlayer[]; rosterLoading: boolean }) {
  const rosterWithIds = useMemo(
    () => roster.filter((p) => typeof p.player_id === "number" && !Number.isNaN(p.player_id)),
    [roster],
  );

  // The app recognises one-year minimum deals from the salary. Two-year ones have to be marked by hand.
  const maybeMinimum = rosterWithIds.filter(
    (p) => value.rosterIds.includes(p.player_id!) && !p.one_year_minimum && p.salary_mm != null && p.salary_mm < 4,
  );

  const canVeto = rosterWithIds.filter((p) => p.can_veto && value.rosterIds.includes(p.player_id!));

  return (
    <>
      <label className="mt-5 block text-sm font-medium text-ink2">
        Players on {value.label} (Ctrl/Cmd + click for multi-select)
        <select
          multiple
          size={Math.min(12, Math.max(5, rosterWithIds.length || 5))}
          value={value.rosterIds.map(String)}
          disabled={rosterLoading || rosterWithIds.length === 0}
          onChange={(e) =>
            onChange({ rosterIds: Array.from(e.target.selectedOptions).map((o) => parseInt(o.value, 10)) })
          }
          className="mt-2 w-full rounded-md border border-line bg-field px-2 py-2 text-xs text-ink outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2 disabled:opacity-50 sm:text-sm"
        >
          {rosterWithIds.map((p) => (
            <option key={p.player_id} value={String(p.player_id)}>
              {p.player_name}
              {p.no_trade_before ? ` · not before ${p.no_trade_before}` : ""}
              {p.can_veto ? " · can veto" : ""} · H {p.trade_value_score}
              {p.ml_value_score != null ? ` · ML ${p.ml_value_score}` : ""} · {p.salary_mm != null ? `$${p.salary_mm}M` : p.two_way ? "two-way" : "salary unknown"}
              {p.stats_season ? ` · ${p.stats_season} stats` : ""}
            </option>
          ))}
        </select>
      </label>
      {rosterLoading && <p className="mt-1 text-xs text-muted">Loading roster…</p>}
      {!rosterLoading && rosterWithIds.length === 0 && (
        <p className="mt-1 text-xs text-wait">No roster rows with player IDs for this team—use manual lines.</p>
      )}
      {!rosterLoading && rosterWithIds.length > 0 && (
        <p className="mt-1 text-xs text-muted">{value.rosterIds.length} selected from roster</p>
      )}
      {maybeMinimum.length > 0 && (
        <fieldset className="mt-3 text-xs text-ink2">
          <legend className="text-muted">On a two-year minimum contract?</legend>
          {maybeMinimum.map((p) => (
            <label key={p.player_id} className="mt-1.5 flex items-center gap-2">
              <input
                type="checkbox"
                checked={value.minimumIds.includes(p.player_id!)}
                onChange={(e) =>
                  onChange({ minimumIds: toggled(value.minimumIds, p.player_id!, e.target.checked) })
                }
              />
              {p.player_name} (${p.salary_mm}M)
            </label>
          ))}
        </fieldset>
      )}

      {canVeto.length > 0 && (
        <fieldset className="mt-3 text-xs text-ink2">
          <legend className="text-muted">Can veto a trade. Has the player agreed?</legend>
          {canVeto.map((p) => (
            <label key={p.player_id} className="mt-1.5 flex items-center gap-2">
              <input
                type="checkbox"
                checked={value.agreedIds.includes(p.player_id!)}
                onChange={(e) =>
                  onChange({ agreedIds: toggled(value.agreedIds, p.player_id!, e.target.checked) })
                }
              />
              {p.player_name}
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}

export function ManualPlayers({ value, onChange }: TeamPartProps) {
  return (
    <label className="mt-5 block text-sm font-medium text-ink2">
      Manual add (optional, appended after roster)
      <textarea
        value={value.manualText}
        onChange={(e) => onChange({ manualText: e.target.value })}
        rows={3}
        placeholder="One per line: Gilgeous-Alexander, James|LAL or id:2544"
        className="mt-2 w-full rounded-md border border-line bg-field px-3 py-3 text-sm text-ink placeholder:text-muted/60 outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
      />
    </label>
  );
}

function toggled(ids: number[], id: number, on: boolean): number[] {
  return on ? [...ids, id] : ids.filter((x) => x !== id);
}
