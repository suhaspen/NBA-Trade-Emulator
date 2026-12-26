import type { DealAsset } from "./dealAssets";
import type { TeamPartProps } from "./teamDraft";

export function TeamDestinations({
  value,
  onChange,
  others,
  assets,
}: TeamPartProps & { others: string[]; assets: DealAsset[] }) {
  if (others.length <= 1 || assets.length === 0) return null;
  return (
    <fieldset className="mt-5 text-sm text-ink2">
      <legend className="font-medium">Where each one goes</legend>
      {assets.map(({ key, name, to }) => (
        <label key={key} className="mt-2 flex items-center justify-between gap-3">
          <span className="min-w-0 truncate">{name}</span>
          <select
            aria-label={`Team that gets ${name}`}
            value={to}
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
