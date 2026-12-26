// @vitest-environment jsdom
/** The parts of the page that had no tests of their own, with missing data and with the names a screen reader gets. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AnalysisResult, BalanceSuggestion } from "./api";
import { AssetTable } from "./AssetTable";
import { ComparisonChart } from "./ComparisonChart";
import { DealBar, type DealTeam } from "./DealBar";
import type { Face } from "./dealState";
import { ForecastChart } from "./ForecastChart";
import { ResultsView } from "./ResultsView";
import { SeenThen, SharePanel } from "./SharePanel";
import { Suggestions } from "./Suggestions";
import { TeamCash } from "./TeamCash";
import { emptyTeam } from "./teamDraft";
import { TeamRights } from "./TeamRights";
import { TeamSwitcher } from "./TeamSwitcher";
import { currentTheme, setTheme } from "./theme";
import { TradeSettings } from "./TradeSettings";
import { VERDICTS } from "./verdict";

let page: HTMLElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Blob", (await new Response("").blob()).constructor);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.getAnimations = () => [];
  Element.prototype.animate = () => ({ cancel() {} }) as unknown as Animation;
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = (node: ReactNode) => act(async () => root.render(node));
const text = () => page.textContent!;
const buttons = () => [...page.querySelectorAll("button")];
const button = (name: string) => buttons().find((b) => b.textContent!.includes(name))!;
const press = (name: string) => act(async () => button(name).click());
const type = (input: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise<void>((r) => setTimeout(r, 1)));
  expect(done()).toBe(true);
};
/** A salary of nothing, which is what a missing one must never look like. */
const ZERO = /\$0(\.0+)?M/;
const COLORS = { OKC: "#123456", DEN: "#654321" };

const STATUSES = Object.keys(VERDICTS) as Array<keyof typeof VERDICTS>;

/** OKC sends a player without a salary on file, and one on a two-way contract, for one with every figure. */
function result(status: keyof typeof VERDICTS = "undecided"): AnalysisResult {
  const base = { asset_type: "player", trade_value_score: 4.2, pts: 98.7, ast: 3, reb: 5 };
  return {
    teams: [{ key: "team_a", label: "OKC" }, { key: "team_b", label: "DEN" }],
    profiles: [
      { ...base, player_name: "No Salary", side: "OKC", to: "DEN", salary_mm: null, salary_known: false, contract_years_remaining: null, forecast: null },
      { ...base, player_name: "Two Way", side: "OKC", to: "DEN", salary_mm: null, salary_known: false, two_way: true },
      { ...base, player_name: "All Known", side: "DEN", to: "OKC", salary_mm: 12.34, salary_known: true, age: 27, contract_years_remaining: 2, stats_season: "2025-26" },
      { asset_type: "pick", player_name: "DEN 2031 1st", side: "DEN", to: "OKC", salary_mm: 0, trade_value_score: 5 },
    ],
    salary: {
      trade_legal: null, disclaimer: "Public estimates.",
      team_a_ok: null, team_a_outgoing_mm: 0, team_a_incoming_mm: 12.34, team_a_unknown_salaries: ["No Salary"], team_a_rules: [],
      team_b_ok: null, team_b_outgoing_mm: 12.34, team_b_incoming_mm: 0, team_b_unknown_salaries: [], team_b_rules: [],
    },
    trade_rules: { status, trade_date: "2026-12-26", general: [], team_a: [], team_b: [] },
    trade_value: { team_a_total: 4, team_a_net: 3, team_b_total: 7, team_b_net: -3 },
    charts: { bar: { labels: [], colors: [], metrics: {} }, radar: { labels: [], series: [] } },
    verdict: { verdict_team: "Roughly even", reason: "Close." },
  } as unknown as AnalysisResult;
}
const request = { league_year: 2027, team_a: { label: "OKC" }, team_b: { label: "DEN" } };

