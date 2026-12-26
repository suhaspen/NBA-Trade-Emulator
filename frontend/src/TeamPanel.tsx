import { useEffect } from "react";
import type { ExceptionType } from "./api";
import { CapToolsInput, useCapFigures } from "./CapToolsInput";
import { sentAssets, type DealAsset } from "./dealAssets";
import { TeamCash } from "./TeamCash";
import { TeamDestinations } from "./TeamDestinations";
import { reloadCap, type TeamPartProps } from "./teamDraft";
import { teamOptionLabel } from "./teamMeta";
import { TeamPicks, usePicks } from "./TeamPicks";
import { TeamRights, useCashAndRights } from "./TeamRights";
import { ManualPlayers, TeamRoster, useRoster } from "./TeamRoster";
import { capState } from "./tradeState";

export function TeamPanel({
  color,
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
}: TeamPartProps & {
  /** The team's color in this trade. */
  color: string;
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
}) {
  const { roster, rosterLoading } = useRoster(value.label, onChange);
  const picks = usePicks(leagueYear, value.label, onChange);
  const { draft_rights: rights, cash: cashLimits } = useCashAndRights(leagueYear, value.label, onChange);
  useCapFigures(value, leagueYear, onChange);

  const assets = sentAssets(value, others, roster, picks, rights);
  useEffect(() => onAssets(assets), [JSON.stringify(assets)]);

  return (
    <div className={`min-w-0 overflow-hidden rounded-md border border-line ${shown ? "" : "max-lg:hidden"}`}>
      <div className="h-2 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: color }} aria-hidden />
      <div className="p-5 sm:p-6">
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <h3 className="font-display text-3xl font-extrabold leading-none">{value.label} sends</h3>
          {teamsLoading && <span className="text-xs text-muted">Loading teams…</span>}
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="ml-auto min-h-11 rounded-md border border-line px-3 text-sm font-medium text-ink2 transition hover:border-muted hover:text-ink"
            >
              Remove {value.label}
            </button>
          )}
        </div>

        <label className="block text-sm font-medium text-ink2">
          Franchise
          <select
            className="team-select mt-2 w-full appearance-none rounded-md border border-line bg-field px-3 py-3 text-sm font-semibold text-ink outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2 disabled:opacity-50"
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
            className="team-select mt-2 w-full appearance-none rounded-md border border-line bg-field px-3 py-3 text-sm text-ink2 outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
          >
            <option value="auto">Work it out from the apron room below</option>
            {brackets.map((b) => (
              <option key={b.id} value={b.id}>
                {b.short_label} ({b.rule})
              </option>
            ))}
          </select>
        </label>

        <TeamRoster value={value} onChange={onChange} roster={roster} rosterLoading={rosterLoading} />

        <CapToolsInput
          team={value.label}
          state={capState(value, leagueYear)}
          onReload={() => onChange(reloadCap)}
          value={value.capTools}
          onChange={(capTools) => onChange({ capTools })}
          types={exceptionTypes}
          leagueYear={leagueYear}
        />

        <ManualPlayers value={value} onChange={onChange} />
        <TeamPicks value={value} onChange={onChange} picks={picks} />
        <TeamRights value={value} onChange={onChange} rights={rights} />
        <TeamCash value={value} onChange={onChange} others={others} limits={cashLimits} />
        <TeamDestinations value={value} onChange={onChange} others={others} assets={assets} />
      </div>
    </div>
  );
}
