import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { AnalysisResult, SalaryRule } from "./api";
import { ResultsView } from "./ResultsView";
import { readShareHash, shareHash, type LinkedTrade, type TradeRequest } from "./share";
import { emptyTeam, reloadCap, teamBody, type TeamDraft } from "./teamDraft";
import { assumedTeams, capState, stillMatches, waitingFor } from "./tradeState";

const YEAR = 2027;
const loaded = (t: TeamDraft, room: string): TeamDraft => ({
  ...t,
  capTools: { ...t.capTools, apronRoom: room },
  capLoad: { year: YEAR, state: "ready" },
});
const OKC = loaded({ ...emptyTeam(0, "OKC"), rosterIds: [1, 2] }, "-8.634");
const DEN = loaded({ ...emptyTeam(1, "DEN"), rosterIds: [3] }, "-4.647");

function request(a: TeamDraft, b: TeamDraft): TradeRequest {
  return {
    league_year: YEAR,
    trade_date: null,
    team_a: teamBody(a, [b.label], []),
    team_b: teamBody(b, [a.label], []),
    more_teams: [],
  };
}

/** What the API answers when it has to assume OKC is below the first apron. */
const ASSUMED = {
  teams: [
    { key: "team_a", label: "OKC" },
    { key: "team_b", label: "DEN" },
  ],
  profiles: [
    { player_name: "Murray", side: "DEN", to: "OKC", asset_type: "player", salary_mm: 50.1, salary_known: true },
    { player_name: "Caruso", side: "OKC", to: "DEN", asset_type: "player", salary_mm: null, salary_known: false },
  ],
  salary: {
    team_a_ok: false,
    team_a_rules: [{ name: "Limit", players: [], salary_mm: 50.1, limit_mm: 28.6, text: "", source: "" } as unknown as SalaryRule],
    team_a_incoming_mm: 50.1,
    team_a_outgoing_mm: 0,
    team_b_ok: null,
    team_b_incoming_mm: 0,
    team_b_outgoing_mm: 50.1,
  },
  trade_value: { team_a_total: 0, team_a_net: 0, team_b_total: 0, team_b_net: 0 },
  trade_rules: { status: "not_allowed", trade_date: "2026-12-26", general: [], team_a: [], team_b: [] },
  charts: { radar: { labels: [], series: [] } },
  verdict: {},
} as unknown as AnalysisResult;

const NO_FIXES = { names: () => "", onApply: () => {}, applied: [] };
const page = (props: Partial<Parameters<typeof ResultsView>[0]> = {}) =>
  renderToStaticMarkup(createElement(ResultsView, { data: ASSUMED, share: null, fixes: NO_FIXES, ...props })).replace(/<[^>]+>/g, " ");

test("a team whose cap figures have not arrived holds the check back", () => {
  const { capLoad, ...late } = OKC;
  expect(capState(late, YEAR)).toBe("loading");
  expect(waitingFor([late, DEN], YEAR)).toEqual(["OKC"]);
  expect(waitingFor([OKC, DEN], YEAR)).toEqual([]);
});

test("figures for another season do not count, and loading again waits", () => {
  expect(waitingFor([OKC, DEN], YEAR + 1)).toEqual(["OKC", "DEN"]);
  expect(waitingFor([{ ...OKC, ...reloadCap(OKC) }, DEN], YEAR)).toEqual(["OKC"]);
});

test("a cap sheet that failed or does not cover a team lets the check run, as an assumption", () => {
  for (const state of ["failed", "missing"] as const) {
    const team: TeamDraft = { ...emptyTeam(0, "OKC"), rosterIds: [1], capLoad: { year: YEAR, state } };
    expect(waitingFor([team, DEN], YEAR)).toEqual([]);
    expect(assumedTeams(request(team, DEN))).toEqual(["OKC"]);
    expect(assumedTeams(request(loaded(team, "3"), DEN))).toEqual([]);
    expect(assumedTeams(request({ ...team, bracket: "second_apron" }, DEN))).toEqual([]);
  }
});

test("the assumption is written beside the headline", () => {
  const text = page({ assumed: [{ team: "OKC", why: "did not load", onReload: () => {}, onEnter: () => {} }] });
  expect(text).toMatch(/takes back \$21\.5M too much\s+Assumes OKC stays below the first apron, because its cap figures did not load/);
  expect(text).toContain("Load OKC figures");
  expect(page()).not.toContain("Assumes");
});

test("a result stops matching once the trade, the figures, the date or the season change", () => {
  const checked = request(OKC, DEN);
  const now = (a: TeamDraft, b = DEN, year = YEAR, date = "") => stillMatches(checked, [a, b], year, date);
  expect(now(OKC)).toBe(true);
  expect(now({ ...OKC, rosterIds: [2, 1] })).toBe(true);
  expect(now({ ...OKC, rosterIds: [1] })).toBe(false);
  expect(now({ ...OKC, cash: { DEN: "1" } })).toBe(false);
  expect(now({ ...OKC, cash: { DEN: "1.x" } })).toBe(false);
  expect(now(loaded(OKC, "2"))).toBe(false);
  expect(now(OKC, DEN, YEAR + 1)).toBe(false);
  expect(now(OKC, DEN, YEAR, "2027-01-05")).toBe(false);
  expect(stillMatches(checked, [OKC, DEN, emptyTeam(2, "BOS")], YEAR, "")).toBe(false);
});

test("a trade from a link matches the form it fills in, also when the link predates cash and draft rights", async () => {
  const { trade } = (await readShareHash(await shareHash(request(OKC, DEN), ASSUMED)))!;
  for (const side of [trade.team_a, trade.team_b]) {
    delete side.cash;
    delete side.draft_rights;
    side.players!.forEach((p) => delete p.to);
  }
  expect(stillMatches(trade as LinkedTrade, [OKC, DEN], YEAR, "2026-12-26")).toBe(true);
});

test("an outdated verdict says so", () => {
  const note = "Out of date. You changed the trade after this check.";
  expect(page({ outdated: { note } })).toContain(note);
});

test("a missing salary reads as unknown for both teams, never as $0", () => {
  const text = page();
  expect(text).toContain("Sends unknown salary and gets $50.1M. No salary on file for Caruso.");
  expect(text).toContain("Sends $50.1M and gets unknown salary. No salary on file for Caruso.");
  expect(text).not.toContain("$0.0M");
});

test("a player typed by number still matches the request he was checked in", () => {
  const typed = { ...OKC, rosterIds: [1], manualText: "id:203999" };
  expect(stillMatches(request(typed, DEN), [typed, DEN], YEAR, "")).toBe(true);
});
