const json = <T>(r: Response): Promise<T> => {
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json() as Promise<T>;
};

export async function getSeasonConfig() {
  return json<{
    nba_season_id: string;
    league_year_end: number;
    /** Season salaries should be from; ahead of nba_season_id from July to September */
    league_year_id: string;
    /** Season the bundled CSV covers; null when not recorded */
    stats_season: string | null;
    salary_season: string | null;
  }>(await fetch("/api/season-config"));
}

export async function getMlMetrics() {
  return json<{
    available: boolean;
    metrics?: Record<string, unknown>;
    detail?: string;
  }>(await fetch("/api/ml-metrics"));
}

export async function getBrackets() {
  return json<{
    brackets: Array<{
      id: string;
      short_label: string;
      rule: string;
      explanation: string;
    }>;
    exceptions: ExceptionType[];
  }>(await fetch("/api/cba-brackets"));
}

export type ExceptionType = {
  id: string;
  label: string;
  rule: string;
  /** Full-season amount by season end year; empty when each one has its own amount. */
  season_amounts_mm: Record<string, number>;
};

export type TeamCap = {
  available: boolean;
  first_apron_room_mm?: number;
  hard_cap?: "first" | "second" | null;
  cap_room_mm?: number | null;
  exceptions?: Array<{ kind: string; amount_mm: number; prior_season: boolean; note: string }>;
  standard_players?: number;
  as_of?: string;
  doubts?: string[];
  credit?: { name: string; url: string; license: string };
};

export async function getTeamCap(team: string, leagueYear: number) {
  const qs = new URLSearchParams({ team, league_year: String(leagueYear) });
  return json<TeamCap>(await fetch(`/api/team-cap?${qs}`));
}

/** A rule one team's salary verdict rests on. */
export type SalaryRule = {
  id: string;
  name: string;
  text: string;
  source: string;
  hard_cap: string | null;
  players: string[];
  salary_mm: number;
  limit_mm: number | null;
};

export async function getPicks(leagueYear: number, team: string) {
  return json<{ picks: Array<{ id: string; label: string; trade_value: number }> }>(
    await fetch(`/api/picks?${new URLSearchParams({ league_year: String(leagueYear), team })}`)
  );
}

export type CashAndRights = {
  draft_rights: Array<{ id: string; label: string }>;
  /** null when the cash sheet does not cover this team and season */
  cash: { can_send_mm: number; can_receive_mm: number; as_of: string } | null;
};

export async function getCashAndRights(leagueYear: number, team: string) {
  return json<CashAndRights>(
    await fetch(`/api/cash-and-rights?${new URLSearchParams({ league_year: String(leagueYear), team })}`),
  );
}

export async function analyzeTrade(body: object) {
  const r = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : JSON.stringify(body?.detail) ?? r.statusText);
  }
  return r.json() as Promise<AnalysisResult>;
}

export async function reloadPool() {
  return json<{ ok: boolean }>(await fetch("/api/reload-pool", { method: "POST" }));
}

export async function getTeams() {
  return json<{ teams: string[] }>(await fetch("/api/teams"));
}

export type RosterPlayer = {
  player_name: string;
  team: string;
  trade_value_score: number;
  talent_score: number;
  contract_value_score: number;
  /** null when no contract was found; never treat as $0 */
  salary_mm: number | null;
  player_id?: number;
  /** On a two-way contract: no cap hit, so no salary to match */
  two_way?: boolean;
  /** On a one-year minimum contract, which any team can take on */
  one_year_minimum?: boolean;
  /** Signed too recently: the first day a trade is allowed (YYYY-MM-DD) */
  no_trade_before?: string;
  /** Has a no-trade clause or another right to refuse a trade */
  can_veto?: boolean;
  /** Set when the stats are from an earlier season because he has not played in this one */
  stats_season?: string;
  /** Offline ML 0–100 (PIE regression); optional */
  ml_value_score?: number;
  ml_pie_predicted?: number;
  trade_value_hybrid?: number;
};

/** Full roster for one franchise (sorted by name); pass CSV team code (e.g. PHO, BRK). */
export async function getTeamRoster(team: string) {
  const qs = new URLSearchParams({ team, roster: "true" });
  return json<{ players: RosterPlayer[] }>(await fetch(`/api/players?${qs}`));
}

export type RuleCheck = {
  rule: string;
  status: "fail" | "condition" | "undecided" | "unchecked" | "note";
  detail: string;
  source: string;
};

export type TradeRules = {
  /** Salary and every other rule together */
  status: "allowed" | "conditional" | "undecided" | "not_allowed";
  trade_date: string;
  general: RuleCheck[];
} & Record<TeamKey, RuleCheck[]>;

/** Prefix of one team's fields in the result: team_a, team_b, team_c and so on. */
export type TeamKey = `team_${string}`;

/** Loosely typed API response */
export type AnalysisResult = {
  teams: Array<{ key: TeamKey; label: string }>;
  profiles: Array<Record<string, unknown>>;
  salary: Record<string, unknown>;
  trade_rules: TradeRules;
  trade_value: Record<string, unknown>;
  charts: {
    bar: {
      labels: string[];
      colors: string[];
      metrics: Record<string, Array<number | null>>;
    };
    radar: { labels: string[]; series: RadarSeries[] };
  };
  verdict: Record<string, unknown>;
  verdict_ml?: Record<string, unknown> | null;
  balance_suggestions?: Array<{ category: string; title: string; detail: string }>;
  meta?: Record<string, unknown>;
};

export type PlayerForecast = {
  starts_from: string;
  seasons: Array<{ season: string; rating: number | null; chance_of_regular_role: number | null }>;
};

export type RadarSeries = {
  label: string;
  data: number[];
  color: string;
  side?: string;
  dashed?: boolean;
};
