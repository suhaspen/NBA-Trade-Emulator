// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AnalysisResult, TeamCap } from "./api";
import App from "./App";
import type { TradeRequest } from "./share";

// OKC sends Caruso to DEN for Murray. OKC starts $8.6M over the first apron, so it may take back only
// what it sends. Without that figure the API assumes OKC is below the apron and allows it $9.1M more.
const CARUSO = 1627936;
const MURRAY = 1627750;
const RIGHT = "Not allowed: OKC takes back $30.6M too much";
const ASSUMED = "Not allowed: OKC takes back $21.5M too much";
const OUT_OF_DATE = "Out of date. You changed the trade after this check.";

const ROOM: Record<string, number> = { OKC: -8.634, DEN: -4.647 };
const figures = (team: string, room = ROOM[team]): TeamCap => ({ available: true, first_apron_room_mm: room });

type CapAnswer = (leagueYear: number) => Promise<TeamCap>;
/** How the cap sheet answers for each team. Both have their figures unless a test says otherwise. */
let capSheet: Record<string, CapAnswer>;
/** Every request sent to /api/analyze. */
let checks: TradeRequest[];
/** When set, answers from /api/analyze wait for it. */
let analyzeGate: Promise<void> | undefined;

/** The fields of the API's answer that the page needs, with the numbers the real one gives. */
function analysis({ team_a: okc }: TradeRequest): AnalysisResult {
  const assumesBelowApron = okc.salary_bracket === "auto" && okc.first_apron_room_mm === null;
  const rule = { hard_cap: null, text: "", source: "" };
  const murray = { name: "Salary limit exceeded", players: ["Jamal Murray"], salary_mm: 50.106 };
  const caruso = { name: "Standard traded player exception", players: ["Alex Caruso"], salary_mm: 19.55 };
  return {
    teams: [
      { key: "team_a", label: "OKC" },
      { key: "team_b", label: "DEN" },
    ],
    profiles: [
      { player_name: "Alex Caruso", side: "OKC", to: "DEN", asset_type: "player", salary_mm: 19.55, salary_known: true },
      { player_name: "Jamal Murray", side: "DEN", to: "OKC", asset_type: "player", salary_mm: 50.106, salary_known: true },
    ],
    salary: {
      trade_legal: false,
      team_a_ok: false,
      team_a_outgoing_mm: 19.55,
      team_a_incoming_mm: 50.11,
      team_a_rules: [{ ...rule, ...murray, id: "over_limit", limit_mm: assumesBelowApron ? 28.646 : 19.55 }],
      team_b_ok: true,
      team_b_outgoing_mm: 50.11,
      team_b_incoming_mm: 19.55,
      team_b_rules: [{ ...rule, ...caruso, id: "standard_tpe", limit_mm: 62.882 }],
      disclaimer: "",
    },
    trade_rules: { status: "not_allowed", trade_date: "2026-12-26", general: [], team_a: [], team_b: [] },
    trade_value: { team_a_total: 7.64, team_a_net: 16.37, team_b_total: 24.02, team_b_net: -16.37 },
    charts: { bar: { labels: [], colors: [], metrics: {} }, radar: { labels: [], series: [] } },
    verdict: { verdict_team: "OKC", reason: "" },
  };
}

async function api(path: string, init?: RequestInit): Promise<unknown> {
  const url = new URL(path, "http://test");
  const team = url.searchParams.get("team")!;
  switch (url.pathname) {
    case "/api/season-config":
      return { nba_season_id: "2026-27", league_year_end: 2027, league_year_id: "2026-27", stats_season: null, salary_season: null };
    case "/api/cba-brackets":
      return { brackets: [], exceptions: [] };
    case "/api/teams":
      return { teams: ["DEN", "OKC"] };
    case "/api/players": {
      const player = team === "OKC" ? { player_name: "Alex Caruso", player_id: CARUSO } : { player_name: "Jamal Murray", player_id: MURRAY };
      return { players: [{ ...player, team, salary_mm: team === "OKC" ? 19.55 : 50.11, trade_value_score: 1 }] };
    }
    case "/api/picks":
      return { picks: [] };
    case "/api/cash-and-rights":
      return { draft_rights: [], cash: null };
    case "/api/team-cap":
      return capSheet[team]!(Number(url.searchParams.get("league_year")));
    case "/api/analyze": {
      const request = JSON.parse(String(init?.body)) as TradeRequest;
      checks.push(request);
      await analyzeGate;
      return analysis(request);
    }
    default:
      throw new Error(`Unexpected request: ${path}`);
  }
}

let page: HTMLElement;
let root: Root;
let observer: MutationObserver;
/** The text of the page after every change to it, so that a verdict shown only for a moment is caught too. */
let everShown: string[];

beforeEach(async () => {
  capSheet = { OKC: async () => figures("OKC"), DEN: async () => figures("DEN") };
  checks = [];
  analyzeGate = undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => Response.json(await api(path, init)));
  // jsdom's Blob cannot be streamed, which packing the trade into the address needs. Use Node's.
  vi.stubGlobal("Blob", (await new Response("").blob()).constructor);
  Element.prototype.scrollIntoView = () => {};

  page = document.body.appendChild(document.createElement("div"));
  everShown = [];
  observer = new MutationObserver(() => everShown.push(text()));
  observer.observe(page, { subtree: true, childList: true, characterData: true });
});

