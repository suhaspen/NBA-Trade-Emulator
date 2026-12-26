import { expect, test } from "vitest";
import { teamColors } from "./teamColors";

const TEAMS = "ATL BOS BRK CHI CHO CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHO POR SAC SAS TOR UTA WAS".split(" ");

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

test("any two teams get colors that can be told apart", () => {
  for (const a of TEAMS)
    for (const b of TEAMS.filter((t) => t !== a)) {
      const colors = teamColors([a, b]);
      const y = channels(colors[b]!);
      expect(Math.hypot(...channels(colors[a]!).map((v, i) => v - y[i]!)), `${a} and ${b}`).toBeGreaterThanOrEqual(100);
    }
});

test("eight teams get eight colors", () => {
  for (let i = 0; i < TEAMS.length; i++) {
    const eight = [...TEAMS, ...TEAMS].slice(i, i + 8);
    expect(new Set(Object.values(teamColors(eight))).size).toBe(8);
  }
});

test("white text reads on every color", () => {
  const luminance = (hex: string) => {
    const [r, g, b] = channels(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  for (const a of TEAMS)
    for (const b of TEAMS)
      for (const c of Object.values(teamColors([a, b]))) expect(1.05 / (luminance(c) + 0.05), c).toBeGreaterThanOrEqual(4.5);
});
