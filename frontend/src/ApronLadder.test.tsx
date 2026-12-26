// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Apron } from "./apron";
import { ApronLadder, MiniLadder } from "./ApronLadder";
import type { TeamResult } from "./results";

const SCALE = { first: 209, second: 221.7, low: 174, high: 250 };
const START: Apron = {
  before: 200, after: 205, bracket: "below_first_apron", assumed: false, chosen: false, hardCap: null, newHardCap: false,
};
let root: Root;
let page: HTMLElement;
/** Every animation: the element and its first frame. */
let moves: Array<{ el: Element; from: Keyframe; to: Keyframe }>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  moves = [];
  Element.prototype.getAnimations = () => [];
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    moves.push({ el: this, from: frames[0]!, to: frames[1]! });
    return {} as Animation;
  } as unknown as Element["animate"];
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(() => {
  act(() => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

const mini = (change: Partial<Apron>) => act(() => root.render(<MiniLadder apron={{ ...START, ...change }} scale={SCALE} height={4} />));
const thickened = () => moves.filter((m) => m.from.transform === "scaleY(5)").length;

test("nothing moves until the answer changes", () => {
  mini({});
  expect(moves).toEqual([]);
  mini({});
  expect(moves).toEqual([]);
});

test("the marker slides from where it was, and each line it crosses thickens once", () => {
  mini({});
  mini({ after: 207 });
  expect(moves.map((m) => m.from.transform)).toEqual([expect.stringMatching(/^translateY\(2\.368/)]);
  // Without an end of its own, a slide that is interrupted would jump there.
  expect(moves[0]!.to.transform).toMatch(/^translateY\(2\.26/);
  mini({ after: 230 });
  expect(thickened()).toBe(2);
  mini({ after: 240 });
  expect(thickened()).toBe(2);
});

test("a marker that was unknown does not slide or cross anything", () => {
  mini({ after: null });
  mini({ after: 230 });
  expect(moves).toEqual([]);
});

const ladder = (apron: Partial<Apron>) => {
  const team = { key: "team_a", label: "OKC", apron: { ...START, ...apron } } as unknown as TeamResult;
  act(() => root.render(<ApronLadder teams={[team]} colors={{ OKC: "#0078bd" }} scale={SCALE} />));
  return page.querySelector("[data-column]")!.textContent;
};

test("shows amounts only when they are known", () => {
  expect(ladder({})).toBe("OKC$200.0M$205.0M+$5.0M");
  expect(ladder({ after: 200.5 })).toBe("OKC$200.5M+$0.5M");
  expect(ladder({ after: null })).toBe("OKC$200.0MAfter: unknown salary");
  expect(ladder({ before: null, after: null, assumed: true })).toBe("OKCAssumed below the first apron");
  expect(ladder({ after: null, chosen: true })).toBe("OKC$200.0MSet in the formAfter: unknown salary");
  expect(ladder({ before: null, after: null, chosen: true })).toBe("OKCSet in the formApron salary unknown");
  expect(ladder({ hardCap: "first" })).toContain("Hard cap");
});
