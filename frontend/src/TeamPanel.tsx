import { useEffect, useMemo, useState } from "react";
import {
  getCashAndRights,
  getPicks,
  getTeamCap,
  getTeamRoster,
  type CashAndRights,
  type ExceptionType,
  type RosterPlayer,
} from "./api";
import { EMPTY_CAP_TOOLS, CapToolsInput, capToolsBody, fromSheet, parseAmount, type CapTools } from "./CapToolsInput";
import { lineKey, mergeRosterAndManualLines, parsePlayerLines } from "./playerLines";
import { teamOptionLabel } from "./teamMeta";

type PickOption = { id: string; label: string; trade_value: number };

/** Everything the user has entered for one team. */
export type TeamDraft = {
  /** Stays the same when the franchise changes, so React keeps each panel. */
  id: number;
  label: string;
  bracket: string;
  rosterIds: number[];
  minimumIds: number[];
  agreedIds: number[];
  manualText: string;
  pickIds: string[];
  rightsIds: string[];
  /** Cash sent to each team in $M, as typed. */
  cash: Record<string, string>;
  capTools: CapTools;
  /** Chosen destination by asset key; see destination(). */
  to: Record<string, string>;
};

export function emptyTeam(id: number, label: string): TeamDraft {
  return {
    id,
    label,
    bracket: "auto",
    rosterIds: [],
    minimumIds: [],
    agreedIds: [],
    manualText: "",
    pickIds: [],
    rightsIds: [],
    cash: {},
    capTools: EMPTY_CAP_TOOLS,
    to: {},
  };
}

export const pickKey = (id: string) => `pick:${id}`;
export const rightsKey = (id: string) => `rights:${id}`;

const EMPTY_EXTRAS: CashAndRights = { draft_rights: [], cash: null };
/** The API refuses more. Above it the amount was most likely typed in dollars. */
const MAX_CASH_MM = 100;

/** The team an asset goes to: the one chosen, or the first other team until one is. */
function destination(t: TeamDraft, key: string, others: string[]): string {
  const chosen = t.to[key];
  return chosen && others.includes(chosen) ? chosen : others[0]!;
}

/** Request fields for one team. Throws a readable error for an amount that is not a number. */
export function teamBody(t: TeamDraft, others: string[], types: ExceptionType[]) {
  return {
    label: t.label,
    salary_bracket: t.bracket,
    players: mergeRosterAndManualLines(t.rosterIds, t.manualText, t.minimumIds, t.agreedIds).map((p) => ({
      ...p,
      to: destination(t, lineKey(p), others),
    })),
    picks: t.pickIds.map((id) => ({ id, to: destination(t, pickKey(id), others) })),
    draft_rights: t.rightsIds.map((id) => ({ id, to: destination(t, rightsKey(id), others) })),
    cash: others.flatMap((to) => {
      const text = t.cash[to]?.trim();
      if (!text) return [];
      const what = `Cash from ${t.label} to ${to}`;
      const amount_mm = parseAmount(text, what);
      if (amount_mm > MAX_CASH_MM) throw new Error(`${what}: enter the amount in $M, such as 1.1.`);
      return amount_mm > 0 ? [{ amount_mm, to }] : [];
    }),
    ...capToolsBody(t.capTools, types),
  };
}

/** One look per team, repeating after the fourth. */
const LOOKS = [
  {
    bar: "from-sky-400 via-cyan-400 to-sky-500",
    soft: "border-sky-400/20 bg-gradient-to-br from-accentsoft/40 to-surface2/90",
    badge: "border-sky-400/30 bg-accentsoft text-accent ring-sky-400/25",
  },
  {
    bar: "from-violet-400 via-indigo-400 to-violet-500",
    soft: "border-sideb/25 bg-gradient-to-br from-sidebsoft/35 to-surface2/90",
    badge: "border-sideb/30 bg-sidebsoft text-sideb ring-sideb/25",
  },
  {
    bar: "from-amber-400 via-orange-400 to-amber-500",
    soft: "border-amber-400/20 bg-gradient-to-br from-amber-500/10 to-surface2/90",
    badge: "border-amber-400/30 bg-amber-500/10 text-amber-300 ring-amber-400/25",
  },
  {
    bar: "from-emerald-400 via-teal-400 to-emerald-500",
    soft: "border-emerald-400/20 bg-gradient-to-br from-emerald-500/10 to-surface2/90",
    badge: "border-emerald-400/30 bg-emerald-500/10 text-emerald-300 ring-emerald-400/25",
  },
];

