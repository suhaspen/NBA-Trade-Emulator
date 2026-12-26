// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AnalysisResult, BalanceSuggestion, TeamCap } from "./api";
import App, { type AddressState, type KeptForm } from "./App";
import { readShareHash, type SharedTrade, type TradeRequest } from "./share";
import { CHECK_DELAY, SLOW_DELAY } from "./useTradeCheck";
import { versions, type Version } from "./versions";

// OKC sends Caruso to DEN for Murray. OKC starts $8.6M over the first apron, so it may take back only
// what it sends. Without that figure the API assumes OKC is below the apron and allows it $9.1M more.
const CARUSO = 1627936;
const MURRAY = 1627750;
const JOE = 1630198;
const RIGHT = "Not allowed: OKC takes back $30.6M too much";
const ASSUMED = "Not allowed: OKC takes back $21.5M too much";
const OUT_OF_DATE = "Out of date. You changed the trade after this check.";
const MUTED = "Before your last change: ";
const EMPTY = "Add a player to check the trade";
const FAILED = "The check failed";
const NO_ANSWER = "No answer came back from the server.";
const SERVER_ERROR = "The server ran into a problem.";

const ROOM: Record<string, number> = { OKC: -8.634, DEN: -4.647, BOS: 5 };
const figures = (team: string, room = ROOM[team]): TeamCap => ({ available: true, first_apron_room_mm: room });

type CapAnswer = (leagueYear: number) => Promise<TeamCap>;
/** How the cap sheet answers for each team. Both have their figures unless a test says otherwise. */
let capSheet: Record<string, CapAnswer>;
let seasonConfig: () => Promise<unknown>;
/** Every request sent to /api/analyze, and the signal that can abort it. */
let checks: Array<{ request: TradeRequest; signal: AbortSignal }>;
/** How /api/analyze answers. */
let respond: (request: TradeRequest) => Response | Promise<Response>;
/** Answers arrive even when their request was aborted, as one already on its way can. */
let ignoreSignal: boolean;
/** The suggestions in every answer. */
let ideas: BalanceSuggestion[];
const onOpenVersion = vi.fn<(version: Version) => void>();

const answer = (request: TradeRequest) => Response.json(analysis(request));

/** The fields of the API's answer that the page needs, with the numbers the real one gives. */
function analysis({ team_a: okc, trade_date }: TradeRequest): AnalysisResult {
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
    trade_rules: { status: "not_allowed", trade_date: trade_date ?? "2026-12-26", general: [], team_a: [], team_b: [] },
    trade_value: { team_a_total: 7.64, team_a_net: 16.37, team_b_total: 24.02, team_b_net: -16.37 },
    charts: { bar: { labels: [], colors: [], metrics: {} }, radar: { labels: [], series: [] } },
    verdict: { verdict_team: "OKC", reason: "" },
    balance_suggestions: ideas,
  };
}

const ROSTERS: Record<string, object[]> = {
  OKC: [
    { player_name: "Alex Caruso", player_id: CARUSO, salary_mm: 19.55 },
    { player_name: "Isaiah Joe", player_id: JOE, salary_mm: 11.32 },
  ],
  DEN: [{ player_name: "Jamal Murray", player_id: MURRAY, salary_mm: 50.11 }],
};
const PICKS = [2028, 2030].map((year) => ({
  id: `OKC_${year}`,
  label: `OKC ${year} 1st`,
  year,
  round: 1,
  original_teams: ["OKC"],
  holder: "OKC",
  status: "clear",
  trade_value: 5,
}));

async function api(path: string): Promise<unknown> {
  const url = new URL(path, "http://test");
  const team = url.searchParams.get("team")!;
  switch (url.pathname) {
    case "/api/season-config":
      return seasonConfig();
    case "/api/cba-brackets":
      return { brackets: [], exceptions: [] };
    case "/api/teams":
      return { teams: ["BOS", "DEN", "OKC"] };
    case "/api/players":
      return { players: (ROSTERS[team] ?? []).map((p) => ({ ...p, team, trade_value_score: 1 })) };
    case "/api/picks":
      return { picks: team === "OKC" ? PICKS : [], frozen: [], drafts: [], as_of: "2026-12-21" };
    case "/api/cash-and-rights":
      return { draft_rights: [], cash: null };
    case "/api/team-cap":
      return capSheet[team]!(Number(url.searchParams.get("league_year")));
    default:
      throw new Error(`Unexpected request: ${path}`);
  }
}

