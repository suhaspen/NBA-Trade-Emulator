import { describe, expect, test } from "vitest";
import { actionNames, addFix, planFix, removeFix, stillThere, type AppliedFix, type FixAction } from "./fixes";
import { emptyTeam, type TeamDraft } from "./teamDraft";

const OKC: TeamDraft = {
  ...emptyTeam(0, "OKC"),
  rosterIds: [1],
  minimumIds: [1],
  agreedIds: [1],
  pickIds: ["a"],
  to: { "id:1": "DEN", "pick:a": "BOS" },
};
const DEN = emptyTeam(1, "DEN");
const BOS = emptyTeam(2, "BOS");
const TEAMS = [OKC, DEN, BOS];

const PLAYERS: FixAction = {
  kind: "add_players",
  from: "OKC",
  to: "BOS",
  players: [
    { player_id: 2, player_name: "Isaiah Joe" },
    { player_id: 3, player_name: "Aaron Wiggins" },
  ],
};
const PICKS: FixAction = { kind: "add_picks", from: "OKC", to: "BOS", pick_ids: ["b", "c"] };

const plan = (action: FixAction, drafts = TEAMS) => planFix(drafts, action, 7, "what");
const add = (t: TeamDraft, fix: AppliedFix): TeamDraft => ({ ...t, ...addFix(t, fix) });
const remove = (t: TeamDraft, fix: AppliedFix): TeamDraft => ({ ...t, ...removeFix(t, fix) });

test("actionNames lists players, and names a pick only when it is alone and its label is known", () => {
  const label = (id: string) => (id === "b" ? "OKC 2028 1st" : undefined);
  expect(actionNames(PLAYERS, label)).toBe("Isaiah Joe and Aaron Wiggins");
  expect(actionNames({ ...PICKS, pick_ids: ["b"] }, label)).toBe("OKC 2028 1st");
  expect(actionNames({ ...PICKS, pick_ids: ["c"] }, label)).toBe("1 pick");
  expect(actionNames(PICKS, label)).toBe("2 picks");
});

describe("planFix", () => {
  test("holds what the action adds, and to which draft", () => {
    expect(plan(PLAYERS)).toEqual({ id: 7, draftId: 0, to: "BOS", players: [2, 3], picks: [], what: "what" });
    expect(plan(PICKS)).toEqual({ id: 7, draftId: 0, to: "BOS", players: [], picks: ["b", "c"], what: "what" });
  });

  test("is null when any of the assets is already sent", () => {
    expect(plan(PLAYERS, [{ ...OKC, rosterIds: [1, 3] }, DEN, BOS])).toBeNull();
    expect(plan(PICKS, [{ ...OKC, pickIds: ["c"] }, DEN, BOS])).toBeNull();
  });

  test("is null when either team is gone", () => {
    expect(plan(PLAYERS, [DEN, BOS])).toBeNull();
    expect(plan(PLAYERS, [OKC, DEN])).toBeNull();
  });
});

describe.each([
  ["players", PLAYERS],
  ["picks", PICKS],
])("a fix that adds %s", (_, action) => {
  const fix = plan(action)!;
  const added = add(OKC, fix);

  test("adds them after what is there, going to the team it names", () => {
    expect(added.rosterIds).toEqual([1, ...fix.players]);
    expect(added.pickIds).toEqual(["a", ...fix.picks]);
    const keys = action === PLAYERS ? ["id:2", "id:3"] : ["pick:b", "pick:c"];
    expect(added.to).toEqual({ ...OKC.to, [keys[0]!]: "BOS", [keys[1]!]: "BOS" });
  });

  test("leaves nothing behind when undone", () => {
    const marked = { ...added, minimumIds: [1, ...fix.players], agreedIds: [1, ...fix.players] };
    expect(remove(marked, fix)).toEqual(OKC);
  });

  test("leaves later changes alone when undone", () => {
    const later = (t: TeamDraft): TeamDraft => ({
      ...t,
      rosterIds: [...t.rosterIds.filter((id) => id !== 1), 9],
      agreedIds: [9],
      pickIds: [...t.pickIds, "z"],
      cash: { DEN: "1" },
      to: { ...t.to, "id:9": "DEN", "pick:a": "DEN", "pick:z": "BOS" },
    });
    expect(remove(later(added), fix)).toEqual(later(OKC));
  });
});

describe("stillThere", () => {
  const players = plan(PLAYERS)!;
  const picks = plan(PICKS)!;
  const added = add(add(OKC, players), picks);
  const there = (change: Partial<TeamDraft> = {}, others = [DEN, BOS]) =>
    [players, picks].map((fix) => stillThere([{ ...added, ...change }, ...others], fix));

  test("holds until something changes, whatever else is added", () => {
    expect(there()).toEqual([true, true]);
    expect(there({ rosterIds: [...added.rosterIds, 9] })).toEqual([true, true]);
  });

  test("is false once one of the assets is taken out or goes elsewhere", () => {
    expect(there({ rosterIds: [1, 2] })).toEqual([false, true]);
    expect(there({ pickIds: ["a", "b"] })).toEqual([true, false]);
    expect(there({ to: { ...added.to, "id:3": "DEN" } })).toEqual([false, true]);
    expect(there({ to: { ...added.to, "pick:b": "DEN" } })).toEqual([true, false]);
  });

  test("is false once either team is gone", () => {
    expect(there({}, [DEN])).toEqual([false, false]);
    expect(stillThere([DEN, BOS], players)).toBe(false);
  });
});
