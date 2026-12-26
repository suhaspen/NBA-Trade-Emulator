import { expect, test } from "vitest";
import type { TeamCap } from "./api";
import { capToolsBody, dayText, editsTo, fromSheet, isDay, newId, parseAmount, putBack, sameFigure, sheetAmount, typedNumber } from "./capTools";
import { draftsFrom, type LinkedTrade } from "./share";

const ROW: TeamCap = {
  available: true,
  first_apron_room_mm: -8.634,
  hard_cap: null,
  cap_room_mm: null,
  standard_players: 15,
  exceptions: [
    { id: "dort", kind: "trade_exception", amount_mm: 17.722, prior_season: false, note: "", player: "Luguentz Dort", expires: "2027-07-19" },
    { id: "bi", kind: "bi_annual", amount_mm: 5.477, prior_season: false, note: "", expires: null },
  ],
};
const SHEET = fromSheet(ROW);

test("each exception goes to the API with its id and expiry date", () => {
  expect(capToolsBody(SHEET, []).exceptions).toEqual([
    { id: "dort", kind: "trade_exception", amount_mm: 17.722, prior_season: false, expires: "2027-07-19" },
    { id: "bi", kind: "bi_annual", amount_mm: 5.477, prior_season: false, expires: null },
  ]);
});

test("a figure counts as edited only when it means something else", () => {
  expect(editsTo({ ...SHEET, apronRoom: " -8.6340 " }, SHEET).count).toBe(0);
  expect(editsTo({ ...SHEET, capRoom: "0", hardCap: "first" }, SHEET).figures).toEqual(["hardCap", "capRoom"]);
  expect(sameFigure("", "0")).toBe(false);
  expect(sheetAmount("17.722", "17.7")).toBe("$17.722M");
  expect(sheetAmount("17.722", "12")).toBe("$17.7M");
});

test("a removed exception goes back to its place", () => {
  const added = { id: newId(SHEET.exceptions), kind: "room_exception", amount: "9", prior_season: false };
  const edited = { ...SHEET, exceptions: [SHEET.exceptions[1]!, added] };
  const { removed, added: extra, count } = editsTo(edited, SHEET);
  expect([removed.map((e) => e.id), extra, count]).toEqual([["dort"], [added], 2]);
  expect(putBack(edited, removed[0]!, SHEET).exceptions.map((e) => e.id)).toEqual(["dort", "bi", "added_1"]);
});

test("an old or hand-edited link still gives every exception its own id, and drops a date that is not one", () => {
  const side = (exceptions: object[]) => ({ label: "OKC", exceptions });
  const trade = {
    league_year: 2027,
    team_a: side([{ kind: "bi_annual", amount_mm: 5 }, { id: "x", kind: "bi_annual", amount_mm: 5, expires: "2027-02-31" }, { id: "x", kind: "bi_annual", amount_mm: 5 }]),
    team_b: { label: "DEN" },
  } as LinkedTrade;
  const rows = draftsFrom({ trade })[0]!.capTools.exceptions;
  expect(rows.map((e) => e.id)).toEqual(["link_0", "x", "link_2"]);
  expect(rows.map((e) => e.expires)).toEqual([null, null, null]);
});

test("dates read the way the API writes them", () => {
  expect(dayText("2027-02-05")).toBe("5 February 2027");
  expect([isDay("2027-02-05"), isDay("2027-02-31"), isDay("soon"), isDay(null)]).toEqual([true, false, false, false]);
});

test("the same exceptions without the cap sheet's ids, as in an old link, do not count as edited", () => {
  const old = { ...SHEET, exceptions: SHEET.exceptions.map((e, i) => ({ ...e, id: `link_${i}`, expires: null })) };
  expect(editsTo(old, SHEET).count).toBe(0);
  old.exceptions[0]!.amount = "3";
  expect(editsTo(old, SHEET).count).toBe(2);
});

test("a comma only groups thousands", () => {
  expect(typedNumber("$1,234.5")).toBe(1234.5);
  for (const text of ["1,5", "0,25", "0,250", "14,1", "1,2345"]) {
    expect(typedNumber(text)).toBeNull();
    expect(() => parseAmount(text, "Cash")).toThrow("Cash: enter an amount in $M");
  }
});
