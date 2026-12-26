import type { AnalysisResult, PlayerForecast, SalaryRule, TeamKey } from "./api";
import type { Apron, Bracket } from "./apron";
import { netValues, ruleChecks, VERDICTS } from "./verdict";

export type Asset = AnalysisResult["profiles"][number];

/** One team's part of the result, in plain types. */
export type TeamResult = {
  key: TeamKey;
  label: string;
  gets: Asset[];
  /** Known salaries only, in $M. */
  getsMm: number;
  sendsMm: number;
  getsValue: number;
  net: number;
  /** null when a missing salary leaves it undecided. */
  salaryOk: boolean | null;
  unknown: string[];
  /** Names of players without a salary on file, among those the team gets and sends. */
  getsUnknown: string[];
  sendsUnknown: string[];
  rules: SalaryRule[];
  notes: string[];
  apron: Apron;
};

export function teamResults(data: AnalysisResult): TeamResult[] {
  const { salary } = data;
  const nets = netValues(data);
  const unknown = (end: "side" | "to", label: string) =>
    data.profiles
      .filter((p) => p[end] === label && p.asset_type === "player" && !p.two_way && p.salary_known === false)
      .map((p) => String(p.player_name));
  return data.teams.map(({ key, label }) => ({
    key,
    label,
    gets: data.profiles.filter((p) => p.to === label),
    getsMm: Number(salary[`${key}_incoming_mm`]),
    sendsMm: Number(salary[`${key}_outgoing_mm`]),
    getsValue: nets[label]! + Number(data.trade_value[`${key}_total`]),
    net: nets[label]!,
    salaryOk: salary[`${key}_ok`] as boolean | null,
    unknown: (salary[`${key}_unknown_salaries`] ?? []) as string[],
    getsUnknown: unknown("to", label),
    sendsUnknown: unknown("side", label),
    rules: (salary[`${key}_rules`] ?? []) as SalaryRule[],
    notes: (salary[`${key}_notes`] ?? []) as string[],
    apron: apronOf(salary, key),
  }));
}

function apronOf(salary: AnalysisResult["salary"], key: TeamKey): Apron {
  const hardCap = salary[`${key}_hard_cap_after`] ?? null;
  return {
    before: salary[`${key}_apron_before_mm`] ?? null,
    after: salary[`${key}_apron_after_mm`] ?? null,
    bracket: (salary[`${key}_bracket`] ?? "below_first_apron") as Bracket,
    assumed: salary[`${key}_tier_assumed`] === true,
    chosen: salary[`${key}_tier_chosen`] === true,
    hardCap,
    newHardCap: hardCap !== null && hardCap !== (salary[`${key}_hard_cap_before`] ?? null),
  };
}

/** The answer in one line, with the size of the gap when a single salary limit is all that fails. */
export function headline(data: AnalysisResult, teams: TeamResult[]): string {
  const failing = teams.filter((t) => t.salaryOk === false);
  const over = failing.length === 1 ? failing[0]!.rules.filter((r) => r.limit_mm != null && r.salary_mm > r.limit_mm) : [];
  const otherFailure = [...data.trade_rules.general, ...teams.flatMap((t) => data.trade_rules[t.key] ?? [])].some(
    (c) => c.status === "fail",
  );
  if (over.length !== 1 || otherFailure) return VERDICTS[data.trade_rules.status];
  return `Not allowed: ${failing[0]!.label} takes back ${gapText(over[0]!.salary_mm - over[0]!.limit_mm!)} too much`;
}

/** What stops or could stop the trade besides a salary limit: the first reason, and how many more there are. */
export function mainObstacle(data: AnalysisResult, teams: TeamResult[]): string {
  const checks = ruleChecks(data).map(([, c]) => c);
  const blocking = ["fail", "undecided", "condition"].map((s) => checks.filter((c) => c.status === s)).find((g) => g.length > 0);
  if (!blocking) {
    const unknown = teams.flatMap((t) => (t.salaryOk === null ? t.unknown : []));
    return unknown.length > 0 ? `No salary on file for ${[...new Set(unknown)].join(", ")}.` : "";
  }
  const more = blocking.length - 1;
  return `${blocking[0]!.detail}${more > 0 ? ` ${more} more below.` : ""}`;
}

