// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PickTimeline } from "./PickTimeline";
import type { PickCheck } from "./timelinePicks";
import { emptyTeam, type TeamDraft } from "./teamDraft";
import { usePicks } from "./usePicks";

const own = (holder: string, year: number, status: string) => ({
  id: `${holder}_${year}`, label: `${holder} ${year} 1st`, year, round: 1, original_teams: [holder], holder, status,
  status_reason: `Full reason: ${status}`, trade_value: 5,
});
const second = { id: "2nd", label: "2028 2nd round", year: 2028, round: 2, original_teams: [], holder: null, status: "generic", trade_value: 1 };
const answer = (team: string) => ({
  picks: [own(team, 2027, "uncertain"), own(team, 2028, "clear"), second],
  frozen: [own(team, 2029, "frozen")],
  drafts: [2027, 2028, 2029, 2030],
  as_of: "2026-12-21",
});

let page: HTMLElement;
let root: Root;
let drafts: TeamDraft[];
const dropped = vi.fn<(names: string[]) => void>();
let respond: (team: string) => Response;

function Form({ start, check, year }: { start: TeamDraft[]; check: PickCheck; year: number }) {
  const [value, setValue] = useState(start);
  drafts = value;
  const change = (id: number, c: Partial<TeamDraft> | ((t: TeamDraft) => Partial<TeamDraft>)) =>
    setValue((all) => all.map((d) => (d.id === id ? { ...d, ...(typeof c === "function" ? c(d) : c) } : d)));
  const { sheets, reload } = usePicks(value, year, change, dropped);
  return <PickTimeline drafts={value} sheets={sheets} colors={{}} check={check} change={change} onReload={reload} />;
}

const NOT_CHECKED: PickCheck = { state: "none", findings: {} };
const teams = (...labels: string[]) => labels.map((l, i) => emptyTeam(i, l));
const open = (start: TeamDraft[], check = NOT_CHECKED, year = 2027) =>
  act(async () => root.render(<Form start={start} check={check} year={year} />));
const button = (text: string) => [...page.querySelectorAll("button")].find((b) => b.textContent === text);
const click = (text: string) => act(async () => button(text)!.click());

beforeEach(() => {
  respond = (team) => Response.json(answer(team));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (path: string) => respond(new URL(path, "http://test").searchParams.get("team")!));
  Element.prototype.getAnimations = () => [];
  Element.prototype.animate = () => ({ cancel() {} }) as unknown as Animation;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

test("a pick is sent and taken back, with focus left on its button", async () => {
  await open(teams("OKC", "DEN"));
  button("Send to OKC: DEN 2028 1st")!.focus();
  await click("Send to OKC: DEN 2028 1st");
  expect(drafts[1]).toMatchObject({ pickIds: ["DEN_2028"], to: { "pick:DEN_2028": "OKC" } });
  for (const text of ["Going to OKC", "Coming from DEN", "No first left in 2028", "Back-to-back rule not checked yet"]) {
    expect(page.textContent).toContain(text);
  }
  expect(document.activeElement).toBe(button("Undo: DEN 2028 1st"));
  await click("Undo: DEN 2028 1st");
  expect(drafts[1]).toMatchObject({ pickIds: [], to: {} });
});

test("conditions are said in words, and a frozen pick cannot be sent", async () => {
  await open(teams("OKC", "DEN"));
  for (const text of ["May not convey", "Full reason: uncertain", "Frozen, can't be traded", "Full reason: frozen", "as of Dec 21, 2026"]) {
    expect(page.textContent).toContain(text);
  }
  expect([...page.querySelectorAll("button")].filter((b) => b.textContent!.includes("2029"))).toEqual([]);
});

test("a failed load never reads as no picks, and can be tried again", async () => {
  respond = (team) => (team === "OKC" ? new Response("", { status: 500 }) : Response.json(answer(team)));
  await open([{ ...emptyTeam(0, "OKC"), pickIds: ["OKC_2028"] }, emptyTeam(1, "DEN")], {
    state: "current",
    findings: { OKC: [{ status: "fail", years: [2028, 2029], detail: "OKC has a gap." }] },
  });
  expect(page.textContent!.match(/OKC has a gap/g)).toHaveLength(1);
  expect(page.textContent).toContain("The OKC picks did not load.");
  // DEN has none in 2030, unless that is the one OKC sends.
  expect(page.textContent).not.toMatch(/No first(?!”)/);
  expect(page.textContent).toContain("Unknown until every team's picks load");
  expect(drafts[0]!.pickIds).toEqual(["OKC_2028"]);
  // What it sends can still be taken back, and the button keeps focus while it loads.
  expect(button("Undo: OKC 2028 from OKC")).toBeDefined();
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  vi.stubGlobal("fetch", async () => (await held, Response.json(answer("OKC"))));
  button("Load OKC picks")!.focus();
  await click("Load OKC picks");
  expect(document.activeElement!.textContent).toBe("Loading OKC picks…");
  await act(async () => release());
  expect(button("Undo: OKC 2028 1st")).toBeDefined();
  expect(document.activeElement!.textContent).toBe("Draft picks");
});

test("a team with no ownership on file is not said to have no firsts", async () => {
  respond = (team) => Response.json({ ...answer(team), picks: [second], frozen: [], drafts: [] });
  await open(teams("OKC", "DEN"));
  expect(page.textContent).toContain("Who holds OKC's first-round picks is not on file for this season.");
  expect(page.querySelectorAll("section section")).toHaveLength(0);
});

test("a pick the new season no longer offers leaves the trade, even when that season was loaded before", async () => {
  vi.stubGlobal("fetch", async (path: string) => {
    const q = new URL(path, "http://test").searchParams;
    const all = answer(q.get("team")!);
    return Response.json(q.get("league_year") === "2028" ? { ...all, picks: all.picks.slice(1), drafts: [2028, 2029, 2030] } : all);
  });
  await open(teams("OKC", "DEN"), NOT_CHECKED, 2028);
  await open([], NOT_CHECKED, 2027);
  await click("Send to OKC: DEN 2027 1st");
  await open([], NOT_CHECKED, 2028);
  expect(drafts[1]!.pickIds).toEqual([]);
  expect(dropped.mock.calls).toEqual([[["DEN 2027 1st"]]]);
});

test("a generic pick is marked, and both teams can send one", async () => {
  await open(teams("OKC", "DEN"));
  expect(page.querySelector("details")!.textContent).toContain("2028 2nd roundGeneric");
  await click("Send to DEN: 2028 2nd round from OKC");
  await click("Send to OKC: 2028 2nd round from DEN");
  expect(drafts.map((d) => d.pickIds)).toEqual([["2nd"], ["2nd"]]);
  expect(page.textContent).toContain("2 in the trade");
});

test("an answer from before the last change is said to be old and marks no draft", async () => {
  const findings = { DEN: [{ status: "fail" as const, years: [2028, 2029], detail: "DEN has a gap." }] };
  const start = [emptyTeam(0, "OKC"), { ...emptyTeam(1, "DEN"), pickIds: ["DEN_2028"] }];
  await open(start, { state: "current", findings });
  expect(page.textContent).toContain("Breaks a rule. DEN has a gap.");
  expect(page.textContent).toContain("Breaks the back-to-back rule");
  await open(start, { state: "old", findings });
  expect(page.textContent).toContain("Before your last change: Breaks a rule. DEN has a gap.");
  expect(page.textContent).not.toContain("Breaks the back-to-back rule");
});
