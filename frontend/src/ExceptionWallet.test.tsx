// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ExceptionState, ExceptionType, SalaryRule, TeamCap } from "./api";
import { ExceptionWallet, useCapFigures, type WalletCheck } from "./ExceptionWallet";
import { emptyTeam, type TeamDraft } from "./teamDraft";

const YEAR = 2027;
const ROW: TeamCap = {
  available: true,
  first_apron_room_mm: -8.634,
  hard_cap: "second",
  cap_room_mm: null,
  standard_players: 15,
  as_of: "2026-12-24",
  credit: { name: "jjnba.com", url: "https://jjnba.com/", license: "CC BY 4.0" },
  exceptions: [
    { id: "dort", kind: "trade_exception", amount_mm: 17.722, prior_season: false, note: "", player: "Luguentz Dort", expires: "2027-07-19" },
    { id: "dieng", kind: "trade_exception", amount_mm: 2.45, prior_season: true, note: "", player: "Ousmane Dieng", expires: "2027-02-04" },
    { id: "bi", kind: "bi_annual", amount_mm: 5.477, prior_season: false, note: "", expires: null },
  ],
};
const TYPES: ExceptionType[] = [
  { id: "trade_exception", label: "Existing trade exception", rule: "", season_amounts_mm: {} },
  { id: "bi_annual", label: "Bi-annual exception", rule: "", season_amounts_mm: { "2027": 5.477 } },
];

let sheet: () => Promise<TeamCap>;
let page: HTMLElement;
let root: Root;
let draft: TeamDraft;

function Host({ start, check }: { start: TeamDraft; check?: WalletCheck }) {
  const [value, setValue] = useState(start);
  draft = value;
  const change = (c: Partial<TeamDraft> | ((t: TeamDraft) => Partial<TeamDraft>)) =>
    setValue((t) => ({ ...t, ...(typeof c === "function" ? c(t) : c) }));
  useCapFigures(value, YEAR, change);
  return <ExceptionWallet value={value} onChange={change} types={TYPES} leagueYear={YEAR} color="#000" check={check} />;
}

const show = (check?: WalletCheck, start = emptyTeam(0, "OKC")) => act(async () => root.render(<Host start={start} check={check} />));
const text = () => page.textContent!;
const items = () => [...page.querySelectorAll("li")].map((li) => li.textContent!);
const click = (name: string) =>
  act(async () => {
    const found = [...page.querySelectorAll("button")].find((b) => b.textContent === name);
    if (!found) throw new Error(`No button "${name}"`);
    found.click();
  });
const input = (label: string) => page.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  Element.prototype.getAnimations = () => [];
  Element.prototype.animate = () => ({ cancel() {} }) as unknown as Animation;
  sheet = async () => ROW;
  vi.stubGlobal("fetch", () => sheet().then((row) => Response.json(row)));
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

test("each exception says what is left, where it came from and when it expires, and claims no state before a check", async () => {
  await show();
  expect(items()).toEqual([
    "$17.7MleftFrom trading Luguentz DortTrade exception. Expires 19 July 2027.",
    "$2.5MleftFrom trading Ousmane DiengTrade exception, made in an earlier season. Expires 4 February 2027.",
    "$5.5MleftBi-annual exceptionFor 2026-27, $5.5M in full. Expiry date unknown.",
  ]);
  expect(text()).toContain("Which of these OKC can use depends on the trade.");
  expect(text()).toContain("as of 2026-12-24");
});

test("the states and their reasons are the API's", async () => {
  const states = (...s: Array<[ExceptionState["state"], string | null]>): ExceptionState[] =>
    s.map(([state, reason], i) => ({ id: ROW.exceptions![i]!.id!, kind: "", state, reason }));
  const rules = [{ exception_id: "dort", players: ["Kris Dunn"], salary_mm: 5.4 } as SalaryRule];
  const check = { rules, assumed: false, muted: false };
  await show({ ...check, states: states(["used", null], ["available", null], ["blocked", "Not available over the first apron."]) });
  expect(items()[0]).toContain("Used here. Takes on Kris Dunn, $5.4M.");
  expect(items()[1]).toMatch(/Available$/);
  expect(items()[2]).toContain("Blocked. Not available over the first apron.");

  await show({ ...check, states: states([null, "Not decided, because a salary is not on file."]), assumed: true });
  expect(items()[0]).toContain("Not decided");
  expect(items()[0]).not.toMatch(/Used|Available|Blocked/);
  expect(text()).toContain("Assumes OKC stays below the first apron.");
  expect(items()[1]).not.toMatch(/Used|Available|Blocked/);
});

test("an edited figure is marked and can be reset alone or with all the others", async () => {
  await show();
  await type(input("Luguentz Dort trade exception, amount left ($M)"), "12");
  expect(items()[0]).toContain("$12.0M");
  expect(items()[0]).toContain("Edited, cap sheet says $17.7M");
  await click("Reset Luguentz Dort trade exception");
  expect(text()).not.toContain("Edited");
  expect(document.activeElement).toBe(input("Luguentz Dort trade exception, amount left ($M)"));

  await click("Remove Ousmane Dieng trade exception");
  expect(items()).toHaveLength(2);
  expect(text()).toContain("Removed: Ousmane Dieng trade exception, $2.5M");
  await click("Put back Ousmane Dieng trade exception, $2.5M");
  expect(draft.capTools.exceptions.map((e) => e.id)).toEqual(["dort", "dieng", "bi"]);

  await type(page.querySelector<HTMLInputElement>("#apron-room-OKC")!, "3");
  await click("Remove Bi-annual exception");
  expect(text()).toContain("cap sheet says $8.6M over");
  expect(text()).toContain("2 figures differ from the cap sheet.");
  await click("Reset OKC to the cap sheet");
  expect(draft.capTools.apronRoom).toBe("-8.634");
  expect(items()).toHaveLength(3);
  expect(text()).not.toContain("differ");
});

test("figures that are not in are unknown, never none or $0", async () => {
  sheet = async () => ({ available: false });
  await show();
  expect(text()).toContain("The cap sheet does not cover OKC this season.");
  expect(text()).toContain("First apronUnknownHard capUnknownCap roomUnknownStandard contractsUnknown");
  expect(text()).not.toContain("$0");

  await act(async () => root.unmount());
  root = createRoot(page);
  sheet = () => new Promise(() => {});
  await show();
  expect(text()).toContain("Loading OKC's cap figures…");
  expect(text()).not.toMatch(/None entered|lists none|Unknown/);
});

test("a shared link keeps its own figures and shows where the cap sheet differs", async () => {
  const start = emptyTeam(0, "OKC");
  const exceptions = [{ id: "dort", kind: "trade_exception", amount: "10", prior_season: false, expires: "2027-07-19" }];
  await show(undefined, { ...start, capTools: { ...start.capTools, apronRoom: "-8.634", hardCap: "second", rosterSize: "15", exceptions, fromLink: YEAR } });
  expect(items()).toEqual([
    "$10.0MleftFrom trading Luguentz DortTrade exception. Expires 19 July 2027.From the link, cap sheet says $17.7M",
  ]);
  expect(text()).toContain("Not in the link: Bi-annual exception");
  await click("Reset OKC to the cap sheet");
  expect(items()).toHaveLength(3);
  expect(text()).not.toContain("shared link");
});