function fakeFetch(path: string, init?: RequestInit): Promise<Response> {
  if (path !== "/api/analyze") return api(path).then((body) => Response.json(body));
  const signal = init!.signal!;
  const request = JSON.parse(String(init!.body)) as TradeRequest;
  checks.push({ request, signal });
  return new Promise((resolve, reject) => {
    if (!ignoreSignal) signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    Promise.resolve(respond(request)).then(resolve, reject);
  });
}

let page: HTMLElement;
let root: Root;
let observer: MutationObserver;
/** The text of the page after every change to it, so that a verdict shown only for a moment is caught too. */
let everShown: string[];
/** Every value the live region has had, in order. */
let everSaid: string[];

const realTimeout = setTimeout;
/** Lets promises and streams move on without moving the faked clock. */
const tick = () => act(() => new Promise<void>((done) => void realTimeout(done, 0)));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  capSheet = { OKC: async () => figures("OKC"), DEN: async () => figures("DEN"), BOS: async () => figures("BOS") };
  seasonConfig = async () => ({
    nba_season_id: "2026-27",
    league_year_end: 2027,
    league_year_id: "2026-27",
    stats_season: null,
    salary_season: null,
  });
  checks = [];
  respond = answer;
  ignoreSignal = false;
  ideas = [];
  onOpenVersion.mockClear();
  window.localStorage.clear();
  await versions.load();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fakeFetch);
  // jsdom's Blob cannot be streamed, which packing the trade into the address needs. Use Node's.
  vi.stubGlobal("Blob", (await new Response("").blob()).constructor);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.animate = () => ({ cancel() {} }) as unknown as Animation;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };

  page = document.body.appendChild(document.createElement("div"));
  everShown = [];
  everSaid = [];
  observer = new MutationObserver(() => {
    everShown.push(text());
    if (said() !== everSaid.at(-1)) everSaid.push(said());
  });
  observer.observe(page, { subtree: true, childList: true, characterData: true });
});

afterEach(async () => {
  observer.disconnect();
  await act(async () => root.unmount());
  page.remove();
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const text = () => page.textContent!;
const bar = () => page.querySelector('[aria-label="The deal"]')!.textContent!;
const headlineAbove = () => page.querySelector<HTMLElement>("h2[tabindex]:not(#draft-picks):not(#build-a-trade)")!;
const results = () => headlineAbove().parentElement!.textContent!;
const said = () => page.querySelector('.sr-only[role="status"]')?.textContent ?? "";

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

/** Changes a value as a person would, past React's own tracking of the value. */
const type = (input: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });

const NAMES: Record<number, string> = { [CARUSO]: "Alex Caruso", [MURRAY]: "Jamal Murray", [JOE]: "Isaiah Joe" };
const choosePlayer = (team: string, id: number, chosen = true) =>
  click(`${chosen ? `Send to ${team === "OKC" ? "DEN" : "OKC"}` : "Undo"}: ${NAMES[id]}`);

async function until(condition: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await tick();
  }
  throw new Error(`Never happened: ${condition}`);
}

/** Moves the clock in small steps, so that nothing shown on the way is missed. */
async function wait(ms: number, step = 10) {
  for (let passed = 0; passed < ms; passed += step) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(step, ms - passed))));
  }
  await tick();
}

async function open(shared: SharedTrade | null = null, kept?: KeptForm) {
  root = createRoot(page);
  await act(async () => root.render(<App shared={shared} kept={kept} linkError="" onOpenVersion={onOpenVersion} />));
  await until(() => !text().includes("Loading roster") && !text().includes("Loading teams"));
}

async function openWithTrade() {
  await open();
  await choosePlayer("OKC", CARUSO);
  await choosePlayer("DEN", MURRAY);
}

/** Lets the check that is due run to its end: the trade is packed into the address. */
async function checked() {
  const before = checks.length;
  window.history.replaceState(null, "", "/");
  await wait(CHECK_DELAY);
  expect(checks).toHaveLength(before + 1);
  await until(() => window.location.hash.startsWith("#trade=") && said() !== "");
}

function expectRightVerdict() {
  expect(bar()).toContain(RIGHT);
  expect(results()).toContain(RIGHT);
  expect(said()).toBe(RIGHT);
  for (const other of ["Assumes", "Out of date", MUTED, "Checking", "Not checked yet", FAILED]) {
    expect(text()).not.toContain(other);
  }
}

