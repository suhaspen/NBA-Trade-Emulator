import { Fragment } from "react";
import { chance, forecastAxis, TYPICAL_MISS, type ForecastRow } from "./results";
import { signed } from "./verdict";

/** Forecast impact by player and season, each drawn with the size of a typical miss. */
export function ForecastChart({ rows, note, without, colors }: {
  rows: ForecastRow[];
  note: string;
  /** Players with too few minutes for a forecast. */
  without: string[];
  colors: Record<string, string>;
}) {
  const { min, max } = forecastAxis(rows);
  const pct = (v: number) => ((v - min) / (max - min)) * 100;
  const players = [...new Set(rows.map((r) => r.name))];
  return (
    <section className="min-w-0">
      <h2 className="heading">Experimental forecast</h2>
      <p className="mt-2 max-w-prose text-muted">
        Points added per 100 possessions. The band shows a typical miss of {TYPICAL_MISS} either way, so where bands
        overlap the order isn't clear.
      </p>
      <table className="mt-4 w-full border-collapse tabular-nums">
        <thead className="text-sm text-muted">
          <tr>
            <th scope="col" className="w-16 py-2 sm:w-20 text-left font-semibold">
              Season
            </th>
            <td aria-hidden />
            <th scope="col" className="w-14 py-2 text-right sm:w-16 font-semibold">
              Impact
            </th>
            <th scope="col" className="w-20 py-2 sm:w-24 text-right font-semibold">
              Plays 500+ min
            </th>
          </tr>
        </thead>
        <tbody>
          {players.map((name) => (
            <Fragment key={name}>
              <tr className="border-t border-line">
                <th scope="rowgroup" colSpan={4} className="pt-3 text-left font-semibold">
                  {name}
                </th>
              </tr>
              {rows
                .filter((r) => r.name === name)
                .map((r) => (
                  <tr key={r.season}>
                    <th scope="row" className="whitespace-nowrap py-1.5 text-left font-normal">
                      {r.season}
                    </th>
                    <td aria-hidden className="px-2 sm:px-3">
                      <div className="relative h-6">
                        <div className="absolute inset-y-0 w-px bg-muted" style={{ left: `${pct(0)}%` }} />
                        {r.rating != null && (
                          <>
                            <div
                              className="absolute top-1.5 h-3 bg-ink/15"
                              style={{
                                left: `${pct(r.rating - TYPICAL_MISS)}%`,
                                width: `${pct(r.rating + TYPICAL_MISS) - pct(r.rating - TYPICAL_MISS)}%`,
                              }}
                            />
                            <div
                              className="absolute inset-y-0 w-1.5 -translate-x-1/2 ring-1 ring-ink/40"
                              style={{ left: `${pct(r.rating)}%`, backgroundColor: colors[r.to] }}
                            />
                          </>
                        )}
                      </div>
                    </td>
                    <td className="text-right font-bold">{signed(r.rating)}</td>
                    <td className="text-right">{chance(r.chance)}</td>
                  </tr>
                ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-sm text-muted">The thin line marks 0, an average player.</p>
      {without.length > 0 && (
        <p className="mt-1 text-sm text-muted">No forecast for {without.join(", ")}: too few minutes this season and last.</p>
      )}
      <details className="mt-3 text-sm text-muted">
        <summary className="cursor-pointer py-3 font-semibold text-accent">How far to trust this</summary>
        <p className="mt-2 max-w-prose">{note}</p>
      </details>
    </section>
  );
}
