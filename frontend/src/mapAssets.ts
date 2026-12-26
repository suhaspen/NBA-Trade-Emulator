import { typedNumber } from "./capTools";
import { sentCash, type DealAsset } from "./dealAssets";
import { lineKey } from "./playerLines";
import { destination, type TeamDraft } from "./teamDraft";

/** Rights to an unsigned player count with the picks. */
export type AssetKind = "player" | "pick" | "cash";

export type MapAsset = {
  /** Unique in the trade. */
  id: string;
  draftId: number;
  key: string;
  name: string;
  kind: AssetKind;
  from: string;
  to: string;
  /** Teams it could go to instead. */
  others: string[];
};

/** Everything one team sends another. */
export type MapLine = { from: string; to: string; kind: AssetKind; assets: MapAsset[] };

const KINDS: AssetKind[] = ["player", "pick", "cash"];

export const assetId = (draftId: number, key: string) => `${draftId} ${key}`;

function kindOf(key: string): AssetKind {
  if (key.startsWith("cash:")) return "cash";
  return key.startsWith("pick:") || key.startsWith("rights:") ? "pick" : "player";
}

/** Text that is not an amount counts, so that nothing half typed is overwritten. A zero sends nothing. */
function hasCash(t: TeamDraft, to: string): boolean {
  const text = t.cash[to]?.trim();
  return Boolean(text) && typedNumber(text!) !== 0;
}

/** Everything in the trade. `sent` has the names, by draft id; where each one goes comes from the form itself. */
export function mapAssets(drafts: TeamDraft[], sent: Record<number, DealAsset[]>): MapAsset[] {
  const labels = drafts.map((d) => d.label);
  return drafts.flatMap((d) => {
    const others = labels.filter((l) => l !== d.label);
    const seen = new Map<string, number>();
    return [...(sent[d.id] ?? []), ...sentCash(d, others)].map(({ key, name, to: cashTo }) => {
      const kind = kindOf(key);
      const to = kind === "cash" ? cashTo : destination(d, key, others);
      // The same name can be typed twice.
      const nth = seen.get(key) ?? 0;
      seen.set(key, nth + 1);
      return {
        id: assetId(d.id, key) + (nth > 0 ? ` ${nth + 1}` : ""),
        draftId: d.id,
        key,
        name,
        kind,
        from: d.label,
        to,
        // The form holds one amount per pair, so cash can't join other cash.
        others: others.filter((o) => o !== to && !(kind === "cash" && hasCash(d, o))),
      };
    });
  });
}

/** One line per pair and direction, those with players first. It is drawn as the first kind it holds. */
export function mapLines(assets: MapAsset[]): MapLine[] {
  const lines = new Map<string, MapLine>();
  for (const kind of KINDS) {
    for (const asset of assets.filter((a) => a.kind === kind)) {
      const pair = `${asset.from} ${asset.to}`;
      const line = lines.get(pair);
      if (line) line.assets.push(asset);
      else lines.set(pair, { from: asset.from, to: asset.to, kind, assets: [asset] });
    }
  }
  return [...lines.values()];
}

/** The change to the sender's form that sends an asset to another team. */
export function sendElsewhere(t: TeamDraft, asset: MapAsset, to: string): Partial<TeamDraft> {
  if (asset.kind !== "cash") {
    // Consent was to the team it was going to.
    const agreedIds = t.agreedIds.filter((id) => lineKey({ player_id: id }) !== asset.key);
    return { to: { ...t.to, [asset.key]: to }, agreedIds };
  }
  const { [asset.to]: amount = "", ...cash } = t.cash;
  return { cash: { ...cash, [to]: amount } };
}

/** What an asset is called once it goes to `to`. Cash is known by the team that gets it. */
export const idAfter = (asset: MapAsset, to: string) =>
  asset.kind === "cash" ? assetId(asset.draftId, `cash:${asset.from}:${to}`) : asset.id;
