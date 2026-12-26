import { describe, expect, test } from "vitest";
import { arrow, NODE, nodeCenters, placeTags, tagWidth, type Arrow, type Box, type Point } from "./mapLayout";

const SIZES = [3, 4, 5, 6, 7, 8].flatMap((count) =>
  [560, 960].flatMap((width) => (count < 5 ? [480] : [480, 560]).map((height) => ({ count, width, height }))),
);
const STEPS = Array.from({ length: 101 }, (_, i) => i / 100);
const NAMES = ["Nikola Jokić", "Shai Gilgeous-Alexander and 2 more", "3 players"];

type Line = { from: number; to: number; arrow: Arrow };

/** Every team sends something to every other. */
function mesh(nodes: Point[]): Line[] {
  return nodes.flatMap((a, from) =>
    nodes.flatMap((b, to) => (from === to ? [] : [{ from, to, arrow: arrow(a, b, nodes.length) }])),
  );
}

function nodeBox(center: Point): Box {
  return { left: center.x - NODE.width / 2, top: center.y - NODE.height / 2, ...NODE };
}

function overlap(a: Box, b: Box, margin = 0): boolean {
  return (
    a.left < b.left + b.width + margin && b.left < a.left + a.width + margin &&
    a.top < b.top + b.height + margin && b.top < a.top + a.height + margin
  );
}

function inside(box: Box, width: number, height: number): boolean {
  return box.left >= 0 && box.top >= 0 && box.left + box.width <= width && box.top + box.height <= height;
}

/** Points along the shaft, then the corners of the head. */
function drawn(line: Arrow): Box[] {
  const numbers = (line.head.match(/-?[\d.]+/g) ?? []).map(Number);
  const corners = [0, 2, 4].map((i) => ({ x: numbers[i] ?? NaN, y: numbers[i + 1] ?? NaN }));
  return [...STEPS.map(line.at), ...corners].map((p) => ({ left: p.x, top: p.y, width: 0, height: 0 }));
}

describe.each(SIZES)("$count teams in $width x $height", ({ count, width, height }) => {
  const nodes = nodeCenters(count, width, height);
  const boxes = nodes.map(nodeBox);
  const lines = mesh(nodes);

  test("nodes stay inside and apart", () => {
    expect(nodes).toHaveLength(count);
    expect(boxes.filter((box) => !inside(box, width, height))).toEqual([]);
    expect(boxes.filter((a, i) => boxes.some((b, j) => i !== j && overlap(a, b)))).toEqual([]);
  });

  test("lines stay inside and touch no node", () => {
    for (const line of lines) {
      const points = drawn(line.arrow);
      expect(points.every((point) => inside(point, width, height))).toBe(true);
      const hit = boxes.findIndex((box) => points.some((point) => overlap(point, box)));
      expect(hit, `${line.from} to ${line.to}`).toBe(-1);
    }
  });

  test("a line and its opposite are apart in the middle", () => {
    for (const line of lines) {
      const back = lines.find((other) => other.from === line.to && other.to === line.from)!;
      const a = line.arrow.at(0.5);
      const b = back.arrow.at(0.5);
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(count <= 4 ? 70 : 16);
    }
  });

  test("tags touch no node, no other tag and no edge", () => {
    const named = lines.map((line, i) => ({ arrow: line.arrow, name: NAMES[i % NAMES.length]! }));
    const tags = placeTags(named, nodes, width, height);
    expect(tags).toHaveLength(lines.length);
    const placed = tags.flatMap((tag) => (tag ? [tag.box] : []));
    expect(placed.length).toBeGreaterThanOrEqual(count);
    placed.forEach((box, i) => {
      expect(inside(box, width, height)).toBe(true);
      expect(boxes.some((node) => overlap(box, node))).toBe(false);
      expect(placed.slice(i + 1).some((other) => overlap(box, other, 4))).toBe(false);
    });
  });
});

test.each([[3, 560], [3, 960], [4, 560], [4, 960]])("a ring of %i teams gets full names at width %i", (count, width) => {
  const nodes = nodeCenters(count, width, 480);
  const name = "Shai Gilgeous-Alexander and 2 more";
  const ring = nodes.map((node, i) => ({ arrow: arrow(node, nodes[(i + 1) % count]!, count), name }));
  // Both directions round the ring, because they bow to different sides.
  const back = nodes.map((node, i) => ({ arrow: arrow(nodes[(i + 1) % count]!, node, count), name }));
  for (const lines of [ring, back]) {
    const tags = placeTags(lines, nodes, width, 480);
    expect(tags.map((tag) => [tag?.short, tag?.box.width])).toEqual(Array(count).fill([false, 176]));
  }
});

test("odd counts have a team at top center, and four make a rectangle", () => {
  for (const count of [3, 5, 7]) {
    const [top] = nodeCenters(count, 560, 480);
    expect(top!.x).toBeCloseTo(280);
    expect(top!.y).toBeLessThan(480 / 4);
  }
  const [a, b, c, d] = nodeCenters(4, 560, 480);
  expect([a!.x, a!.y, c!.x, c!.y]).toEqual([b!.x, d!.y, d!.x, b!.y].map((n) => expect.closeTo(n)));
});

test("a line ends just outside both nodes and points at the second", () => {
  const line = arrow({ x: 100, y: 100 }, { x: 500, y: 100 }, 8);
  const [tip] = drawn(line).slice(-3);
  expect(line.at(0).x).toBeCloseTo(100 + NODE.width / 2 + 6);
  expect(tip!.left).toBeCloseTo(500 - NODE.width / 2 - 6);
  expect(tip!.left - line.at(1).x).toBeGreaterThan(13);
});

test("a tag is as wide as its name, up to 176", () => {
  expect(tagWidth("Jokić")).toBe(58);
  expect(tagWidth("x".repeat(40))).toBe(176);
});
