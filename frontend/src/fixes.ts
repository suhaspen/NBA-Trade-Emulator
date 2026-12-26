import type { BalanceSuggestion } from "./api";
import { lineKey } from "./playerLines";
import { pickKey, type TeamDraft } from "./teamDraft";

export type FixAction = NonNullable<BalanceSuggestion["action"]>;

/** What one press of a suggestion's button added to the form, so that "Undo" takes out exactly that. */
export type AppliedFix = { id: number; draftId: number; to: string; players: number[]; picks: string[]; what: string };

const playerKey = (id: number) => lineKey({ player_id: id });

/** The assets in words, for the button and for the line that offers "Undo". */
export function actionNames(action: FixAction, pickLabel: (id: string) => string | undefined): string {
  if (action.kind === "add_players") return action.players.map((p) => p.player_name).join(" and ");
  const [first, ...more] = action.pick_ids;
  return (more.length === 0 && pickLabel(first!)) || `${action.pick_ids.length} ${more.length ? "picks" : "pick"}`;
}

/** What the action would add. null when the form no longer has both teams, or already sends any of it. */
export function planFix(drafts: TeamDraft[], action: FixAction, id: number, what: string): AppliedFix | null {
  const from = drafts.find((d) => d.label === action.from);
  if (!from || !drafts.some((d) => d.label === action.to)) return null;
  const players = action.kind === "add_players" ? action.players.map((p) => p.player_id) : [];
  const picks = action.kind === "add_picks" ? action.pick_ids : [];
  if (players.some((p) => from.rosterIds.includes(p)) || picks.some((p) => from.pickIds.includes(p))) return null;
  return { id, draftId: from.id, to: action.to, players, picks, what };
}

export function addFix(t: TeamDraft, fix: AppliedFix): Partial<TeamDraft> {
  const keys = [...fix.players.map(playerKey), ...fix.picks.map(pickKey)];
  return {
    rosterIds: [...t.rosterIds, ...fix.players],
    pickIds: [...t.pickIds, ...fix.picks],
    to: { ...t.to, ...Object.fromEntries(keys.map((key) => [key, fix.to])) },
  };
}

/** Takes out what the fix added and leaves every later change alone. */
export function removeFix(t: TeamDraft, fix: AppliedFix): Partial<TeamDraft> {
  const keys = new Set([...fix.players.map(playerKey), ...fix.picks.map(pickKey)]);
  const without = (ids: number[]) => ids.filter((id) => !fix.players.includes(id));
  return {
    rosterIds: without(t.rosterIds),
    minimumIds: without(t.minimumIds),
    agreedIds: without(t.agreedIds),
    pickIds: t.pickIds.filter((id) => !fix.picks.includes(id)),
    to: Object.fromEntries(Object.entries(t.to).filter(([key]) => !keys.has(key))),
  };
}

/** Whether the form still holds all of a fix as it was added, so that "Undo" still means something. */
export function stillThere(drafts: TeamDraft[], fix: AppliedFix): boolean {
  const from = drafts.find((d) => d.id === fix.draftId);
  return (
    from !== undefined &&
    drafts.some((d) => d.label === fix.to) &&
    fix.players.every((id) => from.rosterIds.includes(id) && from.to[playerKey(id)] === fix.to) &&
    fix.picks.every((id) => from.pickIds.includes(id) && from.to[pickKey(id)] === fix.to)
  );
}
