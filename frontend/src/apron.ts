import type { AnalysisResult } from "./api";
import { millions } from "./results";

export type Line = "first" | "second";
export type Bracket = "below_first_apron" | "first_apron" | "second_apron";

/** Where one team stands against the aprons, as the API gives it. Amounts are apron salary in $M, null when unknown. */
export type Apron = {
  before: number | null;
  after: number | null;
  /** The tier the salary rules were checked for. */
  bracket: Bracket;
  /** The API had no apron room and took the team to be below the first apron. */
  assumed: boolean;
  /** The tier was picked in the form, whatever the amounts say. */
  chosen: boolean;
  /** The apron the team can't go over once the trade is made. */
  hardCap: Line | null;
  /** This trade sets that hard cap, or a stricter one than before. */
  newHardCap: boolean;
};

/** Both aprons and the range every ladder shows, in $M. */
export type ApronScale = { first: number; second: number; low: number; high: number };

export const BRACKET_TEXT: Record<Bracket, string> = {
  below_first_apron: "below the first apron",
  first_apron: "over the first apron",
  second_apron: "over the second apron",
};

/** What each zone means for a trade. The rules themselves are in cba_rules.py and trade_rules.py. */
export const ZONE_EFFECT: Record<Bracket, string> = {
  below_first_apron: "Can match for more than it sends",
  first_apron: "Can't match for more than it sends",
  second_apron: "Can't combine salaries or send cash",
};

/**
 * One scale for every team, or null for a season whose aprons are not published. It grows only when a
 * team is outside the usual range, so that the lines rarely move between two checks.
 */
export function apronScale(salary: AnalysisResult["salary"], aprons: Apron[]): ApronScale | null {
  const { first_apron_mm: first, second_apron_mm: second } = salary;
  if (first == null || second == null) return null;
  const amounts = aprons.flatMap((a) => [a.before, a.after]).filter((v) => v !== null);
  return {
    first,
    second,
    low: Math.min(first - 35, ...amounts.map((v) => Math.floor((v - 3) / 5) * 5)),
    high: Math.max(second + 30, ...amounts.map((v) => Math.ceil((v + 3) / 5) * 5)),
  };
}

/** How far down a ladder of this height an amount sits, in the unit of the height. */
export function depth(scale: ApronScale, height: number, amount: number): number {
  return ((scale.high - amount) / (scale.high - scale.low)) * height;
}

export type Span = { top: number; height: number };

/** The free place nearest to `top` for a label, clear of what is `taken` and inside `height`. */
export function freeTop(top: number, size: number, taken: Span[], height: number): number {
  const inside = (t: number) => Math.min(Math.max(t, 0), height - size);
  const free = (t: number) => taken.every((o) => t + size <= o.top + 1e-6 || t >= o.top + o.height - 1e-6);
  const places = [top, ...taken.flatMap((o) => [o.top - size, o.top + o.height])].map(inside).filter(free);
  return places.reduce((best, t) => (Math.abs(t - top) < Math.abs(best - top) ? t : best), places[0] ?? inside(top));
}

export function changeText({ before, after }: { before: number; after: number }): string {
  const change = after - before;
  if (Math.abs(change) < 0.05) return "No change";
  return `${change > 0 ? "+" : "−"}${millions(Math.abs(change))}`;
}

/** What the lines and zones of the ladder say. */
export function scaleText(scale: ApronScale): string {
  const effect = (zone: Bracket) => ZONE_EFFECT[zone].toLowerCase();
  return (
    `The first apron is ${millions(scale.first)} and the second is ${millions(scale.second)}. ` +
    `A team below the first apron ${effect("below_first_apron")}. Over the first apron it ${effect("first_apron")}. ` +
    `Over the second apron it also ${effect("second_apron")}.`
  );
}

/**
 * The ladder in words. `unknown` names the players without a salary on file. Without `published` aprons
 * there are no amounts to give, only how the team was checked.
 */
export function apronText(label: string, a: Apron, unknown: string[], published = true): string {
  const parts: string[] = [];
  const where = a.chosen ? "" : `, ${BRACKET_TEXT[a.bracket]}`;
  if (!published) {
    // The page says so once, for every team.
  } else if (a.before !== null && a.after !== null) {
    const change = changeText({ before: a.before, after: a.after });
    parts.push(
      change === "No change"
        ? `${label}'s apron salary stays at ${millions(a.after)}${where}.`
        : `${label}'s apron salary goes ${a.after > a.before ? "up" : "down"} ${change.slice(1)}, from ${millions(a.before)} to ${millions(a.after)}${where}.`,
    );
  } else if (a.before !== null) {
    const why = unknown.length > 0 ? `, because there is no salary on file for ${unknown.join(", ")}` : "";
    parts.push(`${label}'s apron salary starts at ${millions(a.before)}. Where it ends is unknown${why}.`);
  } else {
    parts.push(`${label}'s apron salary is unknown, because its room under the first apron is missing.`);
  }
  if (a.assumed) parts.push(`The check assumes ${label} is ${BRACKET_TEXT[a.bracket]}.`);
  if (a.chosen) parts.push(`Checked as ${BRACKET_TEXT[a.bracket]}, as set in the form.`);
  if (a.hardCap) {
    parts.push(
      a.newHardCap ? `This trade would hard-cap ${label} at the ${a.hardCap} apron.` : `${label} is hard-capped at the ${a.hardCap} apron.`,
    );
  }
  return parts.join(" ");
}

/** The ladder in a few words, for the deal bar. */
export function apronShort(a: Apron): string {
  if (a.assumed) return "Apron position assumed";
  if (a.after === null) return "Apron salary unknown";
  return `Apron salary ${millions(a.after)}${a.chosen ? "" : `, ${BRACKET_TEXT[a.bracket]}`}`;
}
