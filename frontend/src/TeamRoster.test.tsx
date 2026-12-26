// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RosterPlayer } from "./api";
import { emptyTeam, type ChangeTeam, type TeamDraft } from "./teamDraft";
import { ManualPlayers, TeamRoster, useRoster } from "./TeamRoster";

const player = (player_id: number, player_name: string, more: Partial<RosterPlayer>): RosterPlayer => ({
  player_id,
  player_name,
  team: "OKC",
  trade_value_score: 1,
  talent_score: 1,
  contract_value_score: 1,
  salary_mm: 10,
  ...more,
});

// In the order the board shows them: by salary, then by name.
const PLAYERS = [
  player(1, "Star", { salary_mm: 40, can_veto: true }),
  player(2, "Starter", { salary_mm: 20 }),
  player(3, "Four", { salary_mm: 4 }),
  player(4, "Reserve", { salary_mm: 3.9 }),
  player(5, "Veteran", { salary_mm: 2.5, one_year_minimum: true }),
  player(6, "Mystery", { salary_mm: null }),
  player(7, "Prospect", { salary_mm: null, two_way: true }),
];
const COLORS = { OKC: "#007ac1", DEN: "#0e2240", LAL: "#552583" };
const VETO = "has agreed to this trade";
const MINIMUM = "is on a two-year minimum contract";

let page: HTMLElement;
let root: Root;
let draft: TeamDraft;
let change: ChangeTeam;
let loadRoster: () => Promise<Response>;

function Board({ start, others }: { start: Partial<TeamDraft>; others: string[] }) {
  const [value, setValue] = useState<TeamDraft>({ ...emptyTeam(0, "OKC"), ...start });
  draft = value;
  change = (next) => setValue((t) => ({ ...t, ...(typeof next === "function" ? next(t) : next) }));
  const roster = useRoster("OKC", change);
  return (
    <>
      <TeamRoster value={value} onChange={change} roster={roster} others={others} colors={COLORS} />
      <ManualPlayers value={value} onChange={change} />
    </>
  );
}

async function open(others: string[], start: Partial<TeamDraft> = {}) {
  await act(async () => root.render(<Board start={start} others={others} />));
  await vi.waitFor(() => act(async () => expect(page.textContent).not.toContain("Loading roster")));
}

beforeEach(() => {
  loadRoster = async () => Response.json({ players: PLAYERS });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", () => loadRoster());
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  // Frames never come, so a travelling name stays where a test can see it.
  vi.stubGlobal("requestAnimationFrame", () => 0);
  Element.prototype.getAnimations = () => [];
  Element.prototype.animate = () => ({ cancel() {} }) as unknown as Animation;
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function button(name: string): HTMLButtonElement {
  const found = [...page.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}
/** A click with the keyboard has detail 0, and one with a pointer has 1 or more. */
const click = (el: HTMLElement, detail = 0) =>
  act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })));

const rows = () => [...page.querySelectorAll<HTMLElement>('[aria-label="OKC players"] > li')];
const row = (name: string) => rows().find((li) => li.querySelector("span.font-semibold")!.textContent === name)!;
const order = () => rows().map((li) => PLAYERS.find((p) => row(p.player_name) === li)!.player_name);