export function TeamPanel({
  index,
  value,
  onChange,
  onTeam,
  onRemove,
  teamOptions,
  teamsLoading,
  others,
  brackets,
  exceptionTypes,
  leagueYear,
}: {
  index: number;
  value: TeamDraft;
  onChange: (change: Partial<TeamDraft> | ((t: TeamDraft) => Partial<TeamDraft>)) => void;
  onTeam: (code: string) => void;
  /** Absent when only two teams are left. */
  onRemove?: () => void;
  teamOptions: string[];
  teamsLoading: boolean;
  /** Labels of the other teams in the trade. */
  others: string[];
  brackets: Array<{ id: string; short_label: string; rule: string }>;
  exceptionTypes: ExceptionType[];
  leagueYear: number;
}) {
  const { bar, soft, badge } = LOOKS[index % LOOKS.length]!;
  const letter = String.fromCharCode(65 + index);
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [picks, setPicks] = useState<PickOption[]>([]);
  const [extras, setExtras] = useState<CashAndRights>(EMPTY_EXTRAS);

  useEffect(() => {
    let stale = false;
    setRosterLoading(true);
    getTeamRoster(value.label)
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
  }, [value.label]);

  /** Each team lists its own picks. Selections that are no longer offered are dropped. */
  useEffect(() => {
    let stale = false;
    getPicks(leagueYear, value.label)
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
  }, [leagueYear, value.label]);

  useEffect(() => {
    let stale = false;
    setExtras(EMPTY_EXTRAS);
    getCashAndRights(leagueYear, value.label)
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
  }, [leagueYear, value.label]);

  /** Start from the cap sheet, or from a shared link's figures. Changing team or season replaces what was typed. */
  useEffect(() => {
    if (value.capTools.fromLink === leagueYear) return;
    let stale = false;
    onChange({ capTools: EMPTY_CAP_TOOLS });
    getTeamCap(value.label, leagueYear)
      .then((row) => !stale && onChange({ capTools: fromSheet(row) }))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [leagueYear, value.label]);

  const rosterWithIds = useMemo(
    () => roster.filter((p) => typeof p.player_id === "number" && !Number.isNaN(p.player_id)),
    [roster],
  );

  // The app recognises one-year minimum deals from the salary. Two-year ones have to be marked by hand.
  const maybeMinimum = rosterWithIds.filter(
    (p) => value.rosterIds.includes(p.player_id!) && !p.one_year_minimum && p.salary_mm != null && p.salary_mm < 4,
  );

  const canVeto = rosterWithIds.filter((p) => p.can_veto && value.rosterIds.includes(p.player_id!));

  const assets = [
    ...value.rosterIds.map((id) => ({
      key: lineKey({ player_id: id }),
      name: roster.find((p) => p.player_id === id)?.player_name ?? `Player ${id}`,
    })),
    ...parsePlayerLines(value.manualText).map((p) => ({
      key: lineKey(p),
      name: p.query || `Player ${p.player_id}`,
    })),
    ...value.pickIds.map((id) => ({ key: pickKey(id), name: picks.find((p) => p.id === id)?.label ?? id })),
    ...value.rightsIds.map((id) => ({
      key: rightsKey(id),
      name: extras.draft_rights.find((r) => r.id === id)?.label ?? id,
    })),
  ];

  return (
    <div className={`relative overflow-hidden rounded-2xl border ${soft} p-6 shadow-card`}>
      <div className={`absolute left-0 top-0 h-full w-1 bg-gradient-to-b ${bar}`} aria-hidden />
      <div className="pointer-events-none absolute -right-16 -top-16 h-40 w-40 rounded-full bg-gradient-to-br from-white/[0.04] to-transparent blur-2xl" />
      <div className="relative">
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <span
            className={`inline-flex items-center rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-wider ring-1 ${badge}`}
          >
            Team {letter} · Sending
          </span>
          {teamsLoading && <span className="text-xs text-muted">Loading teams…</span>}
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="ml-auto rounded-lg border border-white/10 px-3 py-1 text-xs font-medium text-ink2 transition hover:border-white/20 hover:text-ink"
            >
              Remove {value.label}
            </button>
          )}
        </div>

        <label className="block text-sm font-medium text-ink2">
          Franchise
          <select
            className="team-select mt-2 w-full appearance-none rounded-xl border border-line bg-elevated px-3 py-3 text-sm font-semibold text-ink shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2 disabled:opacity-50"
            value={value.label}
            disabled={teamsLoading || teamOptions.length === 0}
            onChange={(e) => onTeam(e.target.value)}
          >
            {teamOptions.map((code) => (
              <option key={code} value={code}>
                {teamOptionLabel(code)}
              </option>
            ))}
          </select>
        </label>
        <p className="mt-1.5 text-xs text-muted">
          Teams already in this trade are left out of the list.
        </p>

        <label className="mt-5 block text-sm font-medium text-ink2">
          Apron tier after the trade
          <select
            value={value.bracket}
            onChange={(e) => onChange({ bracket: e.target.value })}
            className="team-select mt-2 w-full appearance-none rounded-xl border border-line bg-elevated px-3 py-3 text-sm text-ink2 shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
          >
            <option value="auto">Work it out from the apron room below</option>
            {brackets.map((b) => (
              <option key={b.id} value={b.id}>
                {b.short_label} ({b.rule})
              </option>
            ))}
          </select>
        </label>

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
            className="mt-2 w-full rounded-xl border border-line bg-[#0d1018] px-2 py-2 font-mono text-xs text-ink shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2 disabled:opacity-50 sm:text-sm"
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
          <p className="mt-1 text-xs text-amber-400/90">No roster rows with player IDs for this team—use manual lines.</p>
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

        <CapToolsInput
          team={value.label}
          value={value.capTools}
          onChange={(capTools) => onChange({ capTools })}
          types={exceptionTypes}
          leagueYear={leagueYear}
        />

        <label className="mt-5 block text-sm font-medium text-ink2">
          Manual add (optional, appended after roster)
          <textarea
            value={value.manualText}
            onChange={(e) => onChange({ manualText: e.target.value })}
            rows={3}
            placeholder="e.g. Gilgeous-Alexander or id:1628983"
            className="mt-2 w-full rounded-xl border border-line bg-elevated px-3 py-3 font-mono text-sm text-ink placeholder:text-muted/60 shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
          />
        </label>

        <label className="mt-5 block text-sm font-medium text-ink2">
          Draft picks (multi-select)
          {picks.length === 0 ? (
            <p className="mt-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200/95">
              No picks left for this season year in the catalog. Try a lower year or add picks in{" "}
              <code className="font-mono text-amber-300">picks.py</code>.
            </p>
          ) : (
            <select
              multiple
              size={7}
              value={value.pickIds}
              onChange={(e) => onChange({ pickIds: Array.from(e.target.selectedOptions).map((o) => o.value) })}
              className="mt-2 w-full rounded-xl border border-line bg-[#0d1018] px-2 py-2 text-sm text-ink2 shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
            >
              {picks.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} (TV {p.trade_value})
                </option>
              ))}
            </select>
          )}
        </label>

        {extras.draft_rights.length > 0 && (
          <label className="mt-5 block text-sm font-medium text-ink2">
            Draft rights to unsigned players (multi-select)
            <select
              multiple
              size={Math.min(5, Math.max(2, extras.draft_rights.length))}
              value={value.rightsIds}
              onChange={(e) => onChange({ rightsIds: Array.from(e.target.selectedOptions).map((o) => o.value) })}
              className="mt-2 w-full rounded-xl border border-line bg-[#0d1018] px-2 py-2 text-sm text-ink2 shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
            >
              {extras.draft_rights.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <fieldset className="mt-5 text-sm text-ink2">
          <legend className="font-medium">Cash sent ($M)</legend>
          {others.map((code) => (
            <label key={code} className="mt-2 flex items-center justify-between gap-3">
              to {code}
              <input
                aria-label={`Cash from ${value.label} to ${code} ($M)`}
                inputMode="decimal"
                value={value.cash[code] ?? ""}
                onChange={(e) => onChange({ cash: { ...value.cash, [code]: e.target.value } })}
                placeholder="none"
                className="w-24 rounded-xl border border-line bg-elevated px-3 py-2 font-mono text-sm text-ink shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
              />
            </label>
          ))}
          {extras.cash && (
            <p className="mt-1.5 text-xs text-muted">
              {value.label} can still send ${extras.cash.can_send_mm}M and receive ${extras.cash.can_receive_mm}M this
              season, as of {extras.cash.as_of}.
            </p>
          )}
        </fieldset>

        {others.length > 1 && assets.length > 0 && (
          <fieldset className="mt-5 text-sm text-ink2">
            <legend className="font-medium">Where each one goes</legend>
            {assets.map(({ key, name }) => (
              <label key={key} className="mt-2 flex items-center justify-between gap-3">
                <span className="min-w-0 truncate">{name}</span>
                <select
                  aria-label={`Team that gets ${name}`}
                  value={destination(value, key, others)}
                  onChange={(e) => onChange({ to: { ...value.to, [key]: e.target.value } })}
                  className="shrink-0 rounded-xl border border-line bg-elevated px-3 py-2 text-sm text-ink shadow-inset outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
                >
                  {others.map((code) => (
                    <option key={code} value={code}>
                      to {code}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </fieldset>
        )}
      </div>
    </div>
  );
}

function toggled(ids: number[], id: number, on: boolean): number[] {
  return on ? [...ids, id] : ids.filter((x) => x !== id);
}
