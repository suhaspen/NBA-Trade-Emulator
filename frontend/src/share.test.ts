import { expect, test } from "vitest";
import type { AnalysisResult } from "./api";
import { draftsFrom, readShareHash, shareHash } from "./share";
import { emptyTeam, teamBody, type TeamDraft } from "./TeamPanel";
import { readViewHash, reportFrom, viewLink } from "./report";
import { pack } from "./linkText";
import { tradeHtml, tradePage } from "./tradePage";

const ATL: TeamDraft = {
  ...emptyTeam(0, "ATL"),
  bracket: "first_apron",
  rosterIds: [11, 12],
  minimumIds: [12],
  agreedIds: [11],
  manualText: "Dončić|ATL",
  to: { "id:11": "CHI", "id:12": "BOS", "Dončić|ATL": "BOS" },
  capTools: {
    apronRoom: "-3.5",
    hardCap: "first",
    capRoom: "0",
    rosterSize: "14",
    exceptions: [{ kind: "trade_exception", amount: "4.2", prior_season: true }],
  },
};
const CHI: TeamDraft = { ...emptyTeam(1, "CHI"), pickIds: ["CHI_2028_1st"], to: { "pick:CHI_2028_1st": "ATL" } };
const BOS: TeamDraft = { ...emptyTeam(2, "BOS"), rosterIds: [31], to: { "id:31": "ATL" } };

const bodies = (drafts: TeamDraft[]) =>
  drafts.map((d) => teamBody(d, drafts.map((x) => x.label).filter((l) => l !== d.label), []));

function request() {
  const [team_a, team_b, ...more_teams] = bodies([ATL, CHI, BOS]);
  return { league_year: 2027, trade_date: null, team_a: team_a!, team_b: team_b!, more_teams };
}

const RESULT = {
  teams: [
    { key: "team_a", label: "ATL" },
    { key: "team_b", label: "CHI" },
  ],
  profiles: [
    { player_name: "<img src=x>", side: "ATL", to: "CHI", asset_type: "player", salary_mm: 16.1, trade_value_score: 12, pts: 98.7 },
    { player_name: "Unpaid O'Neil", side: "CHI", to: "ATL", asset_type: "player", salary_mm: null, trade_value_score: 3 },
  ],
  salary: {
    trade_legal: null,
    team_a_ok: null,
    team_a_outgoing_mm: 16.1,
    team_a_incoming_mm: 0,
    team_b_ok: true,
    team_b_outgoing_mm: 0,
    team_b_incoming_mm: 16.1,
    team_a_unknown_salaries: ["Unpaid O'Neil"],
  },
  trade_rules: {
    status: "undecided",
    trade_date: "2026-12-26",
    general: [],
    team_a: [{ rule: "Roster size", status: "condition", detail: "Waive one player.", source: "javascript:alert(1)" }],
    team_b: [],
  },
  trade_value: { team_a_net: -9, team_b_net: 0 },
  verdict: { verdict_team: "CHI", reason: "CHI +9.0, ATL -9.0." },
} as unknown as AnalysisResult;

test("a link brings back every input", async () => {
  const shared = await readShareHash(await shareHash(request(), RESULT));
  expect(bodies(draftsFrom(shared!))).toEqual(bodies([ATL, CHI, BOS]));
  expect(shared!.trade.league_year).toBe(2027);
});

test("a link fixes a blank trade date and records the answer, zero values included", async () => {
  const shared = await readShareHash(await shareHash(request(), RESULT));
  expect(shared!.trade.trade_date).toBe("2026-12-26");
  expect(shared!.seen).toMatchObject({ status: "undecided", nets: { ATL: -9, CHI: 0 } });
});

test("a link is safe to paste and short", async () => {
  const hash = await shareHash(request(), RESULT);
  expect(hash).toMatch(/^#trade=1\.[\w-]+$/);
  expect(hash.length).toBeLessThan(800);
});

test("an address without a trade is ignored, and a damaged or edited link is refused", async () => {
  expect(await readShareHash("")).toBeNull();
  expect(await readShareHash("#top")).toBeNull();
  const hash = await shareHash(request(), RESULT);
  await expect(readShareHash(hash.slice(0, -20))).rejects.toThrow(/damaged/);
  await expect(readShareHash("#trade=1.%%%")).rejects.toThrow(/damaged/);
  const noTeams = await shareHash({ league_year: 2027 } as never, RESULT);
  await expect(readShareHash(noTeams)).rejects.toThrow(/damaged/);
});

test("the saved page gives the answer and reasons, escapes names and leaves player stats out", () => {
  const page = tradePage(reportFrom(RESULT), null);
  expect(page).toContain("Not decided");
  expect(page).toContain("Waive one player.");
  expect(page).toContain("Salary unknown for Unpaid O&#39;Neil.");
  expect(page).toContain("&lt;img src=x&gt;");
  expect(page).not.toContain("<img");
  expect(page).not.toContain("javascript:");
  expect(page).not.toContain("98.7");
  expect(page).not.toContain("undefined");
  expect(page).not.toContain("Open this trade");
  expect(tradePage(reportFrom(RESULT), "https://example.com/#trade=1.abc")).toContain('href="https://example.com/#trade=1.abc"');
});

test("a read-only link shows the same thing as the saved page", async () => {
  const report = await readViewHash(new URL(await viewLink(RESULT)).hash);
  const cleaned = reportFrom(RESULT);
  cleaned.checks[0]![2].source = "";
  expect(report).toEqual(cleaned);
});

test("an edited read-only link cannot add HTML or links to other sites", async () => {
  const report = reportFrom(RESULT);
  report.reason = report.lean = report.date = "<script>alert(1)</script>";
  report.checks[0]![2].source = "https://evil.example/";
  report.teams[0]!.rules = [
    { name: "a", source: "https://cbaguide.com.evil.example/", text: "" },
    { name: "b", source: "https://cbaguide.com/x", text: "" },
  ];
  const html = tradeHtml((await readViewHash(`#view=1.${await pack(report)}`))!, "");
  expect(html).not.toContain("<script");
  expect(html).not.toContain("evil.example");
  expect(html).toContain('href="https://cbaguide.com/x"');
  await expect(readViewHash(`#view=1.${await pack({ ...report, status: "official" })}`)).rejects.toThrow(/damaged/);
  await expect(readViewHash(`#view=1.${await pack({ ...report, teams: [{}] })}`)).rejects.toThrow(/damaged/);
});