afterEach(async () => {
  await act(async () => root.unmount());
  observer.disconnect();
  page.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const text = () => page.textContent!;

function button(name: string): HTMLButtonElement {
  const found = [...page.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}
const hasButton = (name: string) => [...page.querySelectorAll("button")].some((b) => b.textContent === name);
const click = (name: string) => act(async () => button(name).click());

function field<T extends HTMLElement>(label: string): T {
  const found = [...page.querySelectorAll("label")].find((l) => l.textContent!.startsWith(label));
  if (!found?.control) throw new Error(`No field "${label}"`);
  return found.control as T;
}

/** Types as a person would, past React's own tracking of the value. */
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

const choosePlayer = (team: string, id: number, chosen = true) =>
  act(async () => {
    const list = field<HTMLSelectElement>(`Players on ${team}`);
    [...list.options].find((o) => o.value === String(id))!.selected = chosen;
    list.dispatchEvent(new Event("change", { bubbles: true }));
  });

async function openWithTrade() {
  root = createRoot(page);
  await act(async () => root.render(<App shared={null} linkError="" />));
  await choosePlayer("OKC", CARUSO);
  await choosePlayer("DEN", MURRAY);
}

/** Waits for the last step of a check: the trade is packed into the address. */
const finished = () => act(() => vi.waitFor(() => expect(window.location.hash).toMatch(/^#trade=/)));

/** Runs a check to its end. */
async function check(name = "Run analysis") {
  const before = checks.length;
  window.history.replaceState(null, "", "/");
  await click(name);
  await finished();
  expect(checks).toHaveLength(before + 1);
  expect(text()).not.toContain("Running…");
}

function expectRightVerdict() {
  expect(text()).toContain(RIGHT);
  expect(text()).not.toContain("Assumes");
  expect(text()).not.toContain("Out of date");
}

test("a check waits for a slow cap sheet, so the wrong verdict never shows", async () => {
  const okc = deferred<TeamCap>();
  capSheet.OKC = () => okc.promise;
  await openWithTrade();

  expect(text()).toContain("Waiting for cap figures: OKC");
  expect(button("Run analysis").disabled).toBe(true);
  await click("Run analysis");
  expect(checks).toEqual([]);

  await act(async () => okc.resolve(figures("OKC")));
  expect(text()).not.toContain("Waiting for cap figures");
  await check();
  expectRightVerdict();
  expect(checks[0]!.team_a.first_apron_room_mm).toBe(ROOM.OKC);

  expect(everShown.some((shown) => shown.includes(RIGHT))).toBe(true);
  expect(everShown.filter((shown) => shown.includes("$21.5M") || shown.includes("Assumes"))).toEqual([]);
});

test("a cap sheet that failed is named as an assumption, and loading it again leads to the right verdict", async () => {
  capSheet.OKC = () => Promise.reject(new TypeError("Failed to fetch"));
  await openWithTrade();
  await check();
  expect(text()).toContain(
    `${ASSUMED}Assumes OKC stays below the first apron, because its cap figures did not load.`,
  );

  const okc = deferred<TeamCap>();
  capSheet.OKC = () => okc.promise;
  await click("Load OKC figures");
  expect(button("Run analysis").disabled).toBe(true);
  await act(async () => okc.resolve(figures("OKC")));
  expect(text()).toContain(OUT_OF_DATE);
  // The old verdict keeps the reason it was given for.
  expect(text()).toContain("because its cap figures did not load.");

  await check("Run analysis again");
  expectRightVerdict();
});

test("a team the cap sheet does not cover is an assumption until its apron room is typed in", async () => {
  capSheet.OKC = async () => ({ available: false });
  await openWithTrade();
  await check();
  expect(text()).toContain(
    `${ASSUMED}Assumes OKC stays below the first apron, because its cap figures are not in the cap sheet.`,
  );
  expect(hasButton("Load OKC figures")).toBe(false);

  await click("Enter OKC apron room");
  const room = document.activeElement as HTMLInputElement;
  expect(room.labels![0]!.textContent).toContain("Room under the first apron");
  await type(room, "-8.634");
  expect(text()).toContain(OUT_OF_DATE);

  await check("Run analysis again");
  expectRightVerdict();
});

test("an edit after a check marks the verdict out of date at once", async () => {
  await openWithTrade();
  await check();
  expectRightVerdict();

  await choosePlayer("OKC", CARUSO, false);
  expect(text()).toContain(OUT_OF_DATE);
  await choosePlayer("OKC", CARUSO);
  expectRightVerdict();
});

test("an answer to a trade that was edited during the check arrives out of date", async () => {
  const answer = deferred<void>();
  analyzeGate = answer.promise;
  await openWithTrade();
  await click("Run analysis");
  expect(checks).toHaveLength(1);
  await type(field("Trade date"), "2027-01-05");
  expect(text()).not.toContain("Not allowed");

  await act(async () => answer.resolve());
  await finished();
  expect(text()).toContain(RIGHT);
  expect(text()).toContain(OUT_OF_DATE);
  expect(everShown.filter((shown) => shown.includes(RIGHT) && !shown.includes(OUT_OF_DATE))).toEqual([]);
});

test("a new season waits for its own cap figures, not those of the season before", async () => {
  const okc: Record<number, ReturnType<typeof deferred<TeamCap>>> = { 2027: deferred(), 2028: deferred() };
  capSheet.OKC = (year) => okc[year]?.promise ?? Promise.resolve(figures("OKC"));
  await openWithTrade();
  await type(field("Season end year"), "2028");

  const expectWaiting = async () => {
    expect(text()).toContain("Waiting for cap figures: OKC");
    expect(button("Run analysis").disabled).toBe(true);
    await click("Run analysis");
    expect(checks).toEqual([]);
  };
  await expectWaiting();
  await act(async () => okc[2027]!.resolve(figures("OKC")));
  await expectWaiting();

  await act(async () => okc[2028]!.resolve(figures("OKC", -3.2)));
  await check();
  expectRightVerdict();
  expect(checks[0]).toMatchObject({ league_year: 2028, team_a: { first_apron_room_mm: -3.2 } });
});
