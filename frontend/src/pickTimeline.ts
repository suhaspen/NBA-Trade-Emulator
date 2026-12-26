import type { FrozenPick, PickOption, StepienFinding } from "./api";
import { destination, pickKey, type TeamDraft } from "./teamDraft";

/** What is known about one team's picks. */
export type PickSheet =
  | { state: "failed" }
  /** `again` after a failure. */
  | { state: "loading"; again?: boolean }
  | {
      state: "ready";
      picks: PickOption[];
      frozen: FrozenPick[];
      /** Drafts whose firsts are tracked for this team; none when the app has no record of them. */
      drafts: number[];
      asOf: string;
    };

export type TimelinePick = PickOption | FrozenPick;

/** One team's firsts in one draft. */
export type Cell = {
  /** What it holds before the trade. `to` is set on a pick it sends. */
  held: Array<{ pick: TimelinePick; to?: string }>;
  incoming: Array<{ pick: PickOption; from: string }>;
  /** Nothing is left in this draft once the trade is made. */
  empty: boolean;
  /** Nothing is known to be left, but a team sends something here whose picks have not loaded. */
  unknown: boolean;
};

/** What the last check says about back-to-back drafts. "old" is the answer from before the last change. */
export type PickCheck = {
  state: "current" | "old" | "checking" | "none";
  /** By team. null for a team that sent no picks. */
  findings: Record<string, StepienFinding[] | null | undefined>;
};

/** Seconds and swaps, whose owner is not tracked. */
export const isGeneric = (p: TimelinePick) => p.status === "generic";

/** Every draft that some team's picks are tracked for. */
export function timelineYears(sheets: PickSheet[]): number[] {
  const years = new Set(sheets.flatMap((s) => (s.state === "ready" ? s.drafts : [])));
  return [...years].sort((a, b) => a - b);
}

/** null when the app has no record of this team's firsts in that draft, which is not the same as having none. */
export function timelineCell(
  team: TeamDraft,
  year: number,
  drafts: TeamDraft[],
  sheets: Record<string, PickSheet>,
): Cell | null {
  const sheet = sheets[team.label];
  if (sheet?.state !== "ready" || !sheet.drafts.includes(year)) return null;
  const here = (p: TimelinePick) => p.year === year && !isGeneric(p);

  const sentTo = (id: string) =>
    team.pickIds.includes(id) ? destination(team, pickKey(id), labelsBut(drafts, team)) : undefined;
  const held = [...sheet.picks, ...sheet.frozen].filter(here).map((pick) => ({ pick, to: sentTo(pick.id) }));

  const incoming: Cell["incoming"] = [];
  /** A team that sends picks here may still be loading what they are. */
  let unsure = false;
  for (const from of drafts) {
    if (from.id === team.id) continue;
    const theirs = sheets[from.label];
    for (const id of from.pickIds) {
      if (destination(from, pickKey(id), labelsBut(drafts, from)) !== team.label) continue;
      const pick = theirs?.state === "ready" ? theirs.picks.find((p) => p.id === id) : undefined;
      if (!pick) unsure = true;
      else if (here(pick)) incoming.push({ pick, from: from.label });
    }
  }
  const none = incoming.length === 0 && held.every((h) => h.to);
  return { held, incoming, empty: none && !unsure, unknown: none && unsure };
}

const labelsBut = (drafts: TeamDraft[], team: TeamDraft) => drafts.map((d) => d.label).filter((l) => l !== team.label);

/** What the back-to-back rule says about a team, for the row under its picks. */
export type StepienLine = {
  status: StepienFinding["status"] | "passes" | "waiting";
  text: string;
  /** The draft it sits beside. */
  year: number;
  years: number[];
};

/** Nothing for a team that sends no picks, because the rule is not run for it. */
export function stepienLines(team: TeamDraft, check: PickCheck, sheet: PickSheet | undefined, years: number[]): StepienLine[] {
  if (team.pickIds.length === 0) return [];
  const picks = sheet?.state === "ready" ? sheet.picks : [];
  const sent = picks.filter((p) => team.pickIds.includes(p.id) && !isGeneric(p)).map((p) => p.year!);
  const beside = sent.length > 0 ? Math.min(...sent) : years[0] ?? 0;
  const findings = check.findings[team.label];
  if (check.state === "checking") return [{ status: "waiting", text: "Checking the back-to-back rule", year: beside, years: [] }];
  if (check.state === "none" || !findings) {
    return [{ status: "waiting", text: "Back-to-back rule not checked yet", year: beside, years: [] }];
  }
  if (findings.length === 0) {
    const text = `The picks ${team.label} sends leave no new back-to-back gap.`;
    return [{ status: "passes", text, year: beside, years: [] }];
  }
  return findings.map((f) => ({ status: f.status, text: f.detail, year: f.years[0] ?? beside, years: f.years }));
}

/** What the lines say about one draft. A draft can be in two pairs, and then the certain answer counts. */
export function flagFor(lines: StepienLine[], year: number): StepienLine["status"] | undefined {
  const found = lines.filter((l) => l.years.includes(year));
  return (found.find((l) => l.status === "fail") ?? found[0])?.status;
}

/** The rosters' codes, where they differ from the ones the API uses for picks. */
const APP_CODES: Record<string, string> = { BKN: "BRK", CHA: "CHO", PHX: "PHO" };

/** Whose pick it was to begin with, and which draft it is. Only the team that holds it can call it its own. */
export function firstName(p: TimelinePick, incoming = false): string {
  const from = p.original_teams ?? [];
  return !incoming && from.length === 1 && from[0] === p.holder ? `Own ${p.year} first` : `${from.map((c) => APP_CODES[c] ?? c).join("/")} ${p.year} first`;
}

/** Why a pick is not a plain one. The key under the timeline has the API's full reason. */
export const CONDITIONS: Partial<Record<NonNullable<TimelinePick["status"]>, string>> = {
  swap: "A swap decides which",
  uncertain: "May not convey",
  frozen: "Frozen, can't be traded",
};
