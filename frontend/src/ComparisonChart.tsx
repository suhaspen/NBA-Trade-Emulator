import type { Comparison } from "./results";

/** One row per metric with a dot for each series. The numbers sit in columns, so close dots stay readable. */
export function ComparisonChart({ data: { metrics, series }, colors }: { data: Comparison; colors: Record<string, string> }) {
  return (
    <section className="min-w-0">
      <h2 className="heading">Head to head</h2>
      <p className="mt-2 text-muted">Players only. Scores run from 0 to 100 against the rest of the league.</p>
      <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-1">
        {series.map((s) => (
          <li key={s.team} className="flex items-center gap-2">
            <Dot color={colors[s.team]!} />
            {s.label}
          </li>
        ))}
      </ul>
      {/* Only with more than two teams can it be wider than a phone. */}
      <div
        className="mt-4 overflow-x-auto focus-visible:-outline-offset-2"
        {...(series.length > 2 && { role: "region", "aria-label": "Head to head scores", tabIndex: 0 })}
      >
        <table className="w-full border-collapse tabular-nums" style={{ minWidth: `${14 + 3 * series.length}rem` }}>
          <thead className="text-sm text-muted">
            <tr>
              <th scope="col" className="w-28 py-2 sm:w-32 text-left font-semibold">
                Score
              </th>
              <td aria-hidden />
              {series.map((s) => (
                <th key={s.team} scope="col" className="w-10 py-2 sm:w-12 text-right font-semibold" title={s.label}>
                  {s.team}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {metrics.map((name, m) => {
              const values = series.map((s) => s.values[m]!);
              const [low, high] = [Math.min(...values), Math.max(...values)];
              return (
                <tr key={name} className="border-t border-line">
                  <th scope="row" className="py-3 text-left font-semibold">
                    {name}
                  </th>
                  <td aria-hidden className="px-3">
                    <div className="relative h-4">
                      <div className="absolute inset-x-0 top-[7px] h-0.5 bg-line" />
                      <div
                        className="absolute top-[6px] h-1 bg-muted"
                        style={{ left: `${low}%`, width: `${high - low}%` }}
                      />
                      {series.map((s) => (
                        <span key={s.team} className="absolute -translate-x-1/2" style={{ left: `${s.values[m]}%` }}>
                          <Dot color={colors[s.team]!} />
                        </span>
                      ))}
                    </div>
                  </td>
                  {values.map((v, i) => (
                    <td key={i} className={`text-right ${v === high && low !== high ? "font-bold" : ""}`}>
                      {Math.round(v)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The ring keeps dark team colors visible on the dark theme. */
function Dot({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="block h-4 w-4 shrink-0 rounded-full border-2 border-panel ring-1 ring-ink/50"
      style={{ backgroundColor: color }}
    />
  );
}