/** Holds back every answer until it is released by number. */
function holdAnswers() {
  const held: Array<() => Promise<void>> = [];
  respond = (request) => {
    const { promise, resolve } = deferred<Response>();
    held.push(async () => {
      resolve(answer(request));
      for (let i = 0; i < 5; i++) await tick();
    });
    return promise;
  };
  return held;
}

test("a check waits for a slow cap sheet, so the wrong verdict never shows", async () => {
  const okc = deferred<TeamCap>();
  capSheet.OKC = () => okc.promise;
  await openWithTrade();

  await wait(1000);
  expect(bar()).toContain("Waiting for cap figuresOKC");
  expect(checks).toEqual([]);

  await act(async () => okc.resolve(figures("OKC")));
  expect(text()).not.toContain("Waiting for cap figures");
  await checked();
  expectRightVerdict();
  expect(checks[0]!.request.team_a.first_apron_room_mm).toBe(ROOM.OKC);

  expect(everShown.some((shown) => shown.includes(RIGHT))).toBe(true);
  expect(everShown.filter((shown) => shown.includes("$21.5M") || shown.includes("Assumes"))).toEqual([]);
});

test("a cap sheet that failed is named as an assumption, and loading it again leads to the right verdict", async () => {
  capSheet.OKC = () => Promise.reject(new TypeError("Failed to fetch"));
  await openWithTrade();
  await checked();
  expect(bar()).toContain(`${ASSUMED}Assumes OKC stays below the first apron`);
  expect(results()).toContain(
    `${ASSUMED}Assumes OKC stays below the first apron, because its cap figures did not load.`,
  );
  expect(said()).toBe(`${ASSUMED}. Assumes OKC stays below the first apron`);

  const okc = deferred<TeamCap>();
  capSheet.OKC = () => okc.promise;
  await click("Load OKC figures");
  expect(bar()).toContain(MUTED + ASSUMED);
  await wait(1000);
  expect(bar()).toContain("Waiting for cap figuresOKC");
  expect(results()).toContain(OUT_OF_DATE);
  // The old verdict keeps the reason it was given for.
  expect(results()).toContain("because its cap figures did not load.");
  expect(checks).toHaveLength(1);

  await act(async () => okc.resolve(figures("OKC")));
  await checked();
  expectRightVerdict();
});

test("a team the cap sheet does not cover is an assumption until its apron room is typed in", async () => {
  capSheet.OKC = async () => ({ available: false });
  await openWithTrade();
  await checked();
  expect(bar()).toContain(`${ASSUMED}Assumes OKC stays below the first apron`);
  expect(results()).toContain(
    `${ASSUMED}Assumes OKC stays below the first apron, because its cap figures are not in the cap sheet.`,
  );
  expect(hasButton("Load OKC figures")).toBe(false);

  await click("Enter OKC apron room");
  const room = document.activeElement as HTMLInputElement;
  expect(room.labels![0]!.textContent).toContain("Room under the first apron");
  await type(room, "-8.634");
  expect(bar()).toContain(MUTED + ASSUMED);

  await checked();
  expectRightVerdict();
});

test("a new season waits for its own cap figures, not those of the season before", async () => {
  const okc: Record<number, ReturnType<typeof deferred<TeamCap>>> = { 2027: deferred(), 2028: deferred() };
  capSheet.OKC = (year) => okc[year]?.promise ?? Promise.resolve(figures("OKC"));
  await openWithTrade();
  await type(field<HTMLSelectElement>("Season"), "2028");

  const expectWaiting = async () => {
    await wait(500);
    expect(bar()).toContain("Waiting for cap figuresOKC");
    expect(checks).toEqual([]);
  };
  await expectWaiting();
  await act(async () => okc[2027]!.resolve(figures("OKC")));
  await expectWaiting();

  await act(async () => okc[2028]!.resolve(figures("OKC", -3.2)));
  await checked();
  expectRightVerdict();
  expect(checks[0]!.request).toMatchObject({ league_year: 2028, team_a: { first_apron_room_mm: -3.2 } });
});

test("a burst of changes sends one request, for the last state", async () => {
  await openWithTrade();
  for (const date of ["2027-01-05", "2027-01-06", "2027-01-07"]) {
    await wait(CHECK_DELAY - 50);
    await type(field<HTMLInputElement>("Trade date"), date);
  }
  await wait(CHECK_DELAY - 10);
  expect(checks).toEqual([]);
  await wait(10);
  await until(() => said() !== "");
  await wait(1000);
  expect(checks).toHaveLength(1);
  expect(checks[0]!.request).toMatchObject({
    trade_date: "2027-01-07",
    team_a: { players: [{ player_id: CARUSO }] },
    team_b: { players: [{ player_id: MURRAY }] },
  });
  expect(results()).toContain("checked for a trade on 2027-01-07");
});

