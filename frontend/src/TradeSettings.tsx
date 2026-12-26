const FIELD =
  "min-h-11 rounded-md border border-control bg-field px-3 text-base text-ink outline-none ring-accent/20 focus:border-accent/40 focus:ring-2";

export const seasonName = (endYear: number) => `${endYear - 1}-${String(endYear).slice(-2)}`;

/** The season and date a trade is checked for. Both change the verdict, so they show while this is closed too. */
export function TradeSettings({
  leagueYear,
  currentYear,
  onLeagueYear,
  tradeDate,
  onTradeDate,
}: {
  leagueYear: number;
  /** End year of the season that is on now; null until it is known. */
  currentYear: number | null;
  onLeagueYear: (year: number) => void;
  tradeDate: string;
  /** `unfinished` when the box holds only part of a date. */
  onTradeDate: (date: string, unfinished: boolean) => void;
}) {
  const around = currentYear ?? leagueYear;
  const years = [...new Set([...[-1, 0, 1, 2, 3, 4, 5].map((n) => around + n), leagueYear])].sort((a, b) => a - b);
  return (
    <details className="text-base">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2">
        <span className="font-semibold text-accent underline underline-offset-4">Trade settings</span>
        <span className="text-ink2">
          {seasonName(leagueYear)} season, {tradeDate ? `dated ${tradeDate}` : "dated today"}
        </span>
      </summary>
      <div className="flex flex-wrap gap-x-8 gap-y-4 pb-2 pt-3">
        <label className="flex flex-col gap-1.5">
          <span className="font-semibold">Trade date</span>
          <input
            type="date"
            value={tradeDate}
            onChange={(e) => onTradeDate(e.target.value, e.target.validity.badInput)}
            onBlur={(e) => onTradeDate(e.target.value, e.target.validity.badInput)}
            className={FIELD}
          />
          <span className="text-sm text-muted">Blank means today.</span>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="font-semibold">Season</span>
          <select value={leagueYear} onChange={(e) => onLeagueYear(Number(e.target.value))} className={FIELD}>
            {years.map((y) => (
              <option key={y} value={y}>
                {seasonName(y)}
              </option>
            ))}
          </select>
          <span className="text-sm text-muted">Sets the cap figures and which draft picks are listed.</span>
        </label>
      </div>
    </details>
  );
}
