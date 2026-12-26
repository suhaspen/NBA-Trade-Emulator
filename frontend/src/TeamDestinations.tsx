import type { DealAsset } from "./dealAssets";

/** Where typed names and draft rights go. With three or more teams, the deal map is where that is changed. */
export function TeamDestinations({
  others,
  assets,
  colors,
  onChangeInMap,
}: {
  others: string[];
  assets: DealAsset[];
  colors: Record<string, string>;
  onChangeInMap: (key: string) => void;
}) {
  if (others.length <= 1 || assets.length === 0) return null;
  return (
    <section className="mt-5">
      <h4 className="pb-1 text-sm font-medium text-ink2">Where each one goes</h4>
      <ul className="border-b border-line">
        {assets.map(({ key, name, to }, i) => (
          <li key={`${key} ${i}`} className="flex min-h-11 items-center gap-3 border-t border-line pl-3">
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 py-1">
              <span className="min-w-0 break-words text-base font-semibold">{name}</span>
              <span className="text-sm font-semibold">
                Going to{" "}
                <span className="inline-block px-1.5 text-white ring-1 ring-white/25" style={{ backgroundColor: colors[to] }}>
                  {to}
                </span>
              </span>
            </span>
            <button
              type="button"
              onClick={() => onChangeInMap(key)}
              className="min-h-11 shrink-0 rounded-md px-3 text-base font-semibold text-accent hover:bg-panel"
            >
              Change<span className="sr-only"> where {name} goes</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