test("an edit during a check aborts the older request, which does not read as a failure", async () => {
  const release = holdAnswers();
  await openWithTrade();
  await wait(CHECK_DELAY);
  expect(checks[0]!.signal.aborted).toBe(false);

  await type(field<HTMLInputElement>("Trade date"), "2027-01-05");
  expect(checks[0]!.signal.aborted).toBe(true);
  await wait(CHECK_DELAY);
  expect(checks).toHaveLength(2);
  await release[1]!();
  expectRightVerdict();
  expect(results()).toContain("checked for a trade on 2027-01-05");
  expect(everShown.filter((shown) => shown.includes(FAILED))).toEqual([]);
});

test.each(["before", "after"])("an old answer that arrives %s the new one never shows", async (order) => {
  ignoreSignal = true;
  capSheet.OKC = async () => ({ available: false });
  const release = holdAnswers();
  await openWithTrade();
  await wait(CHECK_DELAY);
  // The answer to this request would be the wrong $21.5M.
  expect(checks[0]!.request.team_a.first_apron_room_mm).toBeNull();
  await type(field<HTMLInputElement>("Room under the first apron"), "-8.634");

  if (order === "before") await release[0]!();
  await wait(CHECK_DELAY);
  expect(checks).toHaveLength(2);
  await release[1]!();
  if (order === "after") await release[0]!();
  await wait(500);

  await until(() => window.location.hash !== "");
  expectRightVerdict();
  expect(everShown.filter((shown) => shown.includes("$21.5M"))).toEqual([]);
  const inAddress = await readShareHash(window.location.hash);
  expect(inAddress!.trade.team_a.first_apron_room_mm).toBe(-8.634);
});

test("an edit mutes the old verdict at once, and only a slow check says that it is running", async () => {
  await openWithTrade();
  await checked();
  const release = holdAnswers();

  await choosePlayer("OKC", CARUSO, false);
  expect(bar()).toContain(MUTED + RIGHT);
  const hidden = [...page.querySelectorAll(".sr-only")].map((el) => el.textContent);
  expect(hidden).toContain(MUTED);
  expect(said()).toBe("");

  await wait(SLOW_DELAY - 10);
  expect(checks).toHaveLength(2);
  expect(text()).not.toContain("Checking");
  await wait(10);
  expect(bar()).toContain("Checking");
  expect(bar()).toContain(MUTED + RIGHT);
  expect(results()).toContain("Checking your last change");

  await release[0]!();
  expectRightVerdict();
});

test("the first check says that it is running only when it is slow", async () => {
  holdAnswers();
  await openWithTrade();
  await wait(SLOW_DELAY - 10);
  expect(bar()).toContain(EMPTY);
  expect(text()).not.toContain("Checking");
  await wait(10);
  expect(bar()).toContain("Checking");
  expect(bar()).not.toContain(EMPTY);
});

test.each([
  ["before its check starts", 50, 1],
  ["during its check", CHECK_DELAY, 2],
])("undoing an edit %s restores the verdict with no new request", async (_, after, sent) => {
  await openWithTrade();
  await checked();
  const address = window.location.hash;
  holdAnswers();

  await choosePlayer("OKC", CARUSO, false);
  await wait(after);
  expect(bar()).toContain(MUTED);
  await choosePlayer("OKC", CARUSO);
  expectRightVerdict();

  await wait(1000);
  expect(checks).toHaveLength(sent);
  expectRightVerdict();
  expect(window.location.hash).toBe(address);
});

test.each<[string, string, () => Response | Promise<Response>]>([
  ["a 500", SERVER_ERROR, () => new Response("", { status: 500 })],
  ["a lost connection", NO_ANSWER, () => Promise.reject(new TypeError("Failed to fetch"))],
])("%s shows a failure, and checking again recovers", async (_, message, fail) => {
  respond = fail;
  await openWithTrade();
  await wait(CHECK_DELAY);
  await until(() => said() !== "");
  expect(bar()).toContain(FAILED + message);
  expect(said()).toBe(`${FAILED}. ${message}`);
  await wait(1000);
  expect(checks).toHaveLength(1);

  respond = answer;
  await click("Check again");
  expect(button("Check again").ariaDisabled).toBe("true");
  await checked();
  expect(hasButton("Check again")).toBe(false);
  expect(checks[1]!.request).toEqual(checks[0]!.request);
  expectRightVerdict();
});