export function valueLine(data: AnalysisResult): string {
  const team = String(data.verdict.verdict_team);
  return data.teams.some((t) => t.label === team) ? `Trade value favors ${team}` : "Trade value is roughly even";
}

export type Comparison = {
  /** Metric names, in the order the values follow. */
  metrics: string[];
  series: Array<{ team: string; label: string; values: number[] }>;
};

/**
 * What to compare, each entry colored by `team`. Between two teams that is what each one gets.
 * With more, one team's assets can go to several others, so it is what each one sends.
 */
export function comparison(data: AnalysisResult): Comparison {
  const { labels, series } = data.charts.radar;
  const sent = data.teams.flatMap(({ label }) => {
    const own = series.filter((s) => s.side === label);
    const all = own.find((s) => s.dashed);
    if (!all) return [];
    const players = own.filter((s) => !s.dashed);
    return [{ from: label, values: all.data, name: players.length === 1 ? players[0]!.label : `${players.length} players, averaged` }];
  });
  const order = data.teams.map((t) => t.label);
  const pair = order.length === 2 ? order : null;
  return {
    metrics: labels,
    series: sent
      .map(({ from, values, name }) => {
        const team = pair ? pair.find((l) => l !== from)! : from;
        return { team, label: `${team} ${pair ? "gets" : "sends"} ${name}`, values };
      })
      .sort((a, b) => order.indexOf(a.team) - order.indexOf(b.team)),
  };
}

/** How far forecasts missed by on past seasons, in points per 100 possessions. The API's forecast_note says the same. */
export const TYPICAL_MISS = 1.8;

export type ForecastRow = { name: string; to: string; season: string; rating: number | null; chance: number | null };

export function forecastRows(data: AnalysisResult): ForecastRow[] {
  return data.profiles.flatMap((p) =>
    ((p.forecast as PlayerForecast | null | undefined)?.seasons ?? []).map((s) => ({
      name: String(p.player_name),
      to: String(p.to),
      season: s.season,
      rating: s.rating,
      chance: s.chance_of_regular_role,
    })),
  );
}

/** The axis for a set of ratings: whole numbers that fit every band, with 0 always on it. */
export function forecastAxis(rows: ForecastRow[]): { min: number; max: number } {
  const ratings = rows.flatMap((r) => (r.rating == null ? [] : [r.rating]));
  return {
    min: Math.min(0, Math.floor(Math.min(...ratings) - TYPICAL_MISS)),
    max: Math.max(0, Math.ceil(Math.max(...ratings) + TYPICAL_MISS)),
  };
}

export function millions(v: number): string {
  return `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(1)}M`;
}

/** How far over a limit, without rounding a real gap to $0.0M. */
export function gapText(v: number): string {
  return v < 0.05 ? "less than $0.1M" : millions(v);
}

/** A salary total that never passes a missing salary off as $0. */
export function salaryTotal(known: number, unknown: string[]): string {
  if (unknown.length === 0) return millions(known);
  return known > 0 ? `${millions(known)} plus unknown salary` : "unknown salary";
}

export function decimal(v: unknown, digits = 1): string {
  return typeof v === "number" ? v.toFixed(digits) : "—";
}

export function salaryText(p: Asset): string {
  if (p.asset_type !== "player") return "—";
  if (p.two_way) return "Two-way";
  return typeof p.salary_mm === "number" ? millions(p.salary_mm) : "Unknown";
}

/** Tested chances above 95% came true less often than claimed, so stop there. */
export function chance(v: number | null): string {
  if (v == null) return "—";
  return v > 0.95 ? "Over 95%" : `${Math.round(v * 100)}%`;
}
