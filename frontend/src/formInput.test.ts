/** What a person can type into the form, and what the API is then asked. */
import { afterEach, describe, expect, test, vi } from "vitest";
import { analyzeTrade, getCashAndRights, getPicks, getTeamCap, getTeamRoster, getTeams, RejectedError } from "./api";
import { capToolsBody, EMPTY_CAP_TOOLS, fromSheet, isDay, MAX_EXCEPTIONS, parseAmount, typedNumber } from "./capTools";
import { lineKey, parsePlayerLines } from "./playerLines";
import { emptyTeam, teamBody } from "./teamDraft";

describe("amounts", () => {
  test.each([
    ["14.1", 14.1], ["$14.1", 14.1], [" 14.1 ", 14.1], ["0", 0], [".5", 0.5], ["1,234.5", 1234.5],
  ])("%s is read as %d", (text, amount) => {
    expect(parseAmount(text, "Cash")).toBe(amount);
    expect(typedNumber(text)).toBe(amount);
  });

  test.each(["ten", "1.2.3", "1.x", "-1", "Infinity", "NaN", "1m", "--1", "1/2"])("%s is refused, and the message names the field", (text) => {
    expect(() => parseAmount(text, "Cash")).toThrow("Cash: enter an amount in $M, such as 14.1.");
  });

  test("only the apron room may be negative", () => {
    expect(capToolsBody({ ...EMPTY_CAP_TOOLS, apronRoom: "-8.634" }, []).first_apron_room_mm).toBe(-8.634);
    expect(() => capToolsBody({ ...EMPTY_CAP_TOOLS, capRoom: "-1" }, [])).toThrow("Cap room");
  });

  // Known bug: every comma is dropped, so a decimal comma makes the amount ten times as large.
  // `fails` makes this test fail once the bug is fixed, so that the mark goes with it.
  test.fails.each(["1,5", "0,25"])("a decimal comma is refused or read as one: %s", (text) => {
    let read: number | null = null;
    try {
      read = parseAmount(text, "Cash");
    } catch {
      // Refusing it is right too.
    }
    expect([null, Number(text.replace(",", "."))]).toContain(read);
  });

  test("a blank figure is unknown, never $0", () => {
    const body = capToolsBody(EMPTY_CAP_TOOLS, []);
    expect(body).toEqual({ standard_players: null, first_apron_room_mm: null, hard_cap: null, cap_room_mm: null, exceptions: [] });
    expect(capToolsBody({ ...EMPTY_CAP_TOOLS, apronRoom: " ", capRoom: " ", rosterSize: " " }, [])).toEqual(body);
  });

  test("an exception without an amount is refused instead of counted as $0", () => {
    const row = { id: "a", kind: "trade_exception", amount: " ", prior_season: false };
    expect(() => capToolsBody({ ...EMPTY_CAP_TOOLS, exceptions: [row] }, [])).toThrow("Trade exception: enter the amount left.");
  });

  test.each(["22", "-1", "14.5", "1e1", "many", "٣"])("a roster size of %s is refused", (rosterSize) => {
    expect(() => capToolsBody({ ...EMPTY_CAP_TOOLS, rosterSize }, [])).toThrow("Roster size");
  });

  test("a hard cap needs the apron room", () => {
    expect(() => capToolsBody({ ...EMPTY_CAP_TOOLS, hardCap: "first" }, [])).toThrow("Enter the apron room");
  });

  test("cash of $0 is not sent, and cash in dollars is caught", () => {
    const cash = (amount: string) => teamBody({ ...emptyTeam(0, "OKC"), cash: { DEN: amount } }, ["DEN"], []).cash;
    expect(cash("0")).toEqual([]);
    expect(cash("1.1")).toEqual([{ amount_mm: 1.1, to: "DEN" }]);
    expect(() => cash("1100000")).toThrow("enter the amount in $M");
  });

  test("a sheet that does not cover the team fills in nothing, and no more exceptions than the API takes", () => {
    expect(fromSheet({ available: false, first_apron_room_mm: 5 })).toEqual(EMPTY_CAP_TOOLS);
    const exceptions = Array.from({ length: 12 }, () => ({ kind: "trade_exception", amount_mm: 1, prior_season: false, note: "" }));
    expect(fromSheet({ available: true, exceptions }).exceptions).toHaveLength(MAX_EXCEPTIONS);
  });
});

