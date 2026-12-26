import type { CashAndRights, PickOption, RosterPlayer } from "./api";
import { typedNumber } from "./capTools";
import { lineKey, parsePlayerLines } from "./playerLines";
import { destination, pickKey, rightsKey, type TeamDraft } from "./teamDraft";

/** One thing a team sends, named as the form knows it. */
export type DealAsset = { key: string; name: string; to: string };

/** Everything a team sends, cash aside, in the order the API answers in. */
export function sentAssets(
  t: TeamDraft,
  others: string[],
  roster: RosterPlayer[],
  picks: Pick<PickOption, "id" | "label">[],
  rights: CashAndRights["draft_rights"],
): DealAsset[] {
  const named = [
    ...t.rosterIds.map((id) => ({
      key: lineKey({ player_id: id }),
      name: roster.find((p) => p.player_id === id)?.player_name ?? `Player ${id}`,
    })),
    ...parsePlayerLines(t.manualText).map((p) => ({ key: lineKey(p), name: p.query || `Player ${p.player_id}` })),
    ...t.pickIds.map((id) => ({ key: pickKey(id), name: picks.find((p) => p.id === id)?.label ?? id })),
    ...t.rightsIds.map((id) => ({ key: rightsKey(id), name: rights.find((r) => r.id === id)?.label ?? id })),
  ];
  return named.map((a) => ({ ...a, to: destination(t, a.key, others) }));
}

/** Cash as typed. Text that is not an amount is left out here; the check reports it. */
export function sentCash(t: TeamDraft, others: string[]): DealAsset[] {
  return others.flatMap((to) => {
    const amount = typedNumber(t.cash[to] ?? "") ?? 0;
    return amount > 0 ? [{ key: `cash:${t.label}:${to}`, name: `$${amount}M in cash`, to }] : [];
  });
}
