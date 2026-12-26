import type { ExceptionType, TeamCap } from "./api";
import { EMPTY_CAP_TOOLS, capToolsBody, parseAmount, type CapTools } from "./capTools";
import { lineKey, mergeRosterAndManualLines, parsePlayerLines } from "./playerLines";
import type { CapState } from "./tradeState";

/** Everything the user has entered for one team. */
export type TeamDraft = {
  /** Stays the same when the franchise changes, so React keeps each panel. */
  id: number;
  label: string;
  bracket: string;
  rosterIds: number[];
  minimumIds: number[];
  agreedIds: number[];
  manualText: string;
  pickIds: string[];
  rightsIds: string[];
  /** Cash sent to each team in $M, as typed. */
  cash: Record<string, string>;
  capTools: CapTools;
  /** The team's row in the cap sheet, to mark and reset what was edited. Absent when there is none. */
  capSheet?: TeamCap;
  /** How loading the cap figures ended, and for which season. Absent until it has; see capState(). */
  capLoad?: { year: number; state: Exclude<CapState, "loading"> };
  /** Goes up by one to load the cap figures again. */
  capTry?: number;
  /** Chosen destination by asset key; see destination(). */
  to: Record<string, string>;
};

export type ChangeTeam = (change: Partial<TeamDraft> | ((t: TeamDraft) => Partial<TeamDraft>)) => void;

/** What each part of a team's form gets. */
export type TeamPartProps = { value: TeamDraft; onChange: ChangeTeam };

export function emptyTeam(id: number, label: string): TeamDraft {
  return {
    id,
    label,
    bracket: "auto",
    rosterIds: [],
    minimumIds: [],
    agreedIds: [],
    manualText: "",
    pickIds: [],
    rightsIds: [],
    cash: {},
    capTools: EMPTY_CAP_TOOLS,
    to: {},
  };
}

export const pickKey = (id: string) => `pick:${id}`;
export const rightsKey = (id: string) => `rights:${id}`;

/** The API refuses more. Above it the amount was most likely typed in dollars. */
const MAX_CASH_MM = 100;

/** Loads a team's cap figures again, dropping what the form has now. */
export const reloadCap = (t: TeamDraft): Partial<TeamDraft> => ({
  capTools: EMPTY_CAP_TOOLS,
  capLoad: undefined,
  capSheet: undefined,
  capTry: (t.capTry ?? 0) + 1,
});

/** The team an asset goes to: the one chosen, or the first other team until one is. */
export function destination(t: TeamDraft, key: string, others: string[]): string {
  const chosen = t.to[key];
  return chosen && others.includes(chosen) ? chosen : others[0]!;
}

/**
 * A team's form after another team in the trade is swapped for `next`, or leaves it (null). What was going
 * there goes to the new team, or out of the trade: it never moves on to a team nobody chose. Consent was
 * to the old destination, so it goes too.
 */
export function afterTeamChange(t: TeamDraft, others: string[], gone: string, next: string | null): TeamDraft {
  const keys = [
    ...mergeRosterAndManualLines(t.rosterIds, t.manualText).map(lineKey),
    ...t.pickIds.map(pickKey),
    ...t.rightsIds.map(rightsKey),
  ];
  const to = Object.fromEntries(keys.map((key) => [key, destination(t, key, others)]));
  const affected = (key: string) => to[key] === gone;
  const agreedIds = t.agreedIds.filter((id) => !affected(lineKey({ player_id: id })));
  const { [gone]: amount, ...cash } = t.cash;
  if (next !== null) {
    return {
      ...t,
      agreedIds,
      cash: amount === undefined ? cash : { ...cash, [next]: amount },
      to: Object.fromEntries(Object.entries(to).map(([key, team]) => [key, team === gone ? next : team])),
    };
  }
  const stays = (id: number) => !affected(lineKey({ player_id: id }));
  return {
    ...t,
    agreedIds,
    cash,
    rosterIds: t.rosterIds.filter(stays),
    minimumIds: t.minimumIds.filter(stays),
    manualText: t.manualText
      .split("\n")
      .filter((line) => !parsePlayerLines(line).some((p) => affected(lineKey(p))))
      .join("\n"),
    pickIds: t.pickIds.filter((id) => !affected(pickKey(id))),
    rightsIds: t.rightsIds.filter((id) => !affected(rightsKey(id))),
    to: Object.fromEntries(Object.entries(to).filter(([key]) => !affected(key))),
  };
}

/** Lets a button that goes away hand its focus to the team's form. */
export const teamHeadingId = (team: string) => `team-${team}`;
export const focusTeam = (team: string) => document.getElementById(teamHeadingId(team))?.focus();

/** Request fields for one team. Throws a readable error for an amount that is not a number. */
export function teamBody(t: TeamDraft, others: string[], types: ExceptionType[]) {
  return {
    label: t.label,
    salary_bracket: t.bracket,
    players: mergeRosterAndManualLines(t.rosterIds, t.manualText, t.minimumIds, t.agreedIds).map((p) => ({
      ...p,
      to: destination(t, lineKey(p), others),
    })),
    picks: t.pickIds.map((id) => ({ id, to: destination(t, pickKey(id), others) })),
    draft_rights: t.rightsIds.map((id) => ({ id, to: destination(t, rightsKey(id), others) })),
    cash: others.flatMap((to) => {
      const text = t.cash[to]?.trim();
      if (!text) return [];
      const what = `Cash from ${t.label} to ${to}`;
      const amount_mm = parseAmount(text, what);
      if (amount_mm > MAX_CASH_MM) throw new Error(`${what}: enter the amount in $M, such as 1.1.`);
      return amount_mm > 0 ? [{ amount_mm, to }] : [];
    }),
    ...capToolsBody(t.capTools, types),
  };
}