describe("dates", () => {
  test.each(["2026-12-26", "2028-02-29"])("%s is a day", (day) => expect(isDay(day)).toBe(true));
  test.each(["2026-02-29", "2026-13-01", "2026-1-1", "26/12/2026", "", " 2026-12-26", null, undefined, 20261226])("%s is not", (day) =>
    expect(isDay(day)).toBe(false),
  );
});

describe("typed players", () => {
  test("names, ids and teams, one a line", () => {
    const read = parsePlayerLines("Luka Dončić\r\n\n  ID: 42 \nJalen Williams | OKC\nNo Team|\n");
    expect(read.map(({ query, team, player_id }) => [query, team, player_id])).toEqual([
      ["Luka Dončić", null, null], ["", null, 42], ["Jalen Williams", "OKC", null], ["No Team", null, null],
    ]);
  });

  test.each(["", " \n \n", "\r\n"])("blank lines name no one", (text) => expect(parsePlayerLines(text)).toEqual([]));

  test("what is not an id or a team stays part of the name", () => {
    expect(parsePlayerLines("id: x\nA|B|C").map((p) => p.query)).toEqual(["id: x", "A|B|C"]);
  });

  test("a player keeps one key, so his destination is remembered", () => {
    expect(lineKey({ player_id: 0 })).toBe("id:0");
    expect(lineKey({ player_id: null, query: "A", team: "OKC" })).not.toBe(lineKey({ player_id: null, query: "A", team: null }));
  });

  test("a player sent to a team that has left the trade goes to one that is in it", () => {
    const draft = { ...emptyTeam(0, "OKC"), rosterIds: [1], to: { "id:1": "BOS" } };
    expect(teamBody(draft, ["DEN", "LAL"], []).players[0]!.to).toBe("DEN");
  });
});

describe("requests", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answerWith = (body: BodyInit | null, status = 200) => {
    const fetched = vi.fn(async (..._: [string, RequestInit?]) => new Response(body, { status }));
    vi.stubGlobal("fetch", fetched);
    return fetched;
  };

  test("a team name cannot add to the address", async () => {
    const fetched = answerWith("{}");
    const team = "A&league_year=1#x/../y";
    await Promise.all([getPicks(2027, team), getTeamCap(team, 2027), getCashAndRights(2027, team), getTeamRoster(team)]);
    for (const [address] of fetched.mock.calls) {
      const url = new URL(address, "http://test");
      expect(url.hash).toBe("");
      expect(url.searchParams.getAll("team")).toEqual([team]);
      expect(url.searchParams.getAll("league_year")).toEqual(address.includes("players") ? [] : ["2027"]);
    }
  });

  test.each([404, 500, 502])("an answer of %d is an error, never an empty list", async (status) => {
    answerWith('{"teams": []}', status);
    await expect(getTeams()).rejects.toThrow(String(status));
    await expect(analyzeTrade({})).rejects.not.toBeInstanceOf(RejectedError);
  });

  test.each<[string, number, string, string]>([
    ["the API's own words", 400, '{"detail":"OKC is in this trade twice."}', "OKC is in this trade twice."],
    ["the first field that is wrong", 422, '{"detail":[{"msg":"Input should be a valid date"}]}', "Input should be a valid date"],
    ["something readable for an empty list", 422, '{"detail":[]}', "The server could not read this trade."],
    ["something readable for no JSON", 400, "<html>", "The server could not read this trade."],
    ["something readable for null", 400, "null", "The server could not read this trade."],
  ])("a refused trade says %s", async (_, status, body, message) => {
    answerWith(body, status);
    const error = await analyzeTrade({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RejectedError);
    expect((error as Error).message).toBe(message);
  });

  test("an answer that is not JSON is an error", async () => {
    answerWith("<html>Sign in to the hotel's network</html>");
    await expect(analyzeTrade({})).rejects.toThrow();
  });
});
