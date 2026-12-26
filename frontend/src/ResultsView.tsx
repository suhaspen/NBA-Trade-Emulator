import type { ReactNode, Ref } from "react";
import type { AnalysisResult, RuleCheck } from "./api";
import { apronScale } from "./apron";
import { AssetTable } from "./AssetTable";
import { ComparisonChart } from "./ComparisonChart";
import type { FixAction } from "./fixes";
import { ForecastChart } from "./ForecastChart";
import { comparison, forecastRows, headline, mainObstacle, teamResults, valueLine } from "./results";
import { SalaryCheck } from "./SalaryCheck";
import { AppliedFixes, needsFixing, Suggestions, type UndoLine } from "./Suggestions";
import { teamColors } from "./teamColors";
import { TradeStage } from "./TradeStage";
import { STATUS_FILL } from "./VerdictLine";
import { CHECK_LABELS, netText, netValues, passes, ruleChecks, signed } from "./verdict";

/** The accent color does not show on the verdict band, so focus takes the text color. */
const BAND_LINK = "min-h-11 underline focus-visible:outline-current";

/** A team whose apron position the verdict had to assume, and what the reader can do about it. */
export type Assumed = { team: string; why: string; onReload?: () => void; onEnter?: () => void };

/** The answer to a trade: what each team gets, whether it is allowed, who it favors, then the detail. */
export function ResultsView({
  data,
  share,
  assumed = [],
  outdated,
  reasons,
  fixes,
}: {
  data: AnalysisResult;
  share: ReactNode;
  assumed?: Assumed[];
  /** Set while this is not the answer to the trade in the form, with the words to say so. */
  outdated?: { note: string } | null;
  /** The headline above the reasons, which the deal bar leads to. */
  reasons?: Ref<HTMLHeadingElement>;
  /** Adds what a suggestion names to the trade, and takes it out again. */
  fixes: { names: (action: FixAction) => string; onApply: (action: FixAction) => void; applied: UndoLine[] };
}) {
  const teams = teamResults(data);
  const colors = teamColors(teams.map((t) => t.label));
  const compared = comparison(data);
  const forecasts = forecastRows(data);
  const withoutForecast = data.profiles
    .filter((p) => p.asset_type === "player" && !p.forecast)
    .map((p) => String(p.player_name));
  const obstacle = mainObstacle(data, teams);
  const { trade_rules: rules, balance_suggestions: ideas = [] } = data;
  const urgent = needsFixing(rules.status, ideas);
  const suggestions = ideas.length > 0 && (
    <Suggestions
      ideas={ideas}
      failing={rules.status === "not_allowed"}
      names={fixes.names}
      onApply={fixes.onApply}
      paused={Boolean(outdated)}
    />
  );

  return (
    <div className="space-y-14">
      <div>
        <TradeStage teams={teams} colors={colors} />
        <div className={`mt-1 p-5 text-white sm:p-7 ${outdated ? "bg-idlefill" : STATUS_FILL[rules.status]}`}>
          {outdated?.note && <p className="mb-3 text-lg font-semibold">{outdated.note}</p>}
          <h2
            ref={reasons}
            tabIndex={-1}
            className="scroll-mt-5 font-display text-4xl font-extrabold leading-none focus-visible:outline-current sm:text-5xl"
          >
            {headline(data, teams)}
          </h2>
          {assumed.map((a) => (
            <div key={a.team} className="mt-3 text-lg font-semibold">
              <p className="max-w-prose">
                Assumes {a.team} stays below the first apron, because its cap figures {a.why}. The answer may change.
              </p>
              <div className="flex flex-wrap gap-x-6">
                {a.onReload && (
                  <button type="button" onClick={a.onReload} className={BAND_LINK}>
                    Load {a.team} figures
                  </button>
                )}
                {a.onEnter && (
                  <button type="button" onClick={a.onEnter} className={BAND_LINK}>
                    Enter {a.team} apron room
                  </button>
                )}
              </div>
            </div>
          ))}
          {obstacle && <p className="mt-3 max-w-prose text-lg">{obstacle}</p>}
          <p className="mt-3 text-lg">
            {valueLine(data)} ({netText(netValues(data))}). Salary {passes(data.salary.trade_legal)}, checked for a trade
            on {rules.trade_date}.
          </p>
        </div>
        {fixes.applied.length > 0 && (
          <div className="mt-3">
            <AppliedFixes lines={fixes.applied} />
          </div>
        )}
        {urgent && <div className="mt-8">{suggestions}</div>}
        <div className={urgent ? "mt-10" : "mt-5"}>{share}</div>
      </div>

      <RuleList data={data} />

      <SalaryCheck
        teams={teams}
        colors={colors}
        aprons={apronScale(data.salary, teams.map((t) => t.apron))}
        disclaimer={String(data.salary.disclaimer)}
      />

      {compared.series.length > 0 && (
        <div className={`grid gap-x-16 gap-y-12 bg-panel px-4 py-6 max-sm:-mx-4 sm:p-8 ${teams.length > 4 ? "" : "lg:grid-cols-2"}`}>
          <ComparisonChart data={compared} colors={colors} />
          {forecasts.length > 0 && (
            <ForecastChart
              rows={forecasts}
              note={String(data.meta?.forecast_note ?? "")}
              without={withoutForecast}
              colors={colors}
            />
          )}
        </div>
      )}

      <AssetTable assets={data.profiles} colors={colors} />

      {!urgent && suggestions}

      <ValueNotes data={data} />
    </div>
  );
}

