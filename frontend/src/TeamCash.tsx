import type { CashAndRights } from "./api";
import type { TeamPartProps } from "./teamDraft";

export function TeamCash({
  value,
  onChange,
  others,
  limits,
}: TeamPartProps & { others: string[]; limits: CashAndRights["cash"] }) {
  return (
    <fieldset className="mt-5 text-sm text-ink2">
      <legend className="font-medium">Cash sent ($M)</legend>
      {others.map((code) => (
        <label key={code} className="mt-2 flex items-center justify-between gap-3">
          to {code}
          <input
            aria-label={`Cash from ${value.label} to ${code} ($M)`}
            inputMode="decimal"
            value={value.cash[code] ?? ""}
            onChange={(e) => onChange({ cash: { ...value.cash, [code]: e.target.value } })}
            placeholder="none"
            className="w-24 rounded-md border border-line bg-field px-3 py-2 text-sm text-ink outline-none ring-accent/15 transition focus:border-accent/35 focus:ring-2"
          />
        </label>
      ))}
      {limits && (
        <p className="mt-1.5 text-xs text-muted">
          {value.label} can still send ${limits.can_send_mm}M and receive ${limits.can_receive_mm}M this
          season, as of {limits.as_of}.
        </p>
      )}
    </fieldset>
  );
}
