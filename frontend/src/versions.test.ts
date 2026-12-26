import { beforeEach, expect, test, vi } from "vitest";
import type { AnalysisResult } from "./api";
import { readShareHash, type TradeRequest } from "./share";
import { emptyTeam, teamBody } from "./teamDraft";
import { answerFrom, compare, versionScale, versionStore, type Answer } from "./versions";

const APRONS = { first_apron_mm: 209.015, second_apron_mm: 221.686 };

type Side = TradeRequest["team_a"];
const side = (label: string, other: string, id: number, change: Partial<Side> = {}): Side => ({
  ...teamBody({ ...emptyTeam(0, label), rosterIds: [id] }, [other], []),
  first_apron_room_mm: 5,
  ...change,
});
const request = (date: string | null = "2027-01-05", okc: Partial<Side> = {}): TradeRequest => ({
  league_year: 2027,
  trade_date: date,
  team_a: side("OKC", "DEN", 11, okc),
  team_b: side("DEN", "OKC", 12),
  more_teams: [],
});

/** OKC sends $20.0M and gets $12.5M, unless `salary` says otherwise. */
function result({ date = "2027-01-05", other = "DEN", known = true, paid = 12.5, salary = {} as object } = {}): AnalysisResult {
  const player = { asset_type: "player", trade_value_score: 71.23, pts: 98.7 };
  return {
    teams: [
      { key: "team_a", label: "OKC" },
      { key: "team_b", label: other },
    ],
    profiles: [
      { ...player, player_name: "Sent Player", side: "OKC", to: other, salary_mm: 20, salary_known: true },
      { ...player, player_name: "Got Player", side: other, to: "OKC", salary_mm: known ? paid : null, salary_known: known },
    ],
    salary: {
      ...APRONS,
      team_a_ok: true, team_a_outgoing_mm: 20, team_a_incoming_mm: known ? 12.5 : 0,
      team_a_apron_before_mm: 200, team_a_apron_after_mm: known ? 192.5 : null,
      team_b_ok: true, team_b_outgoing_mm: known ? 12.5 : 0, team_b_incoming_mm: 20,
      team_b_apron_before_mm: 190, team_b_apron_after_mm: known ? 197.5 : null,
      ...salary,
    },
    trade_rules: { status: "allowed", trade_date: date, general: [], team_a: [], team_b: [] },
    trade_value: { team_a_total: 5, team_a_net: 3.2, team_b_total: 8, team_b_net: -3.2 },
    verdict: {},
  } as unknown as AnalysisResult;
}

let stored: string | null;
let full: boolean;
const setItem = vi.fn((_: string, text: string) => {
  if (full) throw new DOMException("Full", "QuotaExceededError");
  stored = text;
});
const storage = { getItem: () => stored, setItem } as unknown as Storage;
const newStore = () => versionStore(() => storage);

beforeEach(() => {
  stored = null;
  full = false;
  setItem.mockClear();
});

async function reloaded() {
  const store = newStore();
  await store.load();
  return store.get();
}

async function storeWith(count: number) {
  const store = newStore();
  for (let day = 1; day <= count; day++) await store.save(request(`2027-01-0${day}`), result({ date: `2027-01-0${day}` }));
  return store;
}
const numbers = (state: { versions: Array<{ number: number }> }) => state.versions.map((v) => v.number);

