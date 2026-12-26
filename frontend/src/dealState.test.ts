import { describe, expect, test } from "vitest";
import { EMPTY_FACE, nextFace, readForm, type Face, type Progress, type Verdict } from "./dealState";
import { emptyTeam, type TeamDraft } from "./teamDraft";

type Form = Parameters<typeof readForm>[1];

const OKC: TeamDraft = { ...emptyTeam(0, "OKC"), rosterIds: [1] };
const DEN = emptyTeam(1, "DEN");
const BAD: TeamDraft = { ...OKC, cash: { DEN: "1.x" } };
const BAD_AMOUNT = "Cash from OKC to DEN: enter an amount in $M, such as 14.1.";
const DATE = { kind: "incomplete", message: "Finish the trade date in Trade settings." };

const read = (drafts: TeamDraft[], form: Partial<Form> = {}) =>
  readForm(drafts, { leagueYear: 2027, tradeDate: "", dateUnfinished: false, types: [], waiting: [], ...form });

describe("readForm", () => {
  test("names the first thing in the way: no assets, then cap figures, then the date, then an amount", () => {
    const all = { waiting: ["OKC", "DEN"], dateUnfinished: true };
    expect(read([emptyTeam(0, "OKC"), DEN], all)).toEqual({ kind: "empty" });
    expect(read([BAD, DEN], all)).toEqual({ kind: "waiting", teams: ["OKC", "DEN"] });
    expect(read([BAD, DEN], { dateUnfinished: true })).toEqual(DATE);
    expect(read([BAD, DEN])).toEqual({ kind: "incomplete", message: BAD_AMOUNT });
    expect(read([OKC, DEN]).kind).toBe("ready");
  });

  test("blank lines and blank cash send nothing, and any one asset is something", () => {
    const blank: TeamDraft = { ...DEN, manualText: " \n", cash: { OKC: " " } };
    expect(read([emptyTeam(0, "OKC"), blank])).toEqual({ kind: "empty" });
    const some: Partial<TeamDraft>[] = [
      { rosterIds: [1] },
      { manualText: "Murray" },
      { pickIds: ["a"] },
      { rightsIds: ["a"] },
      { cash: { OKC: "1" } },
    ];
    for (const sends of some) {
      expect(read([emptyTeam(0, "OKC"), { ...DEN, ...sends }]).kind).toBe("ready");
    }
  });

  test("a year still being typed is not a date yet", () => {
    for (const tradeDate of ["0002-01-01", "0020-01-01", "0202-01-01"]) {
      expect(read([OKC, DEN], { tradeDate })).toEqual(DATE);
    }
    expect(read([OKC, DEN], { tradeDate: "2027-01-05" })).toMatchObject({
      kind: "ready",
      request: { trade_date: "2027-01-05" },
    });
  });

  test("part of a date is not the same as no date, which means today", () => {
    expect(read([OKC, DEN], { dateUnfinished: true })).toEqual(DATE);
    expect(read([OKC, DEN])).toMatchObject({ kind: "ready", request: { trade_date: null } });
  });

  test("an amount that cannot be right says which one", () => {
    expect(read([{ ...OKC, cash: { DEN: "1100000" } }, DEN])).toEqual({
      kind: "incomplete",
      message: "Cash from OKC to DEN: enter the amount in $M, such as 1.1.",
    });
    expect(read([{ ...OKC, capTools: { ...OKC.capTools, apronRoom: "-" } }, DEN])).toEqual({
      kind: "incomplete",
      message: "Apron room: enter an amount in $M, such as 14.1.",
    });
  });

  test("the request holds every team, in order", () => {
    expect(read([OKC, DEN, emptyTeam(2, "BOS")])).toMatchObject({
      kind: "ready",
      request: {
        league_year: 2027,
        team_a: { label: "OKC", players: [{ player_id: 1, to: "DEN" }] },
        team_b: { label: "DEN" },
        more_teams: [{ label: "BOS" }],
      },
    });
  });
});

describe("nextFace", () => {
  const verdict: Verdict = { status: "not_allowed", text: "Not allowed", detail: "Assumes" };
  const shown: Face = { ...verdict, muted: false, busy: false, canRetry: false };
  const line = { status: null, detail: "", muted: false, busy: false, canRetry: false };
  const failed: Face = { ...line, text: "The check failed", detail: "No answer", canRetry: true };
  const incomplete: Face = { ...line, text: "Not checked yet", detail: "Finish" };
  const waiting: Progress = { kind: "waiting", teams: ["OKC", "DEN"] };
  const checking: Progress = { kind: "checking" };

  test.each([false, true])("what is known shows at once, whatever came before (slow: %s)", (slow) => {
    for (const last of [EMPTY_FACE, shown, failed, incomplete]) {
      expect(nextFace(last, { kind: "empty" }, slow, null)).toEqual({ ...line, text: "Add a player to check the trade" });
      expect(nextFace(last, { kind: "settled" }, slow, verdict)).toEqual(shown);
      expect(nextFace(last, { kind: "incomplete", message: "Finish" }, slow, verdict)).toEqual(incomplete);
      expect(nextFace(last, { kind: "failed", message: "No answer" }, slow, verdict)).toEqual(failed);
    }
  });

  test.each([waiting, checking])("a quick $kind mutes a verdict and leaves any other line", (progress) => {
    const muted = { ...shown, muted: true };
    expect(nextFace(shown, progress, false, verdict)).toEqual(muted);
    expect(nextFace(muted, progress, false, verdict)).toEqual(muted);
    expect(nextFace(EMPTY_FACE, progress, false, null)).toEqual(EMPTY_FACE);
    expect(nextFace(incomplete, progress, false, null)).toEqual(incomplete);
    expect(nextFace(failed, progress, false, null)).toEqual({ ...failed, canRetry: false });
  });

  test("a slow wait names the teams", () => {
    for (const last of [EMPTY_FACE, shown, failed]) {
      expect(nextFace(last, waiting, true, verdict)).toEqual({ ...line, text: "Waiting for cap figures", detail: "OKC, DEN" });
    }
  });

  test("a slow check keeps a verdict, muted, and replaces any other line", () => {
    expect(nextFace(shown, checking, true, verdict)).toEqual({ ...shown, muted: true, busy: true });
    for (const last of [EMPTY_FACE, failed, incomplete]) {
      expect(nextFace(last, checking, true, null)).toEqual({ ...line, text: "Checking", busy: true });
    }
  });
});
