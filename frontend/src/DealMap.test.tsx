// @vitest-environment jsdom
import { act, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DealAsset } from "./dealAssets";
import { DealMap } from "./DealMap";
import { mapAssets, mapLines } from "./mapAssets";
import { emptyTeam, teamBody, type TeamDraft } from "./teamDraft";

const LABELS = ["OKC", "DEN", "MIA", "LAL"];
/** OKC sends DEN a player, a pick and cash. The names come with where each one went before the last change. */
const start = () => {
  const [okc, ...rest] = LABELS.map((label, i) => emptyTeam(i, label));
  return [{ ...okc!, rosterIds: [1], pickIds: ["p"], to: { "id:1": "DEN", "pick:p": "DEN" }, cash: { DEN: "1.10" } }, ...rest];
};
const sent: Record<number, DealAsset[]> = {
  0: [{ key: "pick:p", name: "OKC 2031 1st", to: "DEN" }, { key: "id:1", name: "Alex Caruso", to: "DEN" }],
};

let page: HTMLElement;
let root: Root;
let drafts: TeamDraft[];
let setDrafts: (change: (all: TeamDraft[]) => TeamDraft[]) => void;

function Form({ from }: { from: TeamDraft[] }) {
  const [value, setValue] = useState(from);
  const [selected, setSelected] = useState<string | null>(null);
  drafts = value;
  setDrafts = setValue;
  return (
    <DealMap
      drafts={value}
      sent={sent}
      colors={{}}
      selected={selected}
      onSelect={setSelected}
      change={(id, c) => setValue((all) => all.map((d) => (d.id === id ? { ...d, ...(typeof c === "function" ? c(d) : c) } : d)))}
      heading={createRef()}
    />
  );
}

const open = (from = start()) => act(async () => root.render(<Form from={from} />));
const gets = (team: string) => page.querySelector(`[aria-label="${team} gets"]`)!;
const button = (text: string) => [...page.querySelectorAll("button")].find((b) => b.textContent!.includes(text))!;
const click = (el: Element, detail = 0) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })));
const offers = () => [...page.querySelectorAll("button")].map((b) => b.textContent!).filter((t) => t.startsWith("Send to"));
const line = (pair: string) => page.querySelector(`[data-line="${pair}"]`);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private tell: () => void) {}
      observe() {
        this.tell();
      }
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 960 });
  Element.prototype.getAnimations = () => [];
  Element.prototype.animate = vi.fn(() => ({ cancel() {} }) as unknown as Animation);
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  vi.unstubAllGlobals();
});

test("a pair has one line per direction, drawn as a player line when it holds a player", () => {
  const all = start();
  all[1] = { ...all[1]!, cash: { OKC: "2" } };
  const lines = mapLines(mapAssets(all, sent));
  expect(lines.map((l) => [l.from, l.to, l.kind, l.assets.map((a) => a.kind)])).toEqual([
    ["OKC", "DEN", "player", ["player", "pick", "cash"]],
    ["DEN", "OKC", "cash", ["cash"]],
  ]);
});

test("the same name typed twice stays two entries", () => {
  const twice = { 0: [{ key: "Smith|", name: "Smith", to: "DEN" }, { key: "Smith|", name: "Smith", to: "DEN" }] };
  const ids = mapAssets(start(), twice).map((a) => a.id);
  expect(new Set(ids).size).toBe(ids.length);
});

test("an asset is sent elsewhere from the list, and focus and the selection go with it", async () => {
  await open();
  expect(gets("DEN").textContent).toContain("Alex Caruso");
  expect(gets("MIA").textContent).toContain("Nothing yet");
  expect(offers()).toEqual([]);

  await click(button("Alex Caruso"));
  expect(offers()).toEqual(["Send to MIA", "Send to LAL"]);
  await click(button("Send to MIA"));
  expect(drafts[0]!.to).toEqual({ "id:1": "MIA", "pick:p": "DEN" });
  expect(gets("DEN").textContent).not.toContain("Alex Caruso");
  expect(gets("MIA").contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(button("Alex Caruso"));
  expect(offers()).toEqual(["Send to DEN", "Send to LAL"]);
  // A keyboard choice applies at once.
  expect(Element.prototype.animate).not.toHaveBeenCalled();
});

test("cash moves with its amount as typed, and never onto other cash", async () => {
  const from = start();
  from[0]!.cash = { DEN: "1.10", LAL: "x" };
  await open(from);
  await click(button("$1.1M in cash"));
  expect(offers()).toEqual(["Send to MIA"]);
  await click(button("Send to MIA"));
  expect(drafts[0]!.cash).toEqual({ MIA: "1.10", LAL: "x" });
  expect(document.activeElement).toBe(button("$1.1M in cash"));
  expect(teamBody({ ...drafts[0]!, cash: { MIA: "1.10" } }, ["DEN", "MIA", "LAL"], []).cash).toEqual([{ amount_mm: 1.1, to: "MIA" }]);
});

test("a click on the map selects a path and sends to another team, and the name slides there", async () => {
  await open();
  await click(line("OKC DEN")!, 1);
  expect(page.querySelector("[data-chosen]")!.textContent).toBe("Alex Caruso");
  // Another click goes on to the next thing on that line.
  await click(line("OKC DEN")!, 1);
  expect(page.querySelector("[data-chosen]")!.textContent).toBe("OKC 2031 1st");

  const node = (team: string) => page.querySelector(`[data-node="${team}"]`)!;
  expect([node("OKC"), node("DEN"), node("MIA"), node("LAL")].map((n) => n.textContent!.includes("Send here"))).toEqual([false, false, true, true]);
  await click(node("LAL"), 1);
  expect(drafts[0]!.to["pick:p"]).toBe("LAL");
  expect(line("OKC LAL")).not.toBeNull();
  expect(Element.prototype.animate).toHaveBeenCalledTimes(1);
});

test("a zero in the cash field does not stop cash from moving there", async () => {
  const from = start();
  from[0]!.cash = { DEN: "1", MIA: "0", LAL: "0.0" };
  await open(from);
  await click(button("$1M in cash"));
  expect(offers()).toEqual(["Send to MIA", "Send to LAL"]);
});

test("a selection ends when its asset leaves the trade", async () => {
  const from = start();
  await open(from);
  await click(button("$1.1M in cash"));
  await act(async () => setDrafts((all) => all.map((d) => ({ ...d, cash: {} }))));
  await act(async () => setDrafts(() => from));
  expect(button("$1.1M in cash")).toBeDefined();
  expect(offers()).toEqual([]);
});

test("after a pointer move, a change by keyboard does not slide the name", async () => {
  await open();
  await click(button("Alex Caruso"), 1);
  await click(button("Send to MIA"), 1);
  expect(Element.prototype.animate).toHaveBeenCalledTimes(1);
  await act(async () => setDrafts((all) => [...all, emptyTeam(4, "BOS")]));
  expect(Element.prototype.animate).toHaveBeenCalledTimes(1);
});

test("Escape ends the selection and keeps focus on the asset", async () => {
  await open();
  await click(button("Alex Caruso"));
  button("Send to LAL").focus();
  await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(offers()).toEqual([]);
  expect(document.activeElement).toBe(button("Alex Caruso"));
});