describe("results", () => {
  const fixes = { names: () => "", onApply: () => {}, applied: [] };

  test.each(STATUSES)("the headline says %s in words", async (status) => {
    await show(<ResultsView data={result(status)} share={null} fixes={fixes} />);
    expect(page.querySelector("h2")!.textContent).toContain(status === "not_allowed" ? "Not allowed" : VERDICTS[status]);
  });

  test("a missing salary is unknown everywhere and neither team passes or fails", async () => {
    await show(<ResultsView data={result()} share={null} fixes={fixes} />);
    expect(text()).toContain("OKC can't be decided");
    expect(text()).toContain("DEN can't be decided");
    expect(text()).toContain("No salary on file for No Salary.");
    expect(text()).not.toMatch(ZERO);
    expect(text()).not.toMatch(/(OKC|DEN) (passes|fails)/);
  });

  test("where the figures come from and what they are is on the page", async () => {
    await show(<ResultsView data={result()} share={null} fixes={fixes} />);
    expect(text()).toContain("Public estimates.");
    expect(text()).toContain("collected on");
    expect(page.querySelector('a[href="https://jjnba.com/"]')).not.toBeNull();
  });
});

describe("asset table", () => {
  const cells = (name: string) => [...page.querySelectorAll("tr")].find((r) => r.textContent!.includes(name))!.textContent!;

  test("tells unknown, two-way and known salaries apart", async () => {
    await show(<AssetTable assets={result().profiles} colors={COLORS} />);
    expect(cells("No Salary")).toContain("Unknown");
    expect(cells("Two Way")).toContain("Two-way");
    expect(cells("All Known")).toContain("$12.3M");
    expect(cells("DEN 2031 1st")).not.toContain("$");
    expect(text()).not.toMatch(ZERO);
  });

  test("a player opens and closes, and says which", async () => {
    await show(<AssetTable assets={result().profiles} colors={COLORS} />);
    const details = () => document.getElementById(button("All Known").getAttribute("aria-controls")!)!;
    expect(details().hidden).toBe(true);
    await press("All Known");
    expect(button("All Known").getAttribute("aria-expanded")).toBe("true");
    expect(details().hidden).toBe(false);
    expect(details().textContent).toContain("these are 2025-26 stats");
    await press("All Known");
    expect(details().hidden).toBe(true);
  });

  test("a pick does not open", async () => {
    await show(<AssetTable assets={result().profiles} colors={COLORS} />);
    expect(button("DEN 2031 1st")).toBeUndefined();
  });
});

describe("charts", () => {
  const heavy = () => [...page.querySelectorAll("td.font-bold")].map((c) => c.textContent);

  test("the higher score is heavier, and a tie favors no one", async () => {
    const series = (a: number, b: number) => [{ team: "OKC", label: "OKC gets A", values: [a] }, { team: "DEN", label: "DEN gets B", values: [b] }];
    await show(<ComparisonChart data={{ metrics: ["Scoring"], series: series(80, 40) }} colors={COLORS} />);
    expect(heavy()).toEqual(["80"]);
    await show(<ComparisonChart data={{ metrics: ["Scoring"], series: series(50, 50) }} colors={COLORS} />);
    expect(heavy()).toEqual([]);
  });

  test("a season without a forecast has a dash, and players left out are named", async () => {
    const row = { name: "A", to: "OKC", chance: null };
    const rows = [{ ...row, season: "2027-28", rating: 1.5 }, { ...row, season: "2028-29", rating: null }];
    await show(<ForecastChart rows={rows} note="Careful." without={["Rookie"]} colors={COLORS} />);
    expect(text()).toContain("+1.5");
    expect([...page.querySelectorAll("tbody tr")].at(-1)!.textContent).toBe("2028-29——");
    expect(text()).toContain("No forecast for Rookie");
    expect(text()).toContain("Experimental forecast");
  });
});

