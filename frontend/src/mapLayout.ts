/** Pure geometry of the trade map: where teams sit, how lines curve, where tags fit. All in CSS px. */

export type Point = { x: number; y: number };
export type Box = { left: number; top: number; width: number; height: number };
export type Arrow = { d: string; head: string; at: (t: number) => Point };
export type Tag = { center: Point; box: Box; short: boolean };

export const NODE = { width: 104, height: 56 };

/** Space between a node and the edge of the area. */
const INSET = 4;
/** Space between a node and the ends of a line. */
const GAP = 6;
const HEAD = { length: 14, width: 12 };
/**
 * How far a line's middle leaves the straight path. Lines up to `flat` long pass close to a third
 * team in an 8-team mesh, so they stay shallow. Longer ones have room to curve,
 * up to where a tag on the lowest line would leave the area.
 */
const BOW = { min: 10, max: 16, flat: 380, growth: 0.06 };
/** With up to four teams there is room to keep a line and its opposite far enough apart for a tag on each. */
const WIDE_BOW = 40;
const FEW = 4;

const TAG_HEIGHT = 28;
const TAG_MAX_WIDTH = 176;
const TAG_MARGIN = 4;
const SHORT_TAG_WIDTH = 32;
const NAME_SPOTS = [0.5, 0.4, 0.6, 0.3, 0.7];
const SHORT_SPOTS = [...NAME_SPOTS, 0.2, 0.8];

/** Centers, clockwise. Depends only on count and size, so nodes never move when the deal changes. */
export function nodeCenters(count: number, width: number, height: number): Point[] {
  const step = (2 * Math.PI) / count;
  const start = count % 2 === 0 ? step / 2 : 0;
  const ring = Array.from({ length: count }, (_, i) => ({
    x: Math.sin(start + i * step),
    y: -Math.cos(start + i * step),
  }));
  // Stretch the ring to fill the area: neighbors need all the room there is.
  const place = (value: number, all: number[], size: number, edge: number) => {
    const low = Math.min(...all);
    const share = (value - low) / (Math.max(...all) - low);
    return edge + share * (size - 2 * edge);
  };
  const xs = ring.map((p) => p.x);
  // Room outside the nodes for the lines that bow outward, with a full-name tag on those at the sides.
  const full = TAG_MAX_WIDTH / 2 + (count <= FEW ? WIDE_BOW : BOW.min) + INSET;
  const least = INSET + NODE.width / 2;
  const edgeX = count === 4 ? full : count > FEW ? Math.min(full, Math.max(least, least + (width - 760) / 4)) : least;
  const edgeY = count <= FEW ? WIDE_BOW + TAG_HEIGHT / 2 + INSET : INSET + NODE.height / 2;
  const ys = ring.map((p) => p.y);
  return ring.map((p) => ({
    x: place(p.x, xs, width, edgeX),
    y: place(p.y, ys, height, edgeY),
  }));
}

/** From one node's edge to another's, for a map of `count` teams. A line and its opposite bow to different sides. */
export function arrow(from: Point, to: Point, count: number): Arrow {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy) || 1;
  const bow =
    count <= FEW ? WIDE_BOW : Math.min(BOW.max, BOW.min + Math.max(0, distance - BOW.flat) * BOW.growth);
  // The control point sits twice as far out as the curve's middle. Its side follows the direction of travel.
  const control = {
    x: (from.x + to.x) / 2 + (dy / distance) * bow * 2,
    y: (from.y + to.y) / 2 - (dx / distance) * bow * 2,
  };
  const curve = (t: number) => mix(mix(from, control, t), mix(control, to, t), t);

  const start = crossing((t) => !nearNode(curve(t), from), 0, 0.5);
  const end = crossing((t) => nearNode(curve(t), to), 0.5, 1);
  const tip = curve(end);
  const neck = crossing((t) => gapBetween(curve(t), tip) < HEAD.length, start, end);
  const base = curve(neck);

  // The control point of the piece between start and neck.
  const bend = mix(mix(from, control, start), mix(control, to, start), neck);
  const length = gapBetween(base, tip) || 1;
  const side = {
    x: (-(tip.y - base.y) / length) * (HEAD.width / 2),
    y: ((tip.x - base.x) / length) * (HEAD.width / 2),
  };
  const left = { x: base.x + side.x, y: base.y + side.y };
  const right = { x: base.x - side.x, y: base.y - side.y };

  return {
    d: `M${pair(curve(start))} Q${pair(bend)} ${pair(base)}`,
    head: `M${pair(tip)} L${pair(left)} L${pair(right)} Z`,
    at: (t) => curve(start + (neck - start) * t),
  };
}

/** Width of a tag with this name in it, up to a maximum of 176. */
export function tagWidth(name: string): number {
  return Math.min(TAG_MAX_WIDTH, Math.max(SHORT_TAG_WIDTH, Math.ceil(name.length * 7.5 + 20)));
}

/** One tag per line, in order, clear of nodes and other tags; short when only a number fits, null when nothing does. */
export function placeTags(
  lines: Array<{ arrow: Arrow; name: string }>,
  nodes: Point[],
  width: number,
  height: number,
): Array<Tag | null> {
  const nodeBoxes = nodes.map((node) => boxAround(node, NODE.width, NODE.height));
  const placed: Box[] = [];

  const fits = (box: Box) =>
    box.left >= 0 &&
    box.top >= 0 &&
    box.left + box.width <= width &&
    box.top + box.height <= height &&
    !nodeBoxes.some((node) => overlaps(box, node, 0)) &&
    !placed.some((other) => overlaps(box, other, TAG_MARGIN));

  const find = (line: Arrow, spots: number[], tag: number, short: boolean): Tag | null => {
    for (const spot of spots) {
      const center = line.at(spot);
      const box = boxAround(center, tag, TAG_HEIGHT);
      if (fits(box)) return { center, box, short };
    }
    return null;
  };

  return lines.map(({ arrow: line, name }) => {
    const tag =
      find(line, NAME_SPOTS, tagWidth(name), false) ?? find(line, SHORT_SPOTS, SHORT_TAG_WIDTH, true);
    if (tag) placed.push(tag.box);
    return tag;
  });
}

function mix(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function gapBetween(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Inside the node's rectangle or the gap round it. */
function nearNode(point: Point, node: Point): boolean {
  return (
    Math.abs(point.x - node.x) < NODE.width / 2 + GAP &&
    Math.abs(point.y - node.y) < NODE.height / 2 + GAP
  );
}

/** Where a test turns from false to true between two places on a curve, by halving. */
function crossing(test: (t: number) => boolean, low: number, high: number): number {
  for (let i = 0; i < 24; i += 1) {
    const middle = (low + high) / 2;
    if (test(middle)) high = middle;
    else low = middle;
  }
  return high;
}

function boxAround(center: Point, width: number, height: number): Box {
  return { left: center.x - width / 2, top: center.y - height / 2, width, height };
}

function overlaps(a: Box, b: Box, margin: number): boolean {
  return (
    a.left < b.left + b.width + margin &&
    b.left < a.left + a.width + margin &&
    a.top < b.top + b.height + margin &&
    b.top < a.top + a.height + margin
  );
}

function pair(point: Point): string {
  return `${point.x.toFixed(2)} ${point.y.toFixed(2)}`;
}