test("a check with no answer is given up as a failure", async () => {
  holdAnswers();
  await openWithTrade();
  await wait(CHECK_DELAY);
  await wait(14_900, 1000);
  expect(text()).not.toContain(FAILED);
  await wait(100);
  expect(checks[0]!.signal.aborted).toBe(true);
  expect(bar()).toContain(FAILED + NO_ANSWER);
  expect(hasButton("Check again")).toBe(true);
});

test("a trade the API will not check shows its message and no retry button", async () => {
  const message = "Alex Caruso is not on OKC.";
  respond = () => Response.json({ detail: message }, { status: 400 });
  await openWithTrade();
  await wait(CHECK_DELAY);
  await until(() => text().includes(message));
  await wait(1000);
  expect(bar()).toContain(`Not checked yet${message}`);
  expect(hasButton("Check again")).toBe(false);
  expect(checks).toHaveLength(1);

  respond = answer;
  await type(field<HTMLInputElement>("Trade date"), "2027-01-05");
  await checked();
  expectRightVerdict();
});

test("clearing the trade removes the verdict, the results and the trade in the address", async () => {
  await openWithTrade();
  await checked();
  await choosePlayer("OKC", CARUSO, false);
  await choosePlayer("DEN", MURRAY, false);

  expect(bar()).toContain(EMPTY);
  expect(text()).not.toContain("Not allowed");
  expect(headlineAbove()).toBeNull();
  expect(window.location.hash).toBe("");
  await wait(1000);
  expect(checks).toHaveLength(1);
  expect(window.location.hash).toBe("");
});

// Fails today: useTradeCheck clears the address only once a check has been answered. Drop `.fails` with the fix.
test("clearing a trade from a link that was never answered removes it from the address too", async () => {
  await openWithTrade();
  await checked();
  const shared = (await readShareHash(window.location.hash))!;
  await act(async () => root.unmount());

  respond = () => new Response("", { status: 500 });
  await open(shared);
  await wait(CHECK_DELAY);
  await until(() => said() !== "");
  expect(bar()).toContain(FAILED);
  await choosePlayer("OKC", CARUSO, false);
  await choosePlayer("DEN", MURRAY, false);
  expect(bar()).toContain(EMPTY);
  expect(window.location.hash).toBe("");
});

test("a trade opened from a link shows the link's answer and keeps its address, but a reload of one's own does not", async () => {
  await openWithTrade();
  await checked();
  const address = window.location.hash;
  const shared = (await readShareHash(address))!;
  const LINK_NOTE = "This trade came from a link";
  await act(async () => root.unmount());

  await open(shared);
  await checked();
  expect(text()).not.toContain(LINK_NOTE);
  await act(async () => root.unmount());

  window.history.replaceState(null, "", address);
  await open(shared);
  await checked();
  expect(text()).toContain(LINK_NOTE);
  expect(window.location.hash).toBe(address);
  expect(window.history.state).toBeNull();
});

test("the live region holds only settled verdicts and failures", async () => {
  await openWithTrade();
  await checked();

  const release = holdAnswers();
  await type(field<HTMLInputElement>("Trade date"), "2027-01-05");
  await wait(500);
  await release[0]!();

  respond = () => Response.json({ detail: "No such date." }, { status: 400 });
  await type(field<HTMLInputElement>("Trade date"), "2027-01-06");
  await wait(500);
  expect(bar()).toContain("Not checked yet");

  respond = () => new Response("", { status: 500 });
  await type(field<HTMLInputElement>("Trade date"), "2027-01-07");
  await wait(500);

  respond = answer;
  await click("Check again");
  await checked();
  await choosePlayer("OKC", CARUSO, false);
  await choosePlayer("DEN", MURRAY, false);

  expect(everSaid.filter(Boolean)).toEqual([RIGHT, RIGHT, `${FAILED}. ${SERVER_ERROR}`, RIGHT]);
});

test("selecting the verdict moves focus to the headline of the results", async () => {
  await openWithTrade();
  await checked();
  const verdicts = () => [...page.querySelectorAll("button")].filter((b) => b.textContent!.startsWith(RIGHT));
  await act(async () => verdicts()[0]!.click());
  expect(document.activeElement).toBe(headlineAbove());
  expect(headlineAbove().textContent).toBe(RIGHT);

  headlineAbove().blur();
  await click("Open the deal");
  await act(async () => verdicts()[1]!.click());
  expect(page.querySelector("dialog")).toBeNull();
  expect(document.activeElement).toBe(headlineAbove());
});