const CHECK_COLORS: Record<RuleCheck["status"], string> = {
  fail: "text-bad",
  condition: "text-wait",
  undecided: "text-wait",
  unchecked: "text-muted",
  note: "text-muted",
};

function RuleList({ data }: { data: AnalysisResult }) {
  const checks = ruleChecks(data);
  return (
    <section>
      <h2 className="heading">Rules besides salary</h2>
      {checks.length === 0 && <p className="mt-3 text-ink2">Nothing stands in the way.</p>}
      <ul className="mt-4 grid gap-x-16 gap-y-5 lg:grid-cols-2">
        {checks.map(([team, c], i) => (
          <li key={i}>
            <p>
              <strong className={CHECK_COLORS[c.status]}>{CHECK_LABELS[c.status]}</strong> for {lowerFirst(team)}:{" "}
              <a href={c.source} target="_blank" rel="noreferrer" className="-my-2.5 inline-block py-2.5 font-semibold text-accent underline">
                {c.rule}
              </a>
            </p>
            <p className="mt-1 max-w-prose text-ink2">{c.detail}</p>
          </li>
        ))}
      </ul>
      <details className="mt-5 text-sm text-muted">
        <summary className="cursor-pointer py-3 font-semibold text-accent">What was checked</summary>
        <p className="mt-2 max-w-prose">
          That each player is on the team sending him, no-trade clauses and vetoes, recent signings, roster size,
          first-round picks in back-to-back drafts, limits on cash, the trade deadline, that each team sends something
          and, with three or more teams, that each deals with at least two others. Player restrictions are mostly from{" "}
          <a href="https://jjnba.com/" target="_blank" rel="noreferrer" className="text-accent underline">
            jjnba.com
          </a>{" "}
          (CC BY 4.0), collected on 26 December 2026. Later signings and trades are not included.
        </p>
      </details>
    </section>
  );
}

/** "Both teams" and "All teams" read as part of a sentence. Team codes keep their capitals. */
function lowerFirst(team: string): string {
  return team.includes(" ") ? team[0]!.toLowerCase() + team.slice(1) : team;
}

/** How the value was worked out, and the second model for comparison. */
function ValueNotes({ data }: { data: AnalysisResult }) {
  const { trade_value: tv, verdict, verdict_ml: second, meta } = data;
  const nets = data.teams.map(({ key, label }) => `${label} ${signed(tv[`${key}_net_ml`] as number | null)}`).join(" · ");
  return (
    <section>
      <h2 className="heading">About the value</h2>
      <p className="mt-3 max-w-prose text-ink2">{String(verdict.reason)}</p>
      {meta?.trade_value_blend ? (
        <p className="mt-2 max-w-prose text-ink2">Trade value is {String(meta.trade_value_blend)}. The best player scores 100.</p>
      ) : null}
      {second && (
        <details className="mt-4 text-sm text-muted">
          <summary className="cursor-pointer py-3 font-semibold text-accent">What a second model says</summary>
          <p className="mt-2 max-w-prose">
            Its value lean: {String(second.verdict_team)} ({nets}). {String(second.reason)}
          </p>
          <p className="mt-2 max-w-prose">{String(meta?.ml_model_note ?? "")}</p>
          <p className="mt-2 max-w-prose">It can disagree with the answer above, which doesn't use it.</p>
        </details>
      )}
    </section>
  );
}
