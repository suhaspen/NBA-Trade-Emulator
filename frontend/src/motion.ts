export type MotionKind = "press" | "swap" | "move" | "enter" | "leave";
export type Look = { opacity?: number; transform?: string };

const ID = "motion";
const PROPERTIES = ["opacity", "transform"] as const;

/** A minifier may turn 120ms into .12s. */
function toMs(value: string): number {
  return parseFloat(value) * (/\dms\s*$/.test(value) ? 1 : 1000);
}

/**
 * Animates an element, or retargets the animation this helper is already running on it.
 *
 * The element's own styles must hold the end state, because nothing is kept once the
 * animation ends. Leave out `to` to animate to those styles. Leave out `from` to start
 * from what is on screen: call this before changing the styles, or pass the old look as
 * `from` (FLIP). Returns null when there is nothing to animate.
 *
 * Wait with `onfinish`, not `finished`, which rejects when a later call retargets.
 */
export function animate(
  el: HTMLElement,
  kind: MotionKind,
  { from = {}, to = {} }: { from?: Look; to?: Look },
): Animation | null {
  const root = getComputedStyle(document.documentElement);
  const ms = (name: MotionKind) => toMs(root.getPropertyValue(`--motion-${name}`));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Looked up on the element, so no reference is kept here.
  const running = el.getAnimations().find((animation) => animation.id === ID);
  const runningFrames = (running?.effect as KeyframeEffect | undefined)?.getKeyframes() ?? [];

  const start: Keyframe = {};
  const end: Keyframe = {};
  const current = getComputedStyle(el);
  for (const property of PROPERTIES) {
    if (reduced && property === "transform") continue;
    // A property only the old animation moves is carried on too, or it would jump.
    if (![from, to, ...runningFrames].some((look) => look[property] !== undefined)) continue;
    start[property] = from[property] ?? current[property];
    if (to[property] !== undefined) end[property] = to[property];
  }

  // Computed styles are live, so this must come after they are read.
  running?.cancel();
  if (Object.keys(start).length === 0) return null;

  return el.animate([start, end], {
    id: ID,
    duration: reduced ? Math.min(ms(kind), ms("swap")) : ms(kind),
    easing: root.getPropertyValue(`--ease-${kind === "move" ? "move" : "enter-leave"}`).trim(),
  });
}
