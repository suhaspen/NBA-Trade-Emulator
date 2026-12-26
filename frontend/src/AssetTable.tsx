import { Fragment, useState } from "react";
import type { PlayerForecast } from "./api";
import { decimal, salaryText, type Asset } from "./results";

/** What changes hands. A player's row opens to show the numbers behind the value. */
export function AssetTable({ assets, colors }: { assets: Asset[]; colors: Record<string, string> }) {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const toggle = (i: number) =>
    setOpen((was) => {
      const now = new Set(was);
      if (!now.delete(i)) now.add(i);
      return now;
    });
  return (
    <section>
      <h2 className="heading">What changes hands</h2>
      <p className="mt-2 text-muted">Open a player for the stats and scores behind the value.</p>
      <table className="mt-4 w-full border-collapse text-right tabular-nums">
        <thead className="text-sm text-muted">
          <tr>
            <th scope="col" className="py-2 text-left font-semibold">Asset</th>
            <th scope="col" className="py-2 pl-3 text-left font-semibold">Goes to</th>
            <th scope="col" className="hidden py-2 pl-3 font-semibold sm:table-cell">Age</th>
            <th scope="col" className="py-2 pl-3 font-semibold">Salary</th>
            <th scope="col" className="hidden py-2 pl-3 font-semibold sm:table-cell">Years left</th>
            <th scope="col" className="py-2 pl-3 font-semibold">Value</th>
          </tr>
        </thead>
        <tbody>
          {assets.map((p, i) => {
            const player = p.asset_type === "player";
            const shown = open.has(i);
            return (
              <Fragment key={i}>
                <tr className="border-t border-line">
                  <th scope="row" className="text-left font-semibold">
                    {player ? (
                      <button
                        type="button"
                        aria-expanded={shown}
                        aria-controls={`asset-${i}`}
                        onClick={() => toggle(i)}
                        className="flex min-h-12 items-center gap-2 text-left"
                      >
                        <svg width="12" height="12" viewBox="0 0 12 12" className={`shrink-0 text-accent ${shown ? "rotate-90" : ""}`} aria-hidden>
                          <path d="M4 1.5 8.5 6 4 10.5" fill="none" stroke="currentColor" strokeWidth="2" />
                        </svg>
                        {String(p.player_name)}
                      </button>
                    ) : (
                      <span className="flex min-h-12 items-center pl-5">{String(p.player_name)}</span>
                    )}
                  </th>
                  <td className="pl-3 text-left">
                    <span className="inline-block px-2 py-0.5 ring-1 ring-white/25 text-sm font-semibold text-white" style={{ backgroundColor: colors[String(p.to)] }}>
                      {String(p.to)}
                    </span>
                  </td>
                  <td className="hidden pl-3 sm:table-cell">{decimal(p.age, 0)}</td>
                  <td className={`pl-3 ${player && p.salary_known === false && !p.two_way ? "text-wait" : ""}`}>{salaryText(p)}</td>
                  <td className="hidden pl-3 sm:table-cell">{decimal(p.contract_years_remaining, 0)}</td>
                  <td className="pl-3 font-bold">{decimal(p.trade_value_score)}</td>
                </tr>
                {player && (
                  <tr id={`asset-${i}`} hidden={!shown}>
                    <td colSpan={6} className="pb-5 text-left">
                      <Details p={p} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Details({ p }: { p: Asset }) {
  const from = (p.forecast as PlayerForecast | null | undefined)?.starts_from;
  const facts: Array<[string, string]> = [
    ["Comes from", String(p.side)],
    ["Age", decimal(p.age, 0)],
    ["Years left", decimal(p.contract_years_remaining, 0)],
    ["Points", decimal(p.pts)],
    ["Assists", decimal(p.ast)],
    ["Rebounds", decimal(p.reb)],
    ["Talent score", decimal(p.talent_score)],
    ["Contract score", decimal(p.contract_value_score)],
    ["Worth at this season's rates", typeof p.worth_mm === "number" ? `$${p.worth_mm.toFixed(1)}M` : "—"],
    ["Salary used for matching", typeof p.aggregation_salary_mm === "number" ? `$${p.aggregation_salary_mm.toFixed(2)}M` : "—"],
    ["Second model's score", decimal(p.ml_value_score)],
    ["Both models averaged", decimal(p.trade_value_hybrid)],
  ];
  return (
    <div className="bg-panel p-4">
      {p.stats_season ? (
        <p className="mb-3 text-sm text-wait">Not played this season, so these are {String(p.stats_season)} stats.</p>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4 lg:grid-cols-6">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-sm text-muted">{name}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {from && <p className="mt-3 text-sm text-muted">Forecast based on play through {from}.</p>}
    </div>
  );
}