test("a saved version is the same after a reload, and its link opens the trade", async () => {
  const store = newStore();
  const version = (await store.save(request(null), result()))!;
  expect(version).toMatchObject({ number: 1, answer: answerFrom(request(), result()) });
  expect(await reloaded()).toEqual({ versions: [version], blocked: false, damaged: 0 });

  const [item] = JSON.parse(stored!);
  expect(item.link).toMatch(/^#trade=1\./);
  const shared = await readShareHash(item.link);
  expect(shared).toEqual({ trade: version.trade, seen: version.seen });
  expect(shared!.trade).toMatchObject({ league_year: 2027, trade_date: "2027-01-05", team_a: { players: [{ player_id: 11, to: "DEN" }] } });
});

test("there is room for four, and a freed number is used again", async () => {
  const store = await storeWith(4);
  const before = store.get();
  const text = stored;
  expect(await store.save(request("2027-02-01"), result({ date: "2027-02-01" }))).toBeNull();
  expect(store.get()).toBe(before);
  expect(stored).toBe(text);

  store.remove(2);
  expect(numbers(store.get())).toEqual([1, 3, 4]);
  expect((await store.save(request("2027-02-01"), result({ date: "2027-02-01" })))!.number).toBe(2);
  expect(numbers(await reloaded())).toEqual([1, 2, 3, 4]);
});

test("an update keeps the number and place, even when all four are taken", async () => {
  const store = await storeWith(4);
  const before = store.get().versions;
  const updated = await store.save(request("2027-02-01"), result({ date: "2027-02-01" }), 2);
  expect(updated).toMatchObject({ number: 2, trade: { trade_date: "2027-02-01" } });
  expect(store.get().versions).toEqual([before[0], updated, before[2], before[3]]);
  expect(await reloaded()).toEqual(store.get());
});

test("a removed version can be put back, but not over one that took its number", async () => {
  const store = await storeWith(3);
  const before = store.get().versions;
  store.remove(2);
  store.restore(before[1]!);
  expect(store.get().versions).toEqual(before);
  expect((await reloaded()).versions).toEqual(before);

  store.remove(2);
  const taken = await store.save(request("2027-02-01"), result({ date: "2027-02-01" }));
  store.restore(before[1]!);
  expect(store.get().versions).toEqual([before[0], taken, before[2]]);
});

test("with storage blocked, versions work in memory until a write succeeds", async () => {
  let allowed = false;
  const store = versionStore(() => {
    if (!allowed) throw new DOMException("Denied", "SecurityError");
    return storage;
  });
  await store.load();
  expect(store.get()).toEqual({ versions: [], blocked: true, damaged: 0 });
  await store.save(request(), result());
  expect(store.get()).toMatchObject({ versions: [{ number: 1 }], blocked: true });

  allowed = true;
  await store.save(request("2027-01-06"), result({ date: "2027-01-06" }));
  expect(store.get().blocked).toBe(false);
  expect(await reloaded()).toEqual(store.get());
});

test("with storage full, versions work in memory until a write succeeds", async () => {
  const store = newStore();
  full = true;
  await store.save(request(), result());
  await store.save(request("2027-01-06"), result({ date: "2027-01-06" }));
  expect(numbers(store.get())).toEqual([1, 2]);
  expect(store.get().blocked).toBe(true);
  expect(stored).toBeNull();

  full = false;
  store.remove(1);
  expect(store.get().blocked).toBe(false);
  expect(numbers(await reloaded())).toEqual([2]);
});

test.each(["{not json", "null", "{}", '"text"'])("stored text that is not a list counts as one damaged version: %s", async (text) => {
  stored = text;
  expect(await reloaded()).toEqual({ versions: [], blocked: false, damaged: 1 });
});

test("damaged versions are counted and the good ones kept", async () => {
  const good = (await storeWith(2)).get().versions;
  const [first, second] = JSON.parse(stored!);
  const { answer } = first;
  const damaged = [
    null,
    { ...first, number: 5 },
    { ...first, number: 3, link: first.link.slice(0, -20) },
    { ...first, number: 3, link: "#top" },
    { ...first, number: 3, answer: undefined },
    { ...first, number: 3, answer: { ...answer, status: "toString" } },
    { ...first, number: 3, answer: { ...answer, teams: [{ ...answer.teams[0], apron: null }] } },
  ];
  for (const item of damaged) {
    stored = JSON.stringify([first, item, second]);
    expect(await reloaded(), JSON.stringify(item)).toEqual({ versions: good, blocked: false, damaged: 1 });
  }
  stored = JSON.stringify([...damaged, second, first]);
  expect(await reloaded()).toEqual({ versions: good, blocked: false, damaged: damaged.length });
});

const cells = (answers: Answer[], team: string, name: string) =>
  compare(answers).find((g) => g.team === team)!.rows.find((r) => r.name === name)!;

test("a missing salary is unknown for both teams, never an amount", () => {
  const answer = answerFrom(request(), result({ known: false }));
  for (const team of ["OKC", "DEN"]) {
    expect(cells([answer], team, "Salary change").cells).toEqual(["Unknown"]);
    expect(cells([answer], team, "Apron position").cells).toEqual(["Apron salary unknown"]);
  }
  expect(JSON.stringify(compare([answer]))).not.toMatch(/\$0(\.0)?M|No change/);
});

test("a missing salary is unknown even when the known salaries are equal", () => {
  const equal = result({ known: false, salary: { team_a_outgoing_mm: 0, team_a_incoming_mm: 0 } });
  expect(cells([answerFrom(request(), equal)], "OKC", "Salary change").cells).toEqual(["Unknown"]);
});

test("an assumed apron position is called one", () => {
  const salary = { team_a_tier_assumed: true, team_a_apron_before_mm: null, team_a_apron_after_mm: null };
  const answer = answerFrom(request(null, { first_apron_room_mm: null }), result({ salary }));
  expect(answer.assumed).toEqual(["OKC"]);
  expect(cells([answer], "OKC", "Apron position").cells).toEqual(["Apron position assumed"]);
  expect(answerFrom(request(), result()).assumed).toEqual([]);
});

test("a row differs only when its texts do", () => {
  const base = answerFrom(request(), result());
  // Too small a change to show.
  const close = answerFrom(request(), result({ paid: 12.51 }));
  expect(compare([base, close]).flatMap((g) => g.rows).filter((r) => r.differs)).toEqual([]);

  const more = answerFrom(request(), result({ paid: 14 }));
  expect(cells([base, more], "OKC", "Salary change")).toEqual({ name: "Salary change", cells: ["−$7.5M", "−$6.0M"], differs: true });
  expect(cells([base, more], "OKC", "Gets")).toEqual({ name: "Gets", cells: ["Got Player", "Got Player"], differs: false });
  expect(cells([base, more], "OKC", "Trade value")).toEqual({ name: "Trade value", cells: ["+3.2", "+3.2"], differs: false });
});

test("salary change is what players are paid, not the average that a new extension is matched at", () => {
  const extended = answerFrom(request(), result({ salary: { team_a_incoming_mm: 37.3 } }));
  expect(cells([extended], "OKC", "Salary change").cells).toEqual(["−$7.5M"]);
});

test("a team that is not in every version says so", () => {
  const answers = [answerFrom(request(), result()), answerFrom(request(), result({ other: "BOS" }))];
  expect(compare(answers).map((g) => g.team)).toEqual(["OKC", "DEN", "BOS"]);
  for (const row of compare(answers)[1]!.rows) {
    expect(row.cells[0]).not.toBe("Not in this trade");
    expect(row).toMatchObject({ cells: [row.cells[0], "Not in this trade"], differs: true });
  }
});

test("what is stored holds no player statistics", async () => {
  await storeWith(1);
  const [item] = JSON.parse(stored!);
  const everything = JSON.stringify([item, await readShareHash(item.link)]);
  expect(everything).toContain("Got Player");
  for (const stat of ["pts", "98.7", "trade_value_score", "71.23"]) expect(everything).not.toContain(stat);
});

test("versions of one season share a scale, and there is none without published aprons", () => {
  const usual = answerFrom(request(), result());
  const high = answerFrom(request(), result({ salary: { team_a_apron_after_mm: 290 } }));
  const nextSeason = answerFrom(request(), result({ salary: { first_apron_mm: 220, second_apron_mm: 233, team_a_apron_after_mm: 400 } }));
  const unpublished = answerFrom(request(), result({ salary: { first_apron_mm: null, second_apron_mm: null } }));
  const all = [usual, high, nextSeason, unpublished];

  const scale = versionScale(all, usual)!;
  expect(versionScale(all, high)).toEqual(scale);
  expect(scale.first).toBe(APRONS.first_apron_mm);
  expect(scale.high).toBeGreaterThan(290);
  expect(scale.high).toBeLessThan(400);
  expect(versionScale(all, nextSeason)).toMatchObject({ first: 220, second: 233 });
  expect(versionScale(all, unpublished)).toBeNull();
});

test("reading storage again keeps versions the browser refused to store", async () => {
  const store = versionStore(() => ({ getItem: () => null, setItem: () => { throw new Error("Full"); } }) as unknown as Storage);
  await store.save(request(), result());
  await store.load();
  expect(store.get()).toMatchObject({ versions: [{ number: 1 }], blocked: true });
});

test("a trade value that rounds to zero has no sign", () => {
  const even = result();
  Object.assign(even.trade_value, { team_a_net: -0.04, team_b_net: 0.04 });
  const values = compare([answerFrom(request(), even)]).map(({ rows }) => rows.find((r) => r.name === "Trade value")!.cells[0]);
  expect(values).toEqual(["0.0", "0.0"]);
});
