import { expect, test } from "vitest";
import type { AnalysisResult } from "./api";
import { draftsFrom, readShareHash, shareHash } from "./share";
import { emptyTeam, teamBody, type TeamDraft } from "./teamDraft";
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
    exceptions: [{ id: "x", kind: "trade_exception", amount: "4.2", prior_season: true }],
  },
};
const CHI: TeamDraft = { ...emptyTeam(1, "CHI"), pickIds: ["CHI_2028_1st"], to: { "pick:CHI_2028_1st": "ATL" } };
const BOS: TeamDraft = {
  ...emptyTeam(2, "BOS"),
  rosterIds: [31],
  rightsIds: ["rights_2021_2_15"],
  cash: { ATL: "1.1", CHI: " " },
  to: { "id:31": "ATL", "rights:rights_2021_2_15": "CHI" },
};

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

test("cash and draft rights go to the team chosen for each", () => {
  const { cash, draft_rights } = bodies([ATL, CHI, BOS])[2]!;
  expect(cash).toEqual([{ amount_mm: 1.1, to: "ATL" }]);
  expect(draft_rights).toEqual([{ id: "rights_2021_2_15", to: "CHI" }]);
  expect(() => bodies([ATL, CHI, { ...BOS, cash: { ATL: "1100000" } }])).toThrow(/in \$M/);
});

test("a link made before cash and draft rights existed still opens", async () => {
  // Made with the version of the app before them (main at 4ace112).
  const old = await readShareHash("#trade=1.fZLNThwxEITfpc69aMb8hPhG4JBIkXJIbghZveOGWLu2B9sjZbWaMyfeigeLPDMsrIS4WXJVd9Vn71ESW4HeYyv8MIjZCSdo1agvNN8Zy0WgoRp1sWrVSl2AUIS94cnGa9lC4-rPTxAybzntzDpxt5ECjXuXcjHcpxhA6Le8k5Shb_fL2TgL3bYEfkgi2ZRolkQlDUIoERrX339gpGOLIngXnB-86WIoibty5Pn26_fkeRwk7aBxE8PLs3t5WsIfEr-J7wi5cLCcrDkEbc_ofQeTYvTGe-jV6ck54W8Vd9y_NgWh4_5N1RDkXyd9cTHMtTcuWOgF7eEOBPZxCGVynZ0oQp9cTCYL5xjmZuPduJBfvydf6XxAnocSK3LXbebNFVsVG9WoS9NOYaf2FcQ028ckpi6YDa8LKp1PFnz8pqft8fQ6P4uEmrwWOv5PuXAZMjSGYKVzViwIQUqu8jpBr77S1FQ34zj-Bw");
  const [okc, den] = bodies(draftsFrom(old!));
  expect(okc).toMatchObject({ label: "ATL", picks: [], cash: [], draft_rights: [] });
  expect(den).toMatchObject({ picks: [{ id: "CHI_2028_1st", to: "ATL" }], cash: [], draft_rights: [] });
});

test("the saved page lists cash without a salary or value", () => {
  const cash = { player_name: "$1.1M in cash", side: "ATL", to: "CHI", asset_type: "cash", salary_mm: null, trade_value_score: null };
  const report = reportFrom({ ...RESULT, profiles: [cash] } as unknown as AnalysisResult);
  expect(report.assets).toEqual([{ name: "$1.1M in cash", from: "ATL", to: "CHI", pay: "", value: null }]);
  expect(tradeHtml(report, "")).toContain("<strong>$1.1M in cash</strong> <span>to CHI</span>");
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

test("the read-only page never shows a missing salary as $0", () => {
  const html = tradeHtml(reportFrom(RESULT), "");
  expect(html).toContain("Sends $16.1M and gets unknown salary.");
  expect(html).toContain("Sends unknown salary and gets $16.1M.");
  expect(html).not.toMatch(/\$0(\.0)?M/);
});

test("the read-only page names a team whose apron position was assumed", async () => {
  const report = (await readViewHash(new URL(await viewLink(RESULT, ["ATL"])).hash))!;
  expect(tradeHtml(report, "")).toContain("Assumes ATL stays below the first apron");
  expect(tradeHtml(reportFrom(RESULT), "")).not.toContain("Assumes");
  expect(tradeHtml({ ...report, assumed: ["<script>"] }, "")).not.toContain("<script");
});
