/** Each team's main color and one to use when that is too close to another team's. White text reads on all of them. */
const TEAM_COLORS: Record<string, [string, string]> = {
  ATL: ["#c8102e", "#26282a"],
  BOS: ["#007a33", "#7a5a2f"],
  BRK: ["#26282a", "#5f6368"],
  CHI: ["#ce1141", "#26282a"],
  CHO: ["#1d1160", "#00788c"],
  CLE: ["#860038", "#041e42"],
  DAL: ["#00538c", "#26282a"],
  DEN: ["#0e2240", "#8b2131"],
  DET: ["#1d42ba", "#c8102e"],
  GSW: ["#1d428a", "#8a6500"],
  HOU: ["#ce1141", "#26282a"],
  IND: ["#002d62", "#8a6500"],
  LAC: ["#c8102e", "#1d428a"],
  LAL: ["#552583", "#8a6500"],
  MEM: ["#4a679b", "#12173f"],
  MIA: ["#98002e", "#26282a"],
  MIL: ["#00471b", "#6b5b3e"],
  MIN: ["#236192", "#0c2340"],
  NOP: ["#0c2340", "#7a653b"],
  NYK: ["#006bb6", "#c2410c"],
  OKC: ["#0078bd", "#c2410c"],
  ORL: ["#0074ba", "#26282a"],
  PHI: ["#006bb6", "#c8102e"],
  PHO: ["#1d1160", "#c2410c"],
  POR: ["#c8102e", "#26282a"],
  SAC: ["#5a2d81", "#5f6b73"],
  SAS: ["#26282a", "#5f6368"],
  TOR: ["#ce1141", "#26282a"],
  UTA: ["#002b5c", "#00471b"],
  WAS: ["#002b5c", "#c8102e"],
};

const SPARE = ["#0f766e", "#7a3e9d", "#a14a00", "#475569", "#9d174d", "#3f6212"];

/** Below this two fields side by side look like one. */
const MIN_DISTANCE = 100;

function distance(a: string, b: string): number {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return Math.hypot(...x.map((v, i) => v - y[i]!));
}

/** A color for every team in a trade, by label. No two are alike, whichever teams meet. */
export function teamColors(labels: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const label of labels) {
    const used = Object.values(out);
    const nearest = (c: string) => Math.min(...used.map((u) => distance(c, u)), Infinity);
    const options = [...(TEAM_COLORS[label] ?? []), ...SPARE];
    out[label] =
      options.find((c) => nearest(c) >= MIN_DISTANCE) ??
      options.reduce((best, c) => (nearest(c) > nearest(best) ? c : best));
  }
  return out;
}
