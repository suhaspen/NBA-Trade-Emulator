import { draftsFrom, type LinkedTrade, type TradeRequest } from "./share";
import { teamBody, type TeamDraft } from "./TeamPanel";

/** Where a team's cap figures stand. "missing" means the cap sheet does not cover the team that season. */
export type CapState = "loading" | "ready" | "missing" | "failed";

/** Loading until an answer for this very season is in, so a season change never leaves the old state standing. */
export function capState(t: TeamDraft, leagueYear: number): CapState {
  if (t.capTools.fromLink === leagueYear) return "ready";
  return t.capLoad?.year === leagueYear ? t.capLoad.state : "loading";
}

/** Teams whose cap figures are still on the way. A check run now would rest on a guess. */
export function waitingFor(drafts: TeamDraft[], leagueYear: number): string[] {
  return drafts.filter((d) => capState(d, leagueYear) === "loading").map((d) => d.label);
}

/** Teams the API had to place below the first apron, because the request held no apron room for them. */
export function assumedTeams(request: TradeRequest | LinkedTrade): string[] {
  return [request.team_a, request.team_b, ...(request.more_teams ?? [])]
    .filter((s) => s.salary_bracket === "auto" && s.first_apron_room_mm == null)
    .map((s) => s.label);
}

/** The same text for the same trade, whatever order it was entered in. Throws if an amount is not a number. */
function tradeKey(drafts: TeamDraft[], leagueYear: number, tradeDate: string): string {
  const labels = drafts.map((d) => d.label);
  const sides = drafts.map((d) =>
    Object.entries(teamBody(d, labels.filter((l) => l !== d.label), [])).map(([name, value]) => [
      name,
      Array.isArray(value) ? value.map((v) => JSON.stringify(v)).sort() : value,
    ]),
  );
  return JSON.stringify([leagueYear, tradeDate, sides]);
}

/** Whether the form still holds the trade a result answers. A half-typed amount counts as a change. */
export function stillMatches(
  request: TradeRequest | LinkedTrade,
  drafts: TeamDraft[],
  leagueYear: number,
  tradeDate: string,
): boolean {
  // Read the request back the way a link is, so that inputs left out of an old link compare equal to empty ones.
  const checked = draftsFrom({ trade: request as LinkedTrade });
  try {
    return (
      tradeKey(checked, request.league_year, request.trade_date ?? "") === tradeKey(drafts, leagueYear, tradeDate)
    );
  } catch {
    return false;
  }
}
