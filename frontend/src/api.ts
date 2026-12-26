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
  /** null for a season whose aprons are not published */
  first_apron_mm?: number | null;
  second_apron_mm?: number | null;
  first_apron_room_mm?: number;
  hard_cap?: "first" | "second" | null;
  cap_room_mm?: number | null;
  exceptions?: Array<{
    kind: string;
    amount_mm: number;
    prior_season: boolean;
    note: string;
    /** The player whose trade made it; trade exceptions only */
    player?: string;
    /** Stays the same as the amount changes. Send it to /api/analyze to see which exception a rule used. */
    id?: string;
    /** Last day to use it (YYYY-MM-DD); null when not known */
    expires?: string | null;
  }>;
  standard_players?: number;
  as_of?: string;
  doubts?: string[];
  credit?: { name: string; url: string; license: string };
};

export async function getTeamCap(team: string, leagueYear: number) {
  const qs = new URLSearchParams({ team, league_year: String(leagueYear) });
  // Nothing can be checked while this is on its way, so do not wait for ever.
  return json<TeamCap>(await fetch(`/api/team-cap?${qs}`, { signal: AbortSignal.timeout(15_000) }));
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
  /** The exception this rests on; null when it used none, or one sent without an id */
  exception_id?: string | null;
};

/** Where one exception stands in a trade, in the order they were sent. */
export type ExceptionState = {
  id: string | null;
  kind: string;
  /** null when a missing salary leaves it undecided */
  state: "used" | "available" | "blocked" | null;
  /** Why it is blocked or undecided; null otherwise */
  reason: string | null;
};

type PickFacts = {
  id: string;
  label: string;
  year?: number;
  /** null for a swap */
  round?: number | null;
  /** NBA codes such as PHX, not the roster's PHO. Several when the source names several; empty for a generic pick */
  original_teams?: string[];
  /** Same codes; null for a generic pick, whose owner is not tracked */
  holder?: string | null;
  status?: "clear" | "swap" | "uncertain" | "frozen" | "generic";
  status_reason?: string;
};
export type PickOption = PickFacts & { trade_value: number };
/** Held, but the league does not allow it to be traded. The API refuses a trade that includes it. */
export type FrozenPick = PickFacts & { status: "frozen" };

type PicksAnswer = {
  picks: PickOption[];
  frozen: FrozenPick[];
  /** Drafts whose firsts are tracked for this team. Empty when they are not on file, which does not mean it has none. */
  drafts: number[];
  /** The day pick ownership was checked (YYYY-MM-DD) */
  as_of: string;
};

export async function getPicks(leagueYear: number, team: string) {
  return json<PicksAnswer>(
    await fetch(`/api/picks?${new URLSearchParams({ league_year: String(leagueYear), team })}`, { signal: AbortSignal.timeout(15_000) })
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

/** The API read the request and will not check it as it is. The message says what to change. */
export class RejectedError extends Error {}

export async function analyzeTrade(body: object, signal?: AbortSignal) {
  const r = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (r.status === 400 || r.status === 422) {
    const detail: unknown = (await r.json().catch(() => null))?.detail;
    if (typeof detail === "string") throw new RejectedError(detail);
    const first: unknown = Array.isArray(detail) ? detail[0]?.msg : undefined;
    throw new RejectedError(typeof first === "string" ? first : "The server could not read this trade.");
  }
  return json<AnalysisResult>(r);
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
  /** null when not known */
  age?: number | null;
  /** Seasons left, this one included; null when not known, never 0 */
  contract_years_remaining?: number | null;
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

/** Two drafts in a row that a team would or may be left without a first in. */
export type StepienFinding = { status: "fail" | "undecided" | "unchecked"; years: number[]; detail: string };

export type TradeRules = {
  /** Salary and every other rule together */
  status: "allowed" | "conditional" | "undecided" | "not_allowed";
  trade_date: string;
  general: RuleCheck[];
  /** The back-to-back firsts rule by team. null for a team that sends no picks, empty when its picks leave no new gap */
  stepien?: Record<TeamKey, StepienFinding[] | null>;
} & Record<TeamKey, RuleCheck[]>;

/** Prefix of one team's fields in the result: team_a, team_b, team_c and so on. */
export type TeamKey = `team_${string}`;

/**
 * Salary counted against the aprons, $M, before any trade bonus. null when the apron room, a player's salary or
 * the apron itself is unknown. When "after" is null, the tier is not certain either, assumed or not.
 */
type ApronFields = {
  [K in `${TeamKey}_apron_before_mm` | `${TeamKey}_apron_after_mm`]?: number | null;
} & {
  /** True when the team was placed below the first apron only because no apron room was sent */
  [K in `${TeamKey}_tier_assumed`]?: boolean;
} & {
  /** True when the request picked the tier itself, so it can disagree with the amounts */
  [K in `${TeamKey}_tier_chosen`]?: boolean;
} & {
  /** The hard cap sent, and the strictest one if the trade happens. null when there is none */
  [K in `${TeamKey}_hard_cap_before` | `${TeamKey}_hard_cap_after`]?: "first" | "second" | null;
} & {
  /** null for a season whose aprons are not published */
  first_apron_mm?: number | null;
  second_apron_mm?: number | null;
} & {
  [K in `${TeamKey}_exceptions`]?: ExceptionState[];
};

export type BalanceSuggestion = {
  category: string;
  title: string;
  detail: string;
  /** Set when the idea names exact assets: add them to what `from` sends, going to `to` (team labels). */
  action?: { from: string; to: string } & (
    | { kind: "add_picks"; pick_ids: string[] }
    | { kind: "add_players"; players: Array<{ player_id: number; player_name: string }> }
  );
};

/** Loosely typed API response */
export type AnalysisResult = {
  teams: Array<{ key: TeamKey; label: string }>;
  profiles: Array<Record<string, unknown>>;
  salary: Record<string, unknown> & ApronFields;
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
  balance_suggestions?: BalanceSuggestion[];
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
