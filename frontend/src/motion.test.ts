import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { animate, type Look, type MotionKind } from "./motion";

// Vitest empties CSS imports, even ?raw ones. The cast is there because @types/node is not installed.
const { readFileSync } = await import("node:fs" as string);
const css: string = readFileSync(new URL("./index.css", import.meta.url), "utf8");

const KINDS: MotionKind[] = ["press", "swap", "move", "enter", "leave"];
const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_MOVE = "cubic-bezier(0.77, 0, 0.175, 1)";

let vars: Record<string, string>;
let reduced: boolean;

/** Shows `own` until an animation runs, then `shown`, as a computed style would. */
function fakeElement(own: Look, shown: Look = own) {
  const active: { id: string; cancel: () => void }[] = [];
  const animateSpy = vi.fn((frames: Keyframe[], options: KeyframeAnimationOptions) => {
    const animation = {
      id: options.id!,
      effect: { getKeyframes: () => frames },
      cancel: vi.fn(() => void active.splice(active.indexOf(animation), 1)),
    };
    active.push(animation);
    return animation;
  });
  const style = {
    get opacity() {
      return String((active.length ? shown : own).opacity ?? 1);
    },
    get transform() {
      return (active.length ? shown : own).transform ?? "none";
    },
  };
  const el = { style, active, animate: animateSpy, getAnimations: () => [...active] };
  return { el: el as unknown as HTMLElement, active, animateSpy };
}

beforeEach(() => {
  reduced = false;
  vars = Object.fromEntries(
    [...css.matchAll(/(--(?:motion|ease)-[\w-]+):([^;]+);/g)].map((m) => [m[1], m[2]]),
  );
  const root = {};
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  vi.stubGlobal("getComputedStyle", (el: unknown) =>
    el === root
      ? { getPropertyValue: (name: string) => vars[name] ?? "" }
      : (el as { style: unknown }).style,
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("values", () => {
  it.each([
    ["press", 120, EASE_OUT],
    ["swap", 160, EASE_OUT],
    ["move", 240, EASE_MOVE],
    ["enter", 280, EASE_OUT],
    ["leave", 200, EASE_OUT],
  ] as const)("reads %s from index.css", (kind, duration, easing) => {
    const { el, animateSpy } = fakeElement({ opacity: 1 });
    animate(el, kind, { to: { opacity: 0 } });
    expect(animateSpy.mock.calls[0][1]).toEqual({ id: "motion", duration, easing });
  });

  it("follows a changed variable, in ms or in s", () => {
    const { el, animateSpy } = fakeElement({ opacity: 1 });
    vars["--motion-press"] = ".5s";
    animate(el, "press", { to: { opacity: 0 } });
    vars["--motion-press"] = " 90ms";
    animate(el, "press", { to: { opacity: 0 } });
    expect(animateSpy.mock.calls.map((call) => call[1].duration)).toEqual([500, 90]);
  });
});

describe("retargeting", () => {
  it("starts from the current look and cancels the old animation", () => {
    const { el, active } = fakeElement({ opacity: 0 }, { opacity: 0.4 });
    const first = animate(el, "enter", { from: { opacity: 0 }, to: { opacity: 1 } })!;
    const second = animate(el, "leave", { to: { opacity: 0 } });
    expect(first.cancel).toHaveBeenCalledOnce();
    expect(active).toEqual([second]);
    expect((second!.effect as KeyframeEffect).getKeyframes()).toEqual([
      { opacity: "0.4" },
      { opacity: 0 },
    ]);
  });

  it("carries on a property that only the old animation moves", () => {
    const { el, animateSpy } = fakeElement({}, { opacity: 0.4, transform: "matrix(1, 0, 0, 1, 9, 0)" });
    animate(el, "enter", { from: { opacity: 0, transform: "translateX(20px)" } });
    animate(el, "swap", { to: { opacity: 1 } });
    expect(animateSpy.mock.calls[1][0]).toEqual([
      { opacity: "0.4", transform: "matrix(1, 0, 0, 1, 9, 0)" },
      { opacity: 1 },
    ]);
  });

  it("lets an explicit from win", () => {
    const { el, animateSpy } = fakeElement({}, { transform: "matrix(1, 0, 0, 1, 9, 0)" });
    animate(el, "move", { from: { transform: "translateX(50px)" } });
    animate(el, "move", { from: { transform: "translateX(-30px)" } });
    expect(animateSpy.mock.calls[1][0]).toEqual([{ transform: "translateX(-30px)" }, {}]);
  });

  it("leaves other animations on the element alone", () => {
    const { el, active } = fakeElement({ opacity: 1 });
    const other = { id: "", cancel: vi.fn() };
    active.push(other);
    animate(el, "swap", { to: { opacity: 0 } });
    expect(other.cancel).not.toHaveBeenCalled();
  });
});

describe("reduced motion", () => {
  beforeEach(() => {
    reduced = true;
  });

  it.each(KINDS)("keeps only a short fade for %s", (kind) => {
    const { el, animateSpy } = fakeElement({ opacity: 1 });
    animate(el, kind, { from: { opacity: 0, transform: "scale(0.9)" }, to: { opacity: 1, transform: "none" } });
    const [frames, options] = animateSpy.mock.calls[0];
    expect(frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(options.duration).toBe(kind === "press" ? 120 : 160);
  });

  it("does nothing without opacity", () => {
    const { el, animateSpy } = fakeElement({});
    expect(animate(el, "move", { from: { transform: "translateX(50px)" } })).toBeNull();
    expect(animateSpy).not.toHaveBeenCalled();
  });
});
