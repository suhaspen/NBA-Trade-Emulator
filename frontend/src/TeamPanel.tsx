import { useEffect } from "react";
import type { ExceptionType } from "./api";
import { sentAssets, type DealAsset } from "./dealAssets";
import { ExceptionWallet, useCapFigures, type WalletCheck } from "./ExceptionWallet";
import { TeamCash } from "./TeamCash";
import { TeamDestinations } from "./TeamDestinations";
import type { TeamPartProps } from "./teamDraft";
import { teamOptionLabel } from "./teamMeta";
import { TeamPicks, usePicks } from "./TeamPicks";
import { TeamRights, useCashAndRights } from "./TeamRights";
import { ManualPlayers, TeamRoster, useRoster } from "./TeamRoster";

export function TeamPanel({
  colors,
  value,
  onChange,
  onTeam,
  onRemove,
  onAssets,
  shown,
  teamOptions,
  teamsLoading,
  others,
  brackets,
  exceptionTypes,
  leagueYear,
  walletCheck,
}: TeamPartProps & {
  /** Each team's color in this trade. */
  colors: Record<string, string>;
  onTeam: (code: string) => void;
  /** Absent when only two teams are left. */
  onRemove?: () => void;
  /** Told what the team sends, by name, whenever that changes. */
  onAssets: (assets: DealAsset[]) => void;
  /** On a small screen only one team shows at a time. */
  shown: boolean;
  teamOptions: string[];
  teamsLoading: boolean;
  /** Labels of the other teams in the trade. */
  others: string[];
  brackets: Array<{ id: string; short_label: string; rule: string }>;
  exceptionTypes: ExceptionType[];
  leagueYear: number;
  /** What the last check says about the team's exceptions; absent when it says nothing about this trade. */
  walletCheck?: WalletCheck;
}) {
  const roster = useRoster(value.label, onChange);
  const picks = usePicks(leagueYear, value.label, onChange);
  const { draft_rights: rights, cash: cashLimits } = useCashAndRights(leagueYear, value.label, onChange);
  useCapFigures(value, leagueYear, onChange);

  const assets = sentAssets(value, others, roster.players, picks, rights);
  /** The roster board says where its own players go. */
  const onBoard = new Set(roster.players.map((p) => `id:${p.player_id}`));
  useEffect(() => onAssets(assets), [JSON.stringify(assets)]);

  return (
    <div className={`min-w-0 overflow-hidden rounded-md border border-line ${shown ? "" : "max-lg:hidden"}`}>
      <div className="h-2 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: colors[value.label] }} aria-hidden />
      <div className="p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="font-display text-3xl font-extrabold leading-none">{value.label} sends</h3>
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="ml-auto min-h-11 rounded-md border border-line px-3 text-sm font-medium text-ink2 transition hover:border-muted hover:text-ink"
            >
              Remove {value.label}
            </button>
          )}
          <select
            aria-label="Franchise"
            className="team-select min-h-11 min-w-48 flex-1 appearance-none text-ellipsis rounded-md border border-line bg-field px-3 text-base text-ink outline-none ring-accent/20 focus:border-accent/40 focus:ring-2 disabled:opacity-50"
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
          {teamsLoading && <span className="text-sm text-muted">Loading teams…</span>}
        </div>

        <TeamRoster value={value} onChange={onChange} roster={roster} others={others} colors={colors} />
        <ManualPlayers value={value} onChange={onChange} />

        <label className="mt-5 block text-sm font-medium text-ink2">
          Apron tier after the trade
          <select
            value={value.bracket}
            onChange={(e) => onChange({ bracket: e.target.value })}
            className="team-select mt-2 w-full appearance-none rounded-md border border-line bg-field px-3 py-3 text-sm text-ink2 outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
          >
            <option value="auto">Work it out from the first apron figure below</option>
            {brackets.map((b) => (
              <option key={b.id} value={b.id}>
                {b.short_label} ({b.rule})
              </option>
            ))}
          </select>
        </label>

        <ExceptionWallet
          value={value}
          onChange={onChange}
          types={exceptionTypes}
          leagueYear={leagueYear}
          color={colors[value.label]!}
          check={walletCheck}
        />

        <TeamPicks value={value} onChange={onChange} picks={picks} />
        <TeamRights value={value} onChange={onChange} rights={rights} />
        <TeamCash value={value} onChange={onChange} others={others} limits={cashLimits} />
        <TeamDestinations value={value} onChange={onChange} others={others} assets={assets.filter((a) => !onBoard.has(a.key))} />
      </div>
    </div>
  );
}