test("a season that did not load is a failure that sends no check until it is loaded again", async () => {
  const loads = seasonConfig;
  seasonConfig = () => Promise.reject(new TypeError("Failed to fetch"));
  await openWithTrade();
  await wait(1000);
  expect(bar()).toContain(`${FAILED}The season and teams did not load.`);
  expect(said()).toBe(`${FAILED}. The season and teams did not load.`);
  expect(checks).toEqual([]);

  seasonConfig = loads;
  await click("Check again");
  await until(() => !text().includes("Loading"));
  await checked();
  expectRightVerdict();
  expect(checks[0]!.request.league_year).toBe(2027);
});

const idea = (category: string, action?: BalanceSuggestion["action"]): BalanceSuggestion => ({
  category,
  title: `Idea: ${category}`,
  detail: "",
  action,
});
const ADD_JOE = idea("salary_fix", {
  kind: "add_players",
  from: "OKC",
  to: "DEN",
  players: [{ player_id: JOE, player_name: "Isaiah Joe" }],
});
const SEND_JOE = "Send Isaiah Joe to DEN";
const undoButton = () => page.querySelector('[aria-label^="Undo: OKC now also sends"]');

/** An answer to a trade that is allowed and even. */
const allowed = (request: TradeRequest) => {
  const data = analysis(request);
  return Response.json({
    ...data,
    salary: { ...data.salary, trade_legal: true, team_a_ok: true, team_a_rules: [] },
    trade_rules: { ...data.trade_rules, status: "allowed" },
    verdict: { verdict_team: "Even", reason: "" },
  });
};

test("a suggestion's button adds its player and moves focus to Undo, which restores the earlier trade", async () => {
  ideas = [ADD_JOE];
  await openWithTrade();
  await checked();
  const before = checks[0]!.request;
  const [caruso] = before.team_a.players!;

  button(SEND_JOE).focus();
  await click(SEND_JOE);
  expect(document.activeElement).toBe(undoButton());
  ideas = [];
  await checked();
  expect(checks[1]!.request).toEqual({
    ...before,
    team_a: { ...before.team_a, players: [caruso, { ...caruso, player_id: JOE, to: "DEN" }] },
  });
  expect(hasButton(SEND_JOE)).toBe(false);
  expect(text()).toContain("OKC now also sends Isaiah Joe to DEN.");
  expect(document.activeElement).toBe(undoButton());

  await act(async () => (undoButton() as HTMLButtonElement).click());
  expect(undoButton()).toBeNull();
  expect(document.activeElement).toBe(headlineAbove());
  await checked();
  expect(checks[2]!.request).toEqual(before);
});

test("a suggestion's picks go to the team it names, not to the first other team", async () => {
  ideas = [idea("value", { kind: "add_picks", from: "OKC", to: "BOS", pick_ids: ["OKC_2028", "OKC_2030"] })];
  await openWithTrade();
  await click("Add another team");
  await until(() => !text().includes("Loading roster"));
  await checked();
  const before = checks[0]!.request;

  await click("Send 2 picks to BOS");
  await checked();
  const picks = [
    { id: "OKC_2028", to: "BOS" },
    { id: "OKC_2030", to: "BOS" },
  ];
  expect(checks[1]!.request).toEqual({ ...before, team_a: { ...before.team_a, picks } });
});

test("while a check is running the suggestion buttons do nothing", async () => {
  ideas = [ADD_JOE];
  await openWithTrade();
  await checked();
  expect(button(SEND_JOE).getAttribute("aria-disabled")).toBe("false");

  const release = holdAnswers();
  await type(field<HTMLInputElement>("Trade date"), "2027-01-05");
  const expectPaused = async () => {
    expect(button(SEND_JOE).getAttribute("aria-disabled")).toBe("true");
    await click(SEND_JOE);
    expect(undoButton()).toBeNull();
  };
  await expectPaused();
  await wait(CHECK_DELAY);
  await expectPaused();
  await wait(1000);
  expect(checks).toHaveLength(2);
  expect(checks[1]!.request.team_a).toEqual(checks[0]!.request.team_a);

  await release[0]!();
  expect(button(SEND_JOE).getAttribute("aria-disabled")).toBe("false");
});

