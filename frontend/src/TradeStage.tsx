import { millions, salaryTotal, type TeamResult } from "./results";

/** What each team gets, on its own color. Between two teams, the one gaining more value takes more of the width. */
export function TradeStage({ teams, colors }: { teams: TeamResult[]; colors: Record<string, string> }) {
  const total = teams.reduce((sum, t) => sum + t.getsValue, 0);
  const share = (t: TeamResult) =>
    teams.length === 2 && total > 0 ? Math.min(0.68, Math.max(0.32, t.getsValue / total)) : 1;
  return (
    <div className="flex flex-col text-white md:flex-row md:flex-wrap">
      {teams.map((t) => (
        <section
          key={t.key}
          className={`flex min-w-0 flex-col justify-between gap-6 p-5 sm:p-7 ${teams.length === 2 ? "md:min-h-72" : "md:min-w-64"}`}
          style={{ backgroundColor: colors[t.label], flex: `${share(t)} 1 0%` }}
        >
          <div>
            <h3 className="font-display text-3xl font-extrabold leading-none">{t.label} gets</h3>
            <p className="mt-1.5">
              {salarySum(t)}, {t.getsValue.toFixed(1)} in trade value
            </p>
          </div>
          <ul className={`font-display font-extrabold leading-none ${size(teams.length, t.gets.length)}`}>
            {t.gets.length === 0 && <li>Nothing</li>}
            {t.gets.map((p, i) => (
              <li key={i} className="mt-1 break-words">
                {String(p.player_name)}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function salarySum(t: TeamResult): string {
  if (t.getsUnknown.length === 0) return `${millions(t.getsMm)} in salary`;
  const total = salaryTotal(t.getsMm, t.getsUnknown);
  return total[0]!.toUpperCase() + total.slice(1);
}

function size(teams: number, assets: number): string {
  if (teams > 2 || assets > 4) return "text-3xl";
  if (assets > 2) return "text-4xl";
  return assets > 1 ? "text-5xl lg:text-6xl" : "text-6xl lg:text-7xl";
}