describe("deal bar", () => {
  const face = (change: Partial<Face> = {}): Face => ({ status: "allowed", text: "Allowed", detail: "", muted: false, busy: false, canRetry: false, ...change });
  const team = (label: string, change: Partial<DealTeam> = {}): DealTeam => ({ label, color: "#123456", gets: [], ...change });
  const bar = (f: Face, teams = [team("OKC"), team("DEN")], on = {}) =>
    show(<DealBar face={f} pending={false} teams={teams} onReasons={() => {}} onRetry={() => {}} {...on} />);

  test.each(STATUSES)("%s has an icon beside its words, not color alone", async (status) => {
    await bar(face({ status, text: VERDICTS[status] }));
    const verdict = button(VERDICTS[status]);
    expect(verdict.querySelector("svg path")).not.toBeNull();
    expect(verdict.textContent).toContain("See why");
  });

  test("the four statuses have four icons, or share one only when both mean undecided", async () => {
    const icons = new Set<string>();
    for (const status of STATUSES) {
      await bar(face({ status }));
      icons.add(page.querySelector("svg path")!.getAttribute("d")!);
    }
    expect(icons.size).toBe(4);
  });

  test("an old verdict says so to a screen reader", async () => {
    await bar(face({ muted: true, busy: true }));
    expect(button("Before your last change").textContent).toContain("Checking");
  });

  test("unknown salary is said to be unknown each way", async () => {
    const money = (inUnknown: boolean, outUnknown: boolean, known: number) => ({ in: known, inUnknown, out: known, outUnknown, muted: false });
    await bar(face({ status: "undecided" }), [team("OKC", { salary: money(true, true, 0) }), team("DEN", { salary: money(true, false, 5) })]);
    expect(text()).toContain("Salary in unknown, out unknown");
    expect(text()).toContain("Salary in $5.0M plus unknown, out $5.0M");
    expect(text()).not.toMatch(ZERO);
  });

  test("names that do not fit are counted", async () => {
    await bar(face(), [team("OKC", { gets: ["A", "B", "C", "D", "E", "F"] }), team("DEN")]);
    expect(text()).toContain("and 2 more");
    expect(text()).toContain("Nothing yet");
  });

  test("a failed check can be tried again", async () => {
    const onRetry = vi.fn();
    await bar(face({ status: null, text: "The check failed", canRetry: true }), undefined, { onRetry });
    await press("Check again");
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("share panel", () => {
  const clipboard = (writeText: (text: string) => Promise<void>) => Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

  test("each button copies its own link", async () => {
    const copied: string[] = [];
    clipboard(async (t) => void copied.push(t));
    await show(<SharePanel request={request} result={result()} />);
    await press("Copy link");
    await until(() => text().includes("Link copied"));
    await press("Copy editable link");
    await until(() => text().includes("Editable link copied"));
    expect(copied[0]).toContain("#view=1.");
    expect(copied[1]).toContain("#trade=1.");
  });

  test("a browser that blocks copying gets the link in a box", async () => {
    clipboard(() => Promise.reject(new DOMException("No", "NotAllowedError")));
    await show(<SharePanel request={request} result={result()} />);
    await press("Copy link");
    await until(() => page.querySelector("input") !== null);
    expect(page.querySelector("input")!.value).toContain("#view=1.");
    expect(page.querySelector("input")!.getAttribute("aria-label")).toBe("Trade link");
    expect(page.querySelector('[role="status"]')!.textContent).toContain("Copy the link from the box");
  });

  test("the saved page is named after the trade and holds no player statistics", async () => {
    const saved: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => (saved.push(b), "blob:x"), revokeObjectURL: () => {} }));
    let name = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    await show(<SharePanel request={request} result={result()} />);
    await press("Save as page");
    await until(() => saved.length > 0);
    expect(name).toBe("OKC-DEN-trade-2026-12-26.html");
    const html = await saved[0]!.text();
    expect(html).toContain("salary unknown");
    expect(html).not.toContain("98.7");
  });

  const seen = { on: "2026-12-20", status: "allowed" as const, nets: { OKC: 3, DEN: -3 } };
  test("a link whose answer has changed gives both answers", async () => {
    await show(<SeenThen seen={seen} now={result("not_allowed")} same={false} error="" changed={false} />);
    expect(text()).toContain("Answer in the link: Allowed under the rules checked");
    expect(text()).toContain("The answer is now: Not allowed");
  });

  test("a link that cannot be checked any more says why, as an alert", async () => {
    await show(<SeenThen seen={seen} now={null} same={false} error="Player not found." changed />);
    expect(page.querySelector('[role="alert"]')!.textContent).toContain("cannot be checked any more. Player not found.");
    expect(text()).toContain("The form now holds a different trade.");
  });
});

describe("suggestions", () => {
  const idea = (category: string, change: Partial<BalanceSuggestion> = {}): BalanceSuggestion => ({ category, title: category, detail: "", ...change });
  const action = { kind: "add_picks" as const, from: "OKC", to: "DEN", pick_ids: ["x"] };

  test("what fixes the trade comes first, and an unknown kind last", async () => {
    await show(<Suggestions ideas={["new_kind", "value", "salary", "salary_fix"].map((c) => idea(c))} failing names={() => ""} onApply={() => {}} paused={false} />);
    expect([...page.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["salary_fix", "salary", "value", "new_kind"]);
    expect(text()).toContain("Ways to fix it");
  });

  test("a button applies its idea, but not while the ideas are for an older trade", async () => {
    const onApply = vi.fn();
    const list = (paused: boolean) => <Suggestions ideas={[idea("value", { action })]} failing={false} names={() => "one pick"} onApply={onApply} paused={paused} />;
    await show(list(true));
    await press("Send one pick to DEN");
    expect(onApply).not.toHaveBeenCalled();
    expect(buttons()[0]!.getAttribute("aria-disabled")).toBe("true");
    await show(list(false));
    await press("Send one pick to DEN");
    expect(onApply).toHaveBeenCalledWith(action);
  });
});

describe("form parts", () => {
  test("cash is kept as typed, for the team it goes to", async () => {
    const onChange = vi.fn();
    await show(<TeamCash value={{ ...emptyTeam(0, "OKC"), cash: { BOS: "2" } }} onChange={onChange} others={["DEN", "BOS"]} limits={null} />);
    await type(page.querySelector('[aria-label="Cash from OKC to DEN ($M)"]')!, "1.");
    expect(onChange).toHaveBeenCalledWith({ cash: { BOS: "2", DEN: "1." } });
    expect(text()).not.toContain("can still send"); // The limits are not in, so none are claimed.
  });

  test("cash limits come with their date", async () => {
    await show(<TeamCash value={emptyTeam(0, "OKC")} onChange={() => {}} others={["DEN"]} limits={{ can_send_mm: 8.5, can_receive_mm: 7, as_of: "2026-12-26" }} />);
    expect(text()).toContain("OKC can still send $8.5M and receive $7M this season, as of 2026-12-26.");
  });

  test("draft rights are left out when a team has none", async () => {
    await show(<TeamRights value={emptyTeam(0, "OKC")} onChange={() => {}} rights={[]} />);
    expect(text()).toBe("");
    await show(<TeamRights value={emptyTeam(0, "OKC")} onChange={() => {}} rights={[{ id: "r1", label: "Someone" }]} />);
    expect(page.querySelector('input[type="checkbox"]')!.closest("label")!.textContent).toBe("Someone");
  });

  test("the season of a link can be chosen even when it is not near the current one", async () => {
    const onLeagueYear = vi.fn();
    await show(<TradeSettings leagueYear={2020} currentYear={2027} onLeagueYear={onLeagueYear} tradeDate="" onTradeDate={() => {}} />);
    const select = page.querySelector("select")!;
    const years = [...select.options].map((o) => Number(o.value));
    expect(years).toEqual([2020, 2026, 2027, 2028, 2029, 2030, 2031, 2032]);
    expect(select.selectedOptions[0]!.textContent).toBe("2019-20");
    expect(text()).toContain("2019-20 season, dated today");
    await type(select, "2028");
    expect(onLeagueYear).toHaveBeenCalledWith(2028);
  });

  test("the switcher says which team shows", async () => {
    const onShow = vi.fn();
    await show(<TeamSwitcher teams={[{ id: 0, label: "OKC" }, { id: 5, label: "DEN" }]} colors={COLORS} shown={0} onShow={onShow} />);
    expect(buttons().map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    await press("DEN");
    expect(onShow).toHaveBeenCalledWith(5);
  });
});

test("the theme changes and is remembered, also when storage is blocked", () => {
  localStorage.clear();
  setTheme("dark");
  expect(currentTheme()).toBe("dark");
  expect(localStorage.getItem("theme")).toBe("dark");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Blocked", "SecurityError");
  });
  expect(() => setTheme("light")).not.toThrow();
  expect(currentTheme()).toBe("light");
});