test.each<[string, typeof answer, string[]]>([
  ["before the share buttons when the trade fails", answer, ["Ways to fix it", "Copy link", "What changes hands"]],
  ["after the assets when it is allowed and even", allowed, ["Copy link", "What changes hands", "Ways to balance it"]],
])("suggestions come %s", async (_, answerWith, order) => {
  respond = answerWith;
  ideas = [ADD_JOE];
  await openWithTrade();
  await checked();
  const places = order.map((part) => text().indexOf(part));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
});

test("suggestions that name no assets have no button", async () => {
  ideas = [idea("salary"), idea("value")];
  await openWithTrade();
  await checked();
  const section = [...page.querySelectorAll("section")].find((s) => s.textContent!.startsWith("Ways to fix it"))!;
  expect(section.textContent).toContain("Idea: salary");
  expect(section.textContent).toContain("Idea: value");
  expect(section.querySelector("button")).toBeNull();
});

test("a suggestion taken out by hand does not offer Undo again when its player is sent again", async () => {
  ideas = [ADD_JOE];
  await openWithTrade();
  await checked();
  await click(SEND_JOE);
  await choosePlayer("OKC", JOE, false);
  expect(undoButton()).toBeNull();
  await choosePlayer("OKC", JOE);
  expect(undoButton()).toBeNull();
});

const saved = () => page.querySelector('[aria-labelledby="saved-versions"]')!.textContent!;
const inStorage = () => JSON.parse(window.localStorage.getItem("trade-versions") ?? "[]") as Version[];

/** Presses a save button. Packing the trade takes a few turns, saved or not. */
async function save(name = "Save this version") {
  await click(name);
  for (let i = 0; i < 10; i++) await tick();
}

async function openWithSavedTrade() {
  await openWithTrade();
  await checked();
  await save();
  expect(saved()).toContain("Saved Version 1.");
}

/** Starts the app on a version, as main.tsx does. */
async function openVersion(version: Version) {
  await act(async () => root.unmount());
  window.history.replaceState({ version: "Version 1" }, "", version.link);
  checks = [];
  await open(version);
  await wait(CHECK_DELAY);
  await until(() => said() !== "");
}

test("a trade cannot be saved before its own answer is in", async () => {
  const release = holdAnswers();
  await openWithTrade();
  await wait(CHECK_DELAY);
  await save();
  expect(saved()).toContain("Still checking. Save it once the answer is in.");
  expect(inStorage()).toEqual([]);
  await release[0]!();

  // The answer on the page is now for the trade before this edit.
  await type(field<HTMLInputElement>("Trade date"), "2027-01-05");
  await save();
  await wait(CHECK_DELAY);
  await save();
  expect(results()).toContain(RIGHT);
  expect(inStorage()).toEqual([]);
  expect(versions.get().versions).toEqual([]);

  await release[1]!();
  await save();
  expect(inStorage()).toHaveLength(1);
  expect(versions.get().versions[0]!.trade.trade_date).toBe("2027-01-05");
});

test.each(["the first check", "a check after an edit"])("a trade cannot be saved when %s failed", async (which) => {
  if (which === "the first check") respond = () => new Response("", { status: 500 });
  await openWithTrade();
  if (which !== "the first check") {
    await checked();
    respond = () => new Response("", { status: 500 });
    await type(field<HTMLInputElement>("Trade date"), "2027-01-05");
  }
  await wait(CHECK_DELAY);
  await until(() => bar().includes(FAILED));

  expect(button("Save this version").getAttribute("aria-disabled")).toBe("true");
  await save();
  expect(saved()).toContain("The trade in the form has no answer yet, so it can't be saved.");
  expect(inStorage()).toEqual([]);
  expect(versions.get().versions).toEqual([]);
});

test("a saved answer stays labelled as saved while the form moves on", async () => {
  await openWithSavedTrade();
  expect(saved()).toContain("In the form now. Same answer today.");
  expect(button("Saved as Version 1").getAttribute("aria-disabled")).toBe("true");

  await type(field<HTMLInputElement>("Trade date"), "2027-01-05");
  const expectSavedAnswer = () => {
    expect(saved()).not.toContain("In the form now");
    expect(saved()).toContain("Verdict when saved");
    expect(saved()).toContain(RIGHT);
  };
  expectSavedAnswer();
  await checked();
  expectSavedAnswer();

  await save();
  expect(inStorage().map((v) => v.number)).toEqual([1, 2]);
  expect(versions.get().versions.map((v) => v.trade.trade_date)).toEqual(["2026-12-26", "2027-01-05"]);
});