const menu = () => page.querySelector<HTMLElement>('[role="menu"]');
const items = () => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const focused = () => items().indexOf(document.activeElement as HTMLElement);
/** Presses a key where the focus is, and returns whether the browser still acts on it. */
async function press(key: string): Promise<boolean> {
  let goesOn = true;
  await act(async () => {
    goesOn = document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  return goesOn;
}

test("with two teams one click sends a player, who keeps his place and says where he goes", async () => {
  await open(["DEN"]);
  const before = order();
  expect(before).toEqual(["Star", "Starter", "Four", "Reserve", "Veteran", "Mystery", "Prospect"]);
  expect(page.textContent).not.toContain("Going to");

  await click(button("Send to DEN: Starter"));
  expect(menu()).toBeNull();
  expect(draft).toMatchObject({ rosterIds: [2], to: { "id:2": "DEN" } });
  expect(order()).toEqual(before);
  expect(rows().filter((li) => li.textContent!.includes("Going to"))).toEqual([row("Starter")]);
  expect(row("Starter").textContent).toContain("Going to DEN");
});

test("with three teams a menu asks where to, and focus stays on the button that then undoes it", async () => {
  await open(["DEN", "LAL"]);
  const send = button("Send: Starter");
  expect(send.getAttribute("aria-expanded")).toBe("false");
  await click(send);
  expect(send.getAttribute("aria-expanded")).toBe("true");
  expect(menu()!.getAttribute("aria-label")).toBe("Send Starter to");
  expect(items().map((item) => item.textContent!.slice(0, 3))).toEqual(["DEN", "LAL"]);
  expect(draft.rosterIds).toEqual([]);

  await click(items()[1]!);
  expect(menu()).toBeNull();
  expect(draft).toMatchObject({ rosterIds: [2], to: { "id:2": "LAL" } });
  expect(row("Starter").textContent).toContain("Going to LAL");
  expect(document.activeElement).toBe(send);
  expect(send.textContent).toBe("Undo: Starter");
});

test("the arrow keys, Home and End move through the menu, and the arrows wrap", async () => {
  await open(["DEN", "LAL", "BOS"]);
  await click(button("Send: Starter"));
  expect(focused()).toBe(0);
  for (const [key, at] of [["ArrowUp", 2], ["ArrowDown", 0], ["ArrowDown", 1], ["End", 2], ["Home", 0]] as const) {
    expect(await press(key)).toBe(false);
    expect(focused(), key).toBe(at);
  }
});

test.each([
  ["Escape", false],
  ["Tab", true],
])("%s closes the menu, sends no one and returns focus to the button", async (key, goesOn) => {
  await open(["DEN", "LAL"]);
  const send = button("Send: Starter");
  await click(send);
  // Tab must still move on, from the button.
  expect(await press(key)).toBe(goesOn);
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(send);
  expect(draft.rosterIds).toEqual([]);
});

test("undo forgets the player's destination and consent, but not his contract", async () => {
  await open(["DEN", "LAL"], {
    rosterIds: [1, 4],
    agreedIds: [1, 4],
    minimumIds: [1, 4],
    to: { "id:1": "LAL", "id:4": "LAL" },
  });
  await click(button("Undo: Reserve"));
  expect(draft).toMatchObject({ rosterIds: [1], agreedIds: [1], minimumIds: [1, 4] });
  expect(draft.to).toEqual({ "id:1": "LAL" });
  expect(row("Reserve").textContent).not.toContain("Going to");
});

test("only a sent player is asked about, and only what applies to him", async () => {
  await open(["DEN"]);
  expect(page.textContent).not.toContain(VETO);
  expect(page.textContent).not.toContain(MINIMUM);

  for (const p of PLAYERS) await click(button(`Send to DEN: ${p.player_name}`));
  const asked = (question: string) => order().filter((name) => row(name).textContent!.includes(question));
  expect(asked(VETO)).toEqual(["Star"]);
  expect(asked(MINIMUM)).toEqual(["Reserve"]);

  await click(row("Star").querySelector("input")!);
  await click(row("Reserve").querySelector("input")!);
  expect(draft).toMatchObject({ agreedIds: [1], minimumIds: [4] });
});

test("a missing salary is unknown and a two-way contract has no cap hit, never $0", async () => {
  await open(["DEN"]);
  expect(row("Mystery").textContent).toContain("Salary unknown");
  expect(row("Prospect").textContent).toContain("Salary no cap hit");
  expect(row("Starter").textContent).toContain("Salary $20.0M");
  expect(page.textContent).not.toContain("$0");
});

test("a roster that did not load keeps the players sent, and loading it again shows them", async () => {
  loadRoster = () => Promise.reject(new TypeError("Failed to fetch"));
  await open(["DEN"], { rosterIds: [2] });
  expect(page.textContent).toContain("The OKC roster did not load.");
  expect(draft).toMatchObject({ rosterIds: [2], manualText: "" });

  loadRoster = async () => Response.json({ players: PLAYERS });
  await click(button("Load OKC roster"));
  await vi.waitFor(() => act(async () => expect(rows()).toHaveLength(PLAYERS.length)));
  expect(draft).toMatchObject({ rosterIds: [2], manualText: "" });
  expect(row("Starter").textContent).toContain("Going to DEN");
});

test("the box for typed names is closed until it has some, and clearing them leaves it open", async () => {
  await open(["DEN"]);
  const box = page.querySelector("details")!;
  expect(box.querySelector("summary")!.textContent).toBe("Can't find a player? OKC");
  expect(box.open).toBe(false);
  await act(async () => change({ manualText: "James|LAL" }));
  expect(box.open).toBe(true);
  await act(async () => change({ manualText: "" }));
  expect(box.open).toBe(true);
});

test("the box for typed names is open from the start when the trade has some", async () => {
  await open(["DEN"], { manualText: "James|LAL" });
  expect(page.querySelector("details")!.open).toBe(true);
});

test.each([
  ["keyboard", 0, []],
  ["pointer", 1, ["Starter"]],
])("a name sent with the %s travels only if a pointer sent it", async (_, detail, names) => {
  const travelling = () => [...document.querySelectorAll("[data-travelling]")].map((el) => el.textContent);
  await open(["DEN"]);
  await click(button("Send to DEN: Starter"), detail);
  expect(draft.rosterIds).toEqual([2]);
  expect(travelling()).toEqual(names);
});
