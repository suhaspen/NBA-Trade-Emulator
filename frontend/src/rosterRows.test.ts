import { expect, test } from "vitest";
import type { RosterPlayer } from "./api";
import { rosterRows, rosterTags } from "./rosterRows";

let nextId = 1;
const player = (player_name: string, more: Partial<RosterPlayer> = {}): RosterPlayer => ({
  player_name,
  player_id: nextId++,
  team: "OKC",
  trade_value_score: 1,
  talent_score: 1,
  contract_value_score: 1,
  salary_mm: 10,
  ...more,
});

const NAMES = [
  "Nikola Jokić",
  "Kristaps Porziņģis",
  "Shai Gilgeous-Alexander",
  "De'Andre Hunter",
  "P.J. Washington",
  "Nikola Đurišić",
].map((name) => player(name));

test.each([
  ["jokic", ["Nikola Jokić"]],
  ["JOKIĆ", ["Nikola Jokić"]],
  ["porzingis", ["Kristaps Porziņģis"]],
  ["gilgeous alexander", ["Shai Gilgeous-Alexander"]],
  ["gilgeous-alexander", ["Shai Gilgeous-Alexander"]],
  ["alexander shai", ["Shai Gilgeous-Alexander"]],
  ["deandre", ["De'Andre Hunter"]],
  ["de’andre", ["De'Andre Hunter"]],
  ["pj", ["P.J. Washington"]],
  ["durisic", ["Nikola Đurišić"]],
  ["đuri", ["Nikola Đurišić"]],
  [" nikola ", ["Nikola Đurišić", "Nikola Jokić"]],
  ["nikola hunter", []],
])("searching for %j finds %j", (search, found) => {
  expect(rosterRows(NAMES, search, "name").map((p) => p.player_name)).toEqual(found);
});

test.each([
  ["salary", ["Cy", "Bo", "Di", "Al", "Ed"]],
  ["value", ["Ed", "Al", "Bo", "Di", "Cy"]],
  ["name", ["Al", "Bo", "Cy", "Di", "Ed"]],
] as const)("sorting by %s breaks ties by name, and an unknown salary is below $0", (sortBy, order) => {
  const players = [
    player("Ed", { salary_mm: null, trade_value_score: 9 }),
    player("Di", { salary_mm: 5, trade_value_score: 2 }),
    player("Al", { salary_mm: 0, trade_value_score: 3 }),
    player("Cy", { salary_mm: 30, trade_value_score: 1 }),
    player("Bo", { salary_mm: 5, trade_value_score: 2 }),
  ];
  expect(rosterRows(players, "", sortBy).map((p) => p.player_name)).toEqual(order);
});

test("a player without a number cannot be sent, so he has no row", () => {
  expect(rosterRows([player("Al", { player_id: undefined })], "", "name")).toEqual([]);
});

test.each<[Partial<RosterPlayer>, ReturnType<typeof rosterTags>]>([
  [{}, []],
  [{ can_veto: true }, [{ text: "Can veto", kind: "limit" }]],
  [{ no_trade_before: "2027-01-06" }, [{ text: "No trade before Jan 6, 2027", kind: "limit" }]],
  [{ salary_mm: null }, [{ text: "Salary not on file", kind: "limit" }]],
  [{ salary_mm: null, two_way: true }, [{ text: "Two-way", kind: "note" }]],
  [{ one_year_minimum: true }, [{ text: "Minimum", kind: "note" }]],
  [{ stats_season: "2025-26" }, [{ text: "2025-26 stats", kind: "note" }]],
])("%j is tagged %j", (more, tags) => {
  expect(rosterTags(player("Al", more))).toEqual(tags);
});
