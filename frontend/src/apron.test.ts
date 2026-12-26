import { expect, test } from "vitest";
import type { AnalysisResult } from "./api";
import { apronScale, apronShort, apronText, changeText, depth, freeTop, scaleText, type Apron } from "./apron";
import { teamResults } from "./results";

const APRONS = { first_apron_mm: 209.015, second_apron_mm: 221.686 };
const OKC: Apron = {
  before: 217.649, after: 248.205, bracket: "second_apron", assumed: false, chosen: false, hardCap: null, newHardCap: false,
};

test("says where a team starts and ends", () => {
  expect(apronText("OKC", OKC, [])).toBe("OKC's apron salary goes up $30.6M, from $217.6M to $248.2M, over the second apron.");
  expect(apronText("OKC", { ...OKC, after: 200, bracket: "below_first_apron" }, [])).toContain("goes down $17.6M");
  expect(apronText("OKC", { ...OKC, after: 217.649, bracket: "first_apron" }, [])).toBe(
    "OKC's apron salary stays at $217.6M, over the first apron.",
  );
  expect(apronShort(OKC)).toBe("Apron salary $248.2M, over the second apron");
});

test("names the missing salary and gives no amount after the trade", () => {
  const a: Apron = { ...OKC, after: null };
  expect(apronText("OKC", a, ["Alex Caruso"])).toBe(
    "OKC's apron salary starts at $217.6M. Where it ends is unknown, because there is no salary on file for Alex Caruso.",
  );
  expect(apronShort(a)).toBe("Apron salary unknown");
});

test("an assumed position is called one, without an amount", () => {
  const a: Apron = { ...OKC, before: null, after: null, bracket: "below_first_apron", assumed: true };
  expect(apronText("OKC", a, [])).toBe(
    "OKC's apron salary is unknown, because its room under the first apron is missing. The check assumes OKC is below the first apron.",
  );
  expect(apronShort(a)).toBe("Apron position assumed");
});

test("a tier set in the form is not passed off as where the amounts put the team", () => {
  const a: Apron = { ...OKC, bracket: "below_first_apron", chosen: true };
  expect(apronText("OKC", a, [])).toBe(
    "OKC's apron salary goes up $30.6M, from $217.6M to $248.2M. Checked as below the first apron, as set in the form.",
  );
  expect(apronShort(a)).toBe("Apron salary $248.2M");
});

test("tells an existing hard cap from one the trade sets", () => {
  expect(apronText("OKC", { ...OKC, hardCap: "first" }, [])).toContain("OKC is hard-capped at the first apron.");
  expect(apronText("OKC", { ...OKC, hardCap: "first", newHardCap: true }, [])).toContain(
    "This trade would hard-cap OKC at the first apron.",
  );
});

test("one scale holds every team, and stays put for the usual amounts", () => {
  const usual = apronScale(APRONS, [{ ...OKC, after: 230 }]);
  expect(apronScale(APRONS, [{ ...OKC, before: 190, after: 200 }])).toEqual(usual);
  const wide = apronScale(APRONS, [OKC, { ...OKC, before: 163.6, after: 290 }])!;
  for (const v of [163.6, 290, APRONS.first_apron_mm]) {
    expect(depth(wide, 30, v)).toBeGreaterThan(0);
    expect(depth(wide, 30, v)).toBeLessThan(30);
  }
  expect(depth(wide, 30, 290)).toBeLessThan(depth(wide, 30, 163.6));
});

test("there is no scale without published aprons, or with an answer that lacks them", () => {
  expect(apronScale({ first_apron_mm: null, second_apron_mm: null }, [OKC])).toBeNull();
  expect(apronScale({}, [OKC])).toBeNull();
});

test("both aprons and what they mean are there as text", () => {
  expect(scaleText(apronScale(APRONS, [OKC])!)).toBe(
    "The first apron is $209.0M and the second is $221.7M. A team below the first apron can match for more than it sends. " +
      "Over the first apron it can't match for more than it sends. Over the second apron it also can't combine salaries or send cash.",
  );
});

test("without published aprons the text still says how the team was checked", () => {
  const a: Apron = { ...OKC, before: null, after: null, chosen: true, hardCap: "second" };
  expect(apronText("OKC", a, [], false)).toBe(
    "Checked as over the second apron, as set in the form. OKC is hard-capped at the second apron.",
  );
});

test("labels move to the nearest free place inside the ladder", () => {
  expect(freeTop(5, 2, [], 30)).toBe(5);
  expect(freeTop(5, 2, [{ top: 4, height: 1.5 }], 30)).toBe(5.5);
  expect(freeTop(3, 2, [{ top: 4, height: 3 }], 30)).toBe(2);
  expect(freeTop(-1, 2, [{ top: 0, height: 1 }], 30)).toBe(1);
  expect(freeTop(40, 2, [], 30)).toBe(28);
});

test("a change too small to show is no change", () => {
  expect(changeText({ before: 200, after: 200.04 })).toBe("No change");
  expect(changeText({ before: 200, after: 191.1 })).toBe("−$8.9M");
});

test("reads the API's fields, and takes missing ones as unknown", () => {
  const data = (salary: object) =>
    ({
      teams: [{ key: "team_a", label: "OKC" }],
      profiles: [], salary, trade_value: { team_a_total: 0, team_a_net: 0 },
    }) as unknown as AnalysisResult;
  const [now] = teamResults(
    data({
      team_a_apron_before_mm: 200, team_a_apron_after_mm: 205, team_a_bracket: "below_first_apron",
      team_a_hard_cap_before: "second", team_a_hard_cap_after: "first",
    }),
  );
  expect(now!.apron).toMatchObject({ before: 200, after: 205, hardCap: "first", newHardCap: true, assumed: false });
  expect(teamResults(data({}))[0]!.apron).toMatchObject({ before: null, after: null, hardCap: null, newHardCap: false });
});
