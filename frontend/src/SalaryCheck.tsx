import type { SalaryRule } from "./api";
import { apronText, scaleText, type ApronScale } from "./apron";
import { ApronLadder } from "./ApronLadder";
import { gapText, millions, salaryTotal, type TeamResult } from "./results";

/** Where the trade leaves each team against the aprons, then its salary answer, with a bar for every rule that has a limit. */
export function SalaryCheck({
  teams,
  colors,
  aprons,
  disclaimer,
}: {
  teams: TeamResult[];
  colors: Record<string, string>;
  /** null for a season whose aprons are not published. */
  aprons: ApronScale | null;
  disclaimer: string;
}) {
  // One scale for every bar, so that lengths can be compared across teams.
  const scale = 1.12 * Math.max(...teams.flatMap((t) => t.rules.flatMap((r) => [r.salary_mm, r.limit_mm ?? 0])), 1);
  return (
    <section>
      <h2 className="heading">Salary</h2>
      {aprons ? (
        <>
          <ApronLadder teams={teams} colors={colors} scale={aprons} />
          <p className="sr-only">{scaleText(aprons)}</p>
          <p className="mt-3 max-w-prose text-sm text-muted">
            Salary counted against the aprons, before any trade bonus. The scale is the same for every team and does not start at $0.
          </p>
        </>
      ) : (
        <p className="mt-3 text-ink2">The aprons for this season are not published, so there is nothing to place the teams against.</p>
      )}
      <div className="mt-6 grid gap-x-16 gap-y-10 lg:grid-cols-2">
        {teams.map((t) => (
          <div key={t.key}>
            <h3 className={`font-display text-3xl font-extrabold leading-none ${tone(t.salaryOk)}`}>
              {t.label} {t.salaryOk === null ? "can't be decided" : t.salaryOk ? "passes" : "fails"}
            </h3>
            <p className="mt-2 text-ink2">
              {apronText(t.label, t.apron, [...t.sendsUnknown, ...t.getsUnknown], aprons !== null)}{" "}
              Sends {salaryTotal(t.sendsMm, t.sendsUnknown)} and gets {salaryTotal(t.getsMm, t.getsUnknown)}.
              {t.sendsUnknown.length + t.getsUnknown.length > 0 &&
                ` No salary on file for ${[...t.sendsUnknown, ...t.getsUnknown].join(", ")}.`}
            </p>
            {t.rules.map((r, i) => (
              <Rule key={i} rule={r} color={colors[t.label]!} scale={scale} />
            ))}
            {t.notes.map((n) => (
              <p key={n} className="mt-3 text-sm text-muted">
                {n}
              </p>
            ))}
          </div>
        ))}
      </div>
      <p className="mt-8 max-w-prose text-sm text-muted">{disclaimer}</p>
    </section>
  );
}

function Rule({ rule: r, color, scale }: { rule: SalaryRule; color: string; scale: number }) {
  const pct = (v: number) => `${(v / scale) * 100}%`;
  const limit = r.limit_mm;
  return (
    <div className="mt-6">
      <p>
        <a href={r.source} target="_blank" rel="noreferrer" className="-my-2.5 inline-block py-2.5 font-semibold text-accent underline">
          {r.name}
        </a>
        {r.players.length > 0 && ` for ${r.players.join(", ")}`}
      </p>
      {limit != null && r.players.length > 0 && (
        <>
          <div className="relative mt-3 h-8 bg-line" aria-hidden>
            <div
              className="absolute inset-y-0 left-0 ring-1 ring-inset ring-ink/20"
              style={{ width: pct(Math.min(r.salary_mm, limit)), backgroundColor: color }}
            />
            {r.salary_mm > limit && (
              <div
                className="absolute inset-y-0 bg-badfill"
                style={{ left: pct(limit), width: pct(r.salary_mm - limit) }}
              />
            )}
            <div className="absolute -inset-y-1.5 w-[3px] bg-ink" style={{ left: pct(limit) }} />
          </div>
          <p className="mt-2.5 font-semibold tabular-nums">
            {millions(r.salary_mm)} against a limit of {millions(limit)}
            {r.salary_mm > limit && <span className="text-bad">, {gapText(r.salary_mm - limit)} over</span>}
          </p>
        </>
      )}
      <p className="mt-1 max-w-prose text-sm text-muted">
        {r.text}
        {r.hard_cap ? ` Hard-caps the team at the ${r.hard_cap}.` : ""}
      </p>
    </div>
  );
}

function tone(ok: boolean | null): string {
  if (ok === null) return "text-wait";
  return ok ? "text-good" : "text-bad";
}
