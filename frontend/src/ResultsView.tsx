import type { AnalysisResult, PlayerForecast, RuleCheck, SalaryRule } from "./api";
import { ChartsBlock } from "./ChartsBlock";

export function ResultsView({
  data,
  onDownloadJson,
}: {
  data: AnalysisResult;
  onDownloadJson: () => void;
}) {
  const sal = data.salary as Record<string, string | number | boolean | string[] | null>;
  const tv = data.trade_value as Record<string, number | undefined>;
  const v = data.verdict as Record<string, string>;
  const vm = data.verdict_ml as Record<string, string> | null | undefined;
  const meta = data.meta as Record<string, string | boolean> | undefined;

  const legal = sal.trade_legal === true;
  const unknownA = (sal.team_a_unknown_salaries ?? []) as string[];
  const unknownB = (sal.team_b_unknown_salaries ?? []) as string[];
  const unknown = [...unknownA, ...unknownB];
  const mlLoaded = meta?.ml_scores_loaded === true;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onDownloadJson}
          className="rounded-xl border border-white/10 bg-elevated px-4 py-2.5 text-sm font-medium text-ink2 shadow-inset transition hover:border-white/18 hover:bg-surface2"
        >
          Download JSON
        </button>
      </div>

      <TradeVerdict data={data} />

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-2xl border border-white/[0.06] bg-surface/80 p-5 shadow-card backdrop-blur-sm">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">Salary matching</h3>
          <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
            <Stat k="Side A rule" v={`${String(sal.team_a_band)} (${sal.team_a_rule})`} />
            <Stat k="Side B rule" v={`${String(sal.team_b_band)} (${sal.team_b_rule})`} />
            <Stat k={`${data.team_a_label} outgoing`} v={outgoing(sal.team_a_outgoing_mm, unknownA)} />
            <Stat k={`${data.team_b_label} outgoing`} v={outgoing(sal.team_b_outgoing_mm, unknownB)} />
            <Stat k={`${data.team_a_label} max by matching`} v={maxTakeBack(sal.team_a_max_incoming_mm)} />
            <Stat k={`${data.team_b_label} max by matching`} v={maxTakeBack(sal.team_b_max_incoming_mm)} />
          </dl>
          <p
            className={`mt-4 rounded-xl border px-3 py-3 text-sm leading-snug ${
              unknown.length > 0
                ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                : legal
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100"
                : "border-red-500/35 bg-red-500/10 text-red-200"
            }`}
          >
            {unknown.length > 0
              ? `Salary check not possible. Salary unknown for ${unknown.join(", ")}.`
              : legal
                ? "Passes the salary rules."
                : "Fails the salary rules."}
          </p>
          <TeamRules team={data.team_a_label} ok={sal.team_a_ok as boolean | null} rules={data.salary.team_a_rules} notes={data.salary.team_a_notes} />
          <TeamRules team={data.team_b_label} ok={sal.team_b_ok as boolean | null} rules={data.salary.team_b_rules} notes={data.salary.team_b_notes} />
          <p className="mt-4 text-xs leading-relaxed text-muted">{String(sal.disclaimer)}</p>
        </section>

        <section className="rounded-2xl border border-white/[0.06] bg-surface/80 p-5 shadow-card backdrop-blur-sm">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">Trade value</h3>
          <dl className="mt-4 grid gap-2 text-sm">
            <Stat
              k={`${data.team_a_label} total`}
              v={`${tv.team_a_total} (pl ${tv.team_a_from_players} + pk ${tv.team_a_from_picks})`}
            />
            <Stat
              k={`${data.team_b_label} total`}
              v={`${tv.team_b_total} (pl ${tv.team_b_from_players} + pk ${tv.team_b_from_picks})`}
            />
            <Stat k="Surplus (A − B)" v={String(tv.surplus_for_team_a)} />
            {meta?.trade_value_blend && <Stat k="Blend" v={String(meta.trade_value_blend)} />}
            {mlLoaded && tv.team_a_total_ml != null && (
              <>
                <Stat
                  k={`${data.team_a_label} total (ML 0–100)`}
                  v={`${tv.team_a_total_ml} (pl ${tv.team_a_from_players_ml} + pk ${tv.team_a_from_picks})`}
                />
                <Stat
                  k={`${data.team_b_label} total (ML 0–100)`}
                  v={`${tv.team_b_total_ml} (pl ${tv.team_b_from_players_ml} + pk ${tv.team_b_from_picks})`}
                />
                <Stat k="Surplus ML (A − B)" v={String(tv.surplus_for_team_a_ml)} />
              </>
            )}
          </dl>
          {meta?.ml_model_note && (
            <p className="mt-3 rounded-xl border border-sky-500/20 bg-sky-500/5 px-3 py-2.5 text-xs leading-relaxed text-muted">
              {String(meta.ml_model_note)}
            </p>
          )}
        </section>
      </div>

      <section className="rounded-2xl border border-white/[0.06] bg-surface/80 p-5 shadow-card backdrop-blur-sm">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">Balancing ideas</h3>
        <ul className="mt-4 divide-y divide-white/[0.06]">
          {(data.balance_suggestions ?? []).map((s, i) => (
            <li key={i} className="py-4 first:pt-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-accent">{s.category}</p>
              <p className="mt-1 font-semibold text-ink">{s.title}</p>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">{s.detail}</p>
            </li>
          ))}
          {(!data.balance_suggestions || data.balance_suggestions.length === 0) && (
            <li className="py-3 text-sm text-muted">No extra notes.</li>
          )}
        </ul>
      </section>

      <section className="rounded-2xl border border-white/[0.06] bg-surface/80 p-5 shadow-card backdrop-blur-sm">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">Roster &amp; assets</h3>
        <div className="mt-4 overflow-x-auto rounded-xl border border-white/[0.05]">
          <table className="w-full min-w-[900px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-line bg-elevated text-[10px] font-semibold uppercase tracking-wider text-muted">
                <th className="px-3 py-2.5">Side</th>
                <th className="px-3 py-2.5">Asset</th>
                <th className="px-3 py-2.5">Team</th>
                <th className="px-3 py-2.5">Age</th>
                <th className="px-3 py-2.5">$M</th>
                <th className="px-3 py-2.5">Yrs</th>
                <th className="px-3 py-2.5">TV (H)</th>
                <th className="px-3 py-2.5">ML</th>
                <th className="px-3 py-2.5">Hyb</th>
                <th className="px-3 py-2.5" title="What his production would cost at this season's going rate">
                  Worth $M
                </th>
                <th className="px-3 py-2.5">Talent</th>
                <th className="px-3 py-2.5">C.</th>
                <th className="px-3 py-2.5">Match</th>
                <th className="px-3 py-2.5">PTS</th>
                <th className="px-3 py-2.5">AST</th>
                <th className="px-3 py-2.5">REB</th>
              </tr>
            </thead>
            <tbody className="text-ink2">
              {data.profiles.map((p, i) => {
                const pick = p.asset_type === "pick";
                return (
                  <tr
                    key={i}
                    className={`border-b border-white/[0.04] transition hover:bg-white/[0.02] ${pick ? "text-accent" : ""}`}
                  >
                    <td className="px-3 py-2">{String(p.side)}</td>
                    <td className="px-3 py-2">
                      {String(p.player_name)}
                      {p.stats_season ? (
                        <span className="block text-xs text-amber-300">
                          Not played this season, uses {String(p.stats_season)} stats
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">{p.team != null ? String(p.team) : ""}</td>
                    <td className="px-3 py-2">{fmt(p.age, 1)}</td>
                    <td className="px-3 py-2">
                      {p.two_way ? (
                        "Two-way"
                      ) : p.salary_known === false ? (
                        <span className="text-amber-300">Unknown</span>
                      ) : (
                        fmt(p.salary_mm, 2)
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {p.contract_years_remaining != null ? String(p.contract_years_remaining) : "—"}
                    </td>
                    <td className="px-3 py-2">{fmt(p.trade_value_score, 1)}</td>
                    <td className="px-3 py-2">{fmt(p.ml_value_score, 1)}</td>
                    <td className="px-3 py-2">{fmt(p.trade_value_hybrid, 1)}</td>
                    <td className="px-3 py-2">{fmt(p.worth_mm, 1)}</td>
                    <td className="px-3 py-2">{fmt(p.talent_score, 1)}</td>
                    <td className="px-3 py-2">{fmt(p.contract_value_score, 1)}</td>
                    <td className="px-3 py-2">
                      {p.aggregation_salary_mm != null && typeof p.aggregation_salary_mm === "number"
                        ? p.aggregation_salary_mm.toFixed(2)
                        : "—"}
                    </td>
                    <td className="px-3 py-2">{fmt(p.pts, 1)}</td>
                    <td className="px-3 py-2">{fmt(p.ast, 1)}</td>
                    <td className="px-3 py-2">{fmt(p.reb, 1)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <Forecasts data={data} note={meta?.forecast_note} />

      <ChartsBlock data={data} />

      <section className="rounded-2xl border border-white/[0.06] bg-surface/80 p-5 shadow-card backdrop-blur-sm">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">Verdict (heuristic TV)</h3>
        <p className="mt-3 font-medium leading-relaxed text-ink">
          Value lean: {String(v.verdict_team)}. {String(v.salary_cap_note)}
        </p>
        <p className="mt-2 text-sm leading-relaxed text-muted">{String(v.reason)}</p>
        {vm && (
          <>
            <h4 className="mt-6 text-xs font-semibold uppercase tracking-wide text-accent">Verdict (offline ML TV)</h4>
            <p className="mt-2 font-medium leading-relaxed text-ink">
              Value lean: {String(vm.verdict_team)}. {String(vm.salary_cap_note)}
            </p>
            <p className="mt-2 text-sm leading-relaxed text-muted">{String(vm.reason)}</p>
          </>
        )}
      </section>
    </div>
  );
}

const VERDICTS = {
  allowed: ["Allowed under the rules checked", "text-emerald-300"],
  conditional: ["Allowed only if the steps below happen", "text-amber-300"],
  undecided: ["Not decided", "text-amber-300"],
  not_allowed: ["Not allowed", "text-red-300"],
} as const;

const CHECK_LABELS: Record<RuleCheck["status"], [string, string]> = {
  fail: ["Breaks a rule", "text-red-300"],
  condition: ["Needed", "text-amber-300"],
  undecided: ["Can't tell", "text-amber-300"],
  unchecked: ["Not checked", "text-muted"],
  note: ["Note", "text-muted"],
};

/** The answer for salary and every other rule together, with what stands in the way. */
function TradeVerdict({ data }: { data: AnalysisResult }) {
  const r = data.trade_rules;
  const [title, color] = VERDICTS[r.status];
  const salary = data.salary.trade_legal;
  const checks = [
    ...r.general.map((c) => ["Both teams", c] as const),
    ...r.team_a.map((c) => [data.team_a_label, c] as const),
    ...r.team_b.map((c) => [data.team_b_label, c] as const),
  ];
  return (
    <section className="rounded-2xl border border-white/[0.06] bg-surface/80 p-5 shadow-card backdrop-blur-sm">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">Can this trade happen?</h3>
      <p className={`mt-3 text-lg font-semibold ${color}`}>{title}</p>
      <p className="mt-1 text-sm text-ink2">
        On {r.trade_date}. Salary:{" "}
        {salary === null ? "not decided" : salary ? "passes" : "fails"} (details below).
      </p>
      <ul className="mt-3 space-y-2 text-sm">
        {checks.map(([team, c], i) => (
          <li key={i} className="leading-snug text-ink2">
            <span className={`font-medium ${CHECK_LABELS[c.status][1]}`}>{CHECK_LABELS[c.status][0]}</span> · {team} ·{" "}
            <a href={c.source} target="_blank" rel="noreferrer" className="font-medium text-accent hover:underline">
              {c.rule}
            </a>
            <span className="mt-0.5 block text-muted">{c.detail}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs leading-relaxed text-muted">
        Checked besides salary: no-trade clauses and vetoes, recent signings, roster size, first-round picks in back-to-back
        drafts and the trade deadline. Player restrictions are mostly from{" "}
        <a href="https://jjnba.com/" target="_blank" rel="noreferrer" className="text-accent hover:underline">
          jjnba.com
        </a>{" "}
        (CC BY 4.0), collected on 26 December 2026. Later signings and trades are not included.
      </p>
    </section>
  );
}

function Forecasts({ data, note }: { data: AnalysisResult; note: unknown }) {
  const players = data.profiles.filter((p) => p.asset_type !== "pick");
  const seasons = players
    .map((p) => p.forecast as PlayerForecast | null)
    .find((f) => f != null)
    ?.seasons.map((s) => s.season);
  if (!seasons) return null;
  return (
    <section className="rounded-2xl border border-white/[0.06] bg-surface/80 p-5 shadow-card backdrop-blur-sm">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">Experimental forecast</h3>
      <p className="mt-2 text-xs leading-relaxed text-muted">{String(note ?? "")}</p>
      <div className="mt-4 overflow-x-auto rounded-xl border border-white/[0.05]">
        <table className="w-full min-w-[640px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-line bg-elevated text-xs font-semibold text-muted">
              <th className="px-3 py-2.5">Side</th>
              <th className="px-3 py-2.5">Player</th>
              {seasons.map((s) => (
                <th key={s} className="px-3 py-2.5">{s} impact</th>
              ))}
              {seasons.map((s) => (
                <th key={s} className="px-3 py-2.5">Plays 500+ min in {s}</th>
              ))}
              <th className="px-3 py-2.5">Based on play through</th>
            </tr>
          </thead>
          <tbody className="text-ink2">
            {players.map((p, i) => {
              const f = p.forecast as PlayerForecast | null;
              return (
                <tr key={i} className="border-b border-white/[0.04]">
                  <td className="px-3 py-2">{String(p.side)}</td>
                  <td className="px-3 py-2">{String(p.player_name)}</td>
                  {f ? (
                    <>
                      {f.seasons.map((s) => (
                        <td key={s.season} className="px-3 py-2">{signed(s.rating)}</td>
                      ))}
                      {f.seasons.map((s) => (
                        <td key={s.season} className="px-3 py-2">{chance(s.chance_of_regular_role)}</td>
                      ))}
                      <td className="px-3 py-2">{f.starts_from}</td>
                    </>
                  ) : (
                    <td className="px-3 py-2 text-muted" colSpan={seasons.length * 2 + 1}>
                      No forecast: too few minutes this season and last
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function signed(v: number | null): string {
  return v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}

/** Tested chances above 95% came true less often than claimed, so stop there. */
function chance(v: number | null): string {
  if (v == null) return "—";
  return v > 0.95 ? "Over 95%" : `${Math.round(v * 100)}%`;
}

function TeamRules({ team, ok, rules, notes }: { team: string; ok: boolean | null; rules: unknown; notes: unknown }) {
  return (
    <div className="mt-4 text-sm">
      <p className="font-semibold text-ink">
        {team}: {ok === null ? (
          <span className="text-amber-300">not decided</span>
        ) : (
          <span className={ok ? "text-emerald-300" : "text-red-300"}>{ok ? "passes" : "fails"}</span>
        )}
      </p>
      <ul className="mt-1.5 space-y-2">
        {((rules as SalaryRule[] | undefined) ?? []).map((r, i) => (
          <li key={i} className="leading-snug text-ink2">
            <a href={r.source} target="_blank" rel="noreferrer" className="font-medium text-accent hover:underline">
              {r.name}
            </a>
            {r.players.length > 0 && (
              <>
                {" "}
                for {r.players.join(", ")} (${r.salary_mm.toFixed(1)}M
                {r.limit_mm != null ? ` of $${r.limit_mm.toFixed(1)}M allowed` : ""})
              </>
            )}
            <span className="mt-0.5 block text-xs text-muted">
              {r.text}
              {r.hard_cap ? ` Hard-caps the team at the ${r.hard_cap}.` : ""}
            </span>
          </li>
        ))}
        {((notes as string[] | undefined) ?? []).map((n) => (
          <li key={n} className="text-xs text-amber-300">
            {n}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-elevated/80 px-3 py-2.5 shadow-inset">
      <dt className="text-[10px] font-bold uppercase tracking-wide text-muted">{k}</dt>
      <dd className="mt-1 font-medium text-ink">{v}</dd>
    </div>
  );
}

function outgoing(total: unknown, unknown: string[]): string {
  if (unknown.length === 0) return `$${total}M`;
  return total === 0 ? "Unknown" : `$${total}M + ${unknown.length} unknown`;
}

function maxTakeBack(v: unknown): string {
  return v == null ? "Unknown" : `$${v}M`;
}

function fmt(v: unknown, d: number): string {
  if (v == null || typeof v !== "number") return "—";
  return v.toFixed(d);
}
