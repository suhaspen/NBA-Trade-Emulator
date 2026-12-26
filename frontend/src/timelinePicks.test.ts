import { expect, test } from "vitest";
import type { FrozenPick, PickOption } from "./api";
import { firstName, flagFor, stepienLines, timelineCell, timelineYears, type PickCheck, type PickSheet } from "./timelinePicks";
import { emptyTeam, type TeamDraft } from "./teamDraft";

const first = (holder: string, year: number, more: Partial<PickOption> = {}): PickOption => ({
  id: `${holder}_${year}`,
  label: `${holder} ${year} 1st`,
  trade_value: 5,
  year,
  round: 1,
  original_teams: [holder],
  holder,
  status: "clear",
  ...more,
});
const second: PickOption = { id: "2nd", label: "2028 2nd round", trade_value: 1, year: 2028, round: 2, original_teams: [], holder: null, status: "generic" };
const ready = (picks: PickOption[], frozen: FrozenPick[] = [], drafts = [2027, 2028]): PickSheet => ({
  state: "ready", picks, frozen, drafts, asOf: "2026-12-21",
});
const team = (id: number, label: string, more: Partial<TeamDraft> = {}): TeamDraft => ({ ...emptyTeam(id, label), ...more });

const SHEETS = { OKC: ready([first("OKC", 2027), second]), DEN: ready([first("DEN", 2027), first("DEN", 2028)]) };
const cell = (t: TeamDraft, year: number, drafts: TeamDraft[], sheets: Record<string, PickSheet> = SHEETS) =>
  timelineCell(t, year, drafts, sheets);

test("a draft with only a generic second has no first", () => {
  const okc = team(0, "OKC");
  expect(cell(okc, 2028, [okc, team(1, "DEN")])).toEqual({ held: [], incoming: [], empty: true, unknown: false });
});

test("a sent pick empties its draft and fills the other team's", () => {
  const [okc, den] = [team(0, "OKC"), team(1, "DEN", { pickIds: ["DEN_2028"] })];
  expect(cell(den, 2028, [okc, den])).toMatchObject({ held: [{ to: "OKC" }], empty: true });
  expect(cell(okc, 2028, [okc, den])).toMatchObject({ held: [], incoming: [{ from: "DEN" }], empty: false });
});

test("with three teams a pick arrives only where it was sent", () => {
  const [okc, lal] = [team(0, "OKC"), team(2, "LAL")];
  const den = team(1, "DEN", { pickIds: ["DEN_2028"], to: { "pick:DEN_2028": "LAL" } });
  const [all, sheets] = [[okc, den, lal], { ...SHEETS, LAL: ready([]) }];
  expect(cell(okc, 2028, all, sheets)!.incoming).toEqual([]);
  expect(cell(lal, 2028, all, sheets)!.incoming).toHaveLength(1);
});

test("a draft is never called empty without the data to say so", () => {
  const [okc, den] = [team(0, "OKC"), team(1, "DEN", { pickIds: ["DEN_2028"] })];
  const all = [okc, den];
  for (const sheet of [{ state: "loading" }, { state: "failed" }, ready([], [], [])] as PickSheet[]) {
    expect(cell(okc, 2028, all, { ...SHEETS, OKC: sheet })).toBeNull();
  }
  // DEN sends OKC something, but which draft it is from is not known yet.
  expect(cell(okc, 2028, all, { ...SHEETS, DEN: { state: "loading" } })).toMatchObject({ empty: false, unknown: true });
});

test("a frozen pick is held, so its draft is not empty", () => {
  const okc = team(0, "OKC");
  const frozen = { ...first("OKC", 2028), status: "frozen" } as FrozenPick;
  expect(cell(okc, 2028, [okc, team(1, "DEN")], { ...SHEETS, OKC: ready([], [frozen]) })!.empty).toBe(false);
});

test("the years are those tracked for any team", () => {
  expect(timelineYears([ready([], [], [2028, 2029]), ready([], [], [2027, 2028]), { state: "loading" }])).toEqual([2027, 2028, 2029]);
});

test("a pick is a team's own only while it holds it", () => {
  expect(firstName(first("DEN", 2027))).toBe("Own 2027 first");
  expect(firstName(first("DEN", 2027), true)).toBe("DEN 2027 first");
  // The rosters say PHO.
  expect(firstName(first("PHX", 2027), true)).toBe("PHO 2027 first");
  expect(firstName(first("ATL", 2027, { original_teams: ["MIL", "NOP"] }))).toBe("MIL/NOP 2027 first");
});

const DEN = team(1, "DEN", { pickIds: ["DEN_2028"] });
const lines = (check: PickCheck, t = DEN) => stepienLines(t, check, SHEETS.DEN, [2027, 2028]);
const gap = (status: "fail" | "undecided", years: number[]) => ({ status, years, detail: `${status} ${years}` });

test("the back-to-back rule is not mentioned for a team that sends no picks", () => {
  expect(lines({ state: "current", findings: { DEN: null } }, team(1, "DEN"))).toEqual([]);
});

test.each<[string, PickCheck]>([
  ["nothing was checked", { state: "none", findings: { DEN: [] } }],
  ["a check is slow", { state: "checking", findings: { DEN: [] } }],
  ["the last check was before it sent a pick", { state: "old", findings: { DEN: null } }],
  ["the answer leaves the team out", { state: "current", findings: {} }],
])("the rule never passes when %s", (_, check) => {
  expect(lines(check)).toMatchObject([{ status: "waiting", year: 2028, years: [] }]);
});

test("the API's findings are shown as they are", () => {
  expect(lines({ state: "current", findings: { DEN: [] } })).toMatchObject([{ status: "passes", year: 2028 }]);
  const found = lines({ state: "current", findings: { DEN: [gap("undecided", [2027, 2028]), gap("fail", [2028, 2029])] } });
  expect(found.map((l) => [l.status, l.text, l.year])).toEqual([
    ["undecided", "undecided 2027,2028", 2027],
    ["fail", "fail 2028,2029", 2028],
  ]);
  expect([2027, 2028, 2029, 2030].map((y) => flagFor(found, y))).toEqual(["undecided", "fail", "fail", undefined]);
});
