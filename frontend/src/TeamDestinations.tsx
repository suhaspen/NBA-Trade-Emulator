import type { CashAndRights, RosterPlayer } from "./api";
import { lineKey, parsePlayerLines } from "./playerLines";
import { destination, pickKey, rightsKey, type TeamPartProps } from "./teamDraft";
import type { PickOption } from "./TeamPicks";

export function TeamDestinations({
  value,
  onChange,
  others,
  roster,
  picks,
  rights,
}: TeamPartProps & {
  others: string[];
  roster: RosterPlayer[];
  picks: PickOption[];
  rights: CashAndRights["draft_rights"];
}) {
  const assets = [
    ...value.rosterIds.map((id) => ({
      key: lineKey({ player_id: id }),
      name: roster.find((p) => p.player_id === id)?.player_name ?? `Player ${id}`,
    })),
    ...parsePlayerLines(value.manualText).map((p) => ({
      key: lineKey(p),
      name: p.query || `Player ${p.player_id}`,
    })),
    ...value.pickIds.map((id) => ({ key: pickKey(id), name: picks.find((p) => p.id === id)?.label ?? id })),
    ...value.rightsIds.map((id) => ({
      key: rightsKey(id),
      name: rights.find((r) => r.id === id)?.label ?? id,
    })),
  ];

  if (others.length <= 1 || assets.length === 0) return null;
  return (
    <fieldset className="mt-5 text-sm text-ink2">
      <legend className="font-medium">Where each one goes</legend>
      {assets.map(({ key, name }) => (
        <label key={key} className="mt-2 flex items-center justify-between gap-3">
          <span className="min-w-0 truncate">{name}</span>
          <select
            aria-label={`Team that gets ${name}`}
            value={destination(value, key, others)}
            onChange={(e) => onChange({ to: { ...value.to, [key]: e.target.value } })}
            className="shrink-0 rounded-md border border-line bg-field px-3 py-2 text-sm text-ink outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
          >
            {others.map((code) => (
              <option key={code} value={code}>
                to {code}
              </option>
            ))}
          </select>
        </label>
      ))}
    </fieldset>
  );
}
