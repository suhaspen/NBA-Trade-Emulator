import { expect, test } from "vitest";
import type { AnalysisResult, RuleCheck, SalaryRule } from "./api";
import { chance, comparison, forecastAxis, gapText, headline, mainObstacle, teamResults } from "./results";
import { signed } from "./verdict";

const check = (status: RuleCheck["status"], detail: string) => ({ status, detail, rule: "Rule", source: "" }) as RuleCheck;

/** OKC takes back $41.2M against a limit of $26.8M. */
function result(over: Partial<AnalysisResult["trade_rules"]> = {}): AnalysisResult {
  const limit = { name: "Salary limit exceeded", players: ["Reaves"], salary_mm: 41.2, limit_mm: 26.8, text: "", source: "" };
  const radar = (side: string, label: string, dashed: boolean) => ({ side, label, dashed, data: [50] });
  return {
    teams: [
      { key: "team_a", label: "OKC" },
      { key: "team_b", label: "LAL" },
    ],
    profiles: [],
    salary: {
      team_a_ok: false,
      team_a_rules: [limit as unknown as SalaryRule],
      team_a_incoming_mm: 41.2,
      team_a_outgoing_mm: 17.7,
      team_b_ok: true,
      team_b_incoming_mm: 17.7,
      team_b_outgoing_mm: 41.2,
    },
    trade_value: { team_a_total: 5, team_a_net: 3, team_b_total: 8, team_b_net: -3 },
    trade_rules: { status: "not_allowed", trade_date: "2026-12-26", general: [], team_a: [], team_b: [], ...over },
    charts: {
      radar: {
        labels: ["Scoring"],
        series: [radar("OKC", "Dort", false), radar("OKC", "Package OKC", true), radar("LAL", "Reaves", false), radar("LAL", "Package LAL", true)],
      },
    },
  } as unknown as AnalysisResult;
}

test("the headline says how far over the limit a team is when nothing else fails", () => {
  const data = result();
  expect(headline(data, teamResults(data))).toBe("Not allowed: OKC takes back $14.4M too much");
});

test("the headline stays general when another rule fails too", () => {
  const data = result({ team_b: [check("fail", "Reaves signed too recently.")] });
  expect(headline(data, teamResults(data))).toBe("Not allowed");
  expect(mainObstacle(data, teamResults(data))).toBe("Reaves signed too recently.");
});

test("a failure is named before anything undecided", () => {
  const data = result({ team_a: [check("undecided", "Unsure.")], team_b: [check("fail", "First."), check("fail", "Second.")] });
  expect(mainObstacle(data, teamResults(data))).toBe("First. 1 more below.");
});

test("between two teams each is compared by what it gets", () => {
  expect(comparison(result()).series.map((s) => s.label)).toEqual(["OKC gets Reaves", "LAL gets Dort"]);
});

test("the forecast axis fits every band and always has zero", () => {
  const row = { name: "", to: "", season: "", chance: null };
  expect(forecastAxis([{ ...row, rating: 4.8 }])).toEqual({ min: 0, max: 7 });
  expect(forecastAxis([{ ...row, rating: -3 }])).toEqual({ min: -5, max: 0 });
});

test("near-certain chances are not overstated", () => {
  expect([chance(0.99), chance(0.95), chance(null)]).toEqual(["Over 95%", "95%", "—"]);
});

test("a missing salary is given as the reason when no other rule is in the way", () => {
  const data = result({ status: "undecided" });
  Object.assign(data.salary, { team_a_ok: null, team_a_unknown_salaries: ["Reaves"] });
  expect(mainObstacle(data, teamResults(data))).toBe("No salary on file for Reaves.");
});

test("a gap too small to round is never $0.0M", () => {
  expect(gapText(0.048)).toBe("less than $0.1M");
  expect(gapText(0.05)).toBe("$0.1M");
});

test("a net value that rounds to zero has no sign", () => {
  expect([-0.04, 0.04, -0.05, 0.05].map((v) => signed(v))).toEqual(["0.0", "0.0", "-0.1", "+0.1"]);
});