test("opening a version restores its trade and checks it again", async () => {
  await openWithSavedTrade();
  await choosePlayer("DEN", MURRAY, false);
  await click("Open Version 1");
  const version = versions.get().versions[0]!;
  expect(onOpenVersion.mock.calls).toEqual([[version]]);

  await openVersion(version);
  expect(text()).toContain(`This is Version 1, saved on ${version.seen.on}.`);
  expect(text()).toContain("The answer is the same with the data loaded now.");
  expect(text()).not.toContain("This trade came from a link");
  expect(hasButton("Undo: Alex Caruso")).toBe(true);
  expect(hasButton("Undo: Jamal Murray")).toBe(true);
  expect(field<HTMLInputElement>("Trade date").value).toBe("2026-12-26");
  expect(checks.at(-1)!.request).toMatchObject({
    trade_date: "2026-12-26",
    team_a: { players: [{ player_id: CARUSO }] },
    team_b: { players: [{ player_id: MURRAY }] },
  });
  expect(saved()).toContain("In the form now. Same answer today.");
  expect(window.location.hash).toBe(version.link);
  expect(window.history.state).toEqual({ version: "Version 1" });
});

test("a version whose answer has changed says so and keeps the saved one", async () => {
  await openWithSavedTrade();
  const version = versions.get().versions[0]!;
  respond = (request) => {
    const now = analysis(request);
    Object.assign(now.salary, { trade_legal: true, team_a_ok: true });
    now.trade_rules.status = "allowed";
    return Response.json(now);
  };

  await openVersion(version);
  const ALLOWED = "Allowed under the rules checked";
  expect(text()).toContain("Answer when saved: Not allowed.");
  expect(text()).toContain(`The answer is now: ${ALLOWED}.`);
  expect(text()).not.toContain("or the link was edited");
  expect(saved()).toContain(`Today's answer: ${ALLOWED}`);
  expect(saved()).toContain(RIGHT);
  expect(inStorage()[0]!.answer.status).toBe("not_allowed");

  await save("Update Version 1");
  expect(inStorage()).toMatchObject([{ number: 1, answer: { status: "allowed" } }]);
  expect(saved()).toContain("In the form now. Same answer today.");
});

test("a removed version can be brought back", async () => {
  await openWithSavedTrade();
  const before = inStorage();
  await click("Remove Version 1");
  expect(saved()).toContain("Removed Version 1.");
  expect(inStorage()).toEqual([]);
  expect(document.activeElement).toBe(button("Undo"));

  await click("Undo");
  expect(saved()).toContain("Version 1 is back.");
  expect(inStorage()).toEqual(before);
  expect(hasButton("Remove Version 1")).toBe(true);
  expect(hasButton("Undo")).toBe(false);
});

test("removing a team takes out what was going to it, says so, and keeps focus", async () => {
  await openWithTrade();
  await checked();
  await click("Add another team");
  await click("Undo: Alex Caruso");
  await click("Send: Alex Caruso");
  await act(async () => [...page.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => b.textContent!.startsWith("BOS"))!.click());
  await click("Remove BOS");
  expect(hasButton("Send to DEN: Alex Caruso")).toBe(true);
  expect(hasButton("Undo: Jamal Murray")).toBe(true);
  expect(text()).toContain("Alex Caruso was going to BOS, so no longer in the trade.");
  expect(document.activeElement!.textContent).toBe("Build a trade");
});

test("opening a version before the form has an answer keeps the form to go back to", async () => {
  await openWithSavedTrade();
  await type(field<HTMLInputElement>("Trade date"), "2027-01-07");
  await click("Open Version 1");
  const { form } = window.history.state as NonNullable<AddressState>;
  expect(form).toMatchObject({ tradeDate: "2027-01-07", leagueYear: 2027 });

  await act(async () => root.unmount());
  await open(null, structuredClone(form));
  await checked();
  expect(checks.at(-1)!.request).toMatchObject({
    trade_date: "2027-01-07",
    team_a: { players: [{ player_id: CARUSO }], first_apron_room_mm: -8.634 },
    team_b: { players: [{ player_id: MURRAY }] },
  });
  expect(bar()).toContain(RIGHT);
});

test("focus goes from Check again to the verdict it brings", async () => {
  respond = () => new Response("", { status: 500 });
  await openWithTrade();
  await wait(CHECK_DELAY);
  respond = answer;
  button("Check again").focus();
  await click("Check again");
  expect(document.activeElement!.textContent).toBe("Check again");
  await wait(CHECK_DELAY);
  await until(() => said() === RIGHT);
  expect(document.activeElement!.textContent).toContain("See why");
});
