import { useEffect, useRef, useState } from "react";
import {
  analyzeTrade,
  getBrackets,
  getMlMetrics,
  getSeasonConfig,
  getTeams,
  reloadPool,
  type AnalysisResult,
  type ExceptionType,
} from "./api";
import { ResultsView } from "./ResultsView";
import { draftsFrom, shareHash, type LinkedTrade, type Seen, type SharedTrade, type TradeRequest } from "./share";
import { SeenThen, SharePanel } from "./SharePanel";
import { emptyTeam, teamBody, TeamPanel, type TeamDraft } from "./TeamPanel";

/** The API takes at most this many. */
const MAX_TEAMS = 8;

export default function App({ shared, linkError }: { shared: SharedTrade | null; linkError: string }) {
  const [leagueYear, setLeagueYear] = useState(shared?.trade.league_year ?? 2025);
  const [dataNote, setDataNote] = useState("");
  const [brackets, setBrackets] = useState<
    Array<{ id: string; short_label: string; rule: string }>
  >([]);
  const [teams, setTeams] = useState<string[]>([]);
  const [teamsLoading, setTeamsLoading] = useState(true);

  const [drafts, setDrafts] = useState<TeamDraft[]>(() =>
    shared ? draftsFrom(shared) : [emptyTeam(0, "OKC"), emptyTeam(1, "DEN")],
  );
  const nextId = useRef(drafts.length);
  const [exceptionTypes, setExceptionTypes] = useState<ExceptionType[]>([]);
  const [tradeDate, setTradeDate] = useState(shared?.trade.trade_date ?? "");

  const [status, setStatus] = useState("");
  const [error, setError] = useState(linkError);
  /** The last analysis, with the request it answers: the form may have changed since. */
  const [done, setDone] = useState<{ request: TradeRequest | LinkedTrade; result: AnalysisResult } | null>(null);
  const [seen, setSeen] = useState<Seen | null>(shared?.seen ?? null);
  const [mlMetricsAvailable, setMlMetricsAvailable] = useState(false);

  useEffect(() => {
    getMlMetrics()
      .then((m) => setMlMetricsAvailable(m.available === true))
      .catch(() => setMlMetricsAvailable(false));
  }, []);

  useEffect(() => {
    getSeasonConfig()
      .then((c) => {
        if (!shared) setLeagueYear(c.league_year_end);
        setDataNote(staleDataNote(c));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    getBrackets()
      .then((b) => {
        setBrackets(b.brackets);
        setExceptionTypes(b.exceptions);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setTeamsLoading(true);
    getTeams()
      .then(({ teams: list }) => {
        setTeams(list);
        setDrafts((ds) => onKnownTeams(ds, list));
      })
      .catch(() => setTeams([]))
      .finally(() => setTeamsLoading(false));
  }, []);

  /** Answer a shared trade as the link has it, even if the form can no longer offer all of it. */
  useEffect(() => {
    if (!shared) return;
    let stale = false;
    setStatus("Running…");
    analyzeTrade(shared.trade)
      .then((result) => {
        if (!stale) setDone({ request: shared.trade, result });
      })
      .catch((e: Error) => {
        if (!stale) setError(`This shared trade cannot be checked any more. ${e.message}`);
      })
      .finally(() => {
        if (!stale) setStatus("");
      });
    return () => {
      stale = true;
    };
  }, [shared]);

  const labels = drafts.map((d) => d.label);
  const unused = teams.filter((t) => !labels.includes(t));

  const change = (id: number, c: Partial<TeamDraft> | ((t: TeamDraft) => Partial<TeamDraft>)) =>
    setDrafts((ds) => ds.map((d) => (d.id === id ? { ...d, ...(typeof c === "function" ? c(d) : c) } : d)));

  const addTeam = () => {
    const code = unused[0];
    if (code) setDrafts((ds) => [...ds, emptyTeam(nextId.current++, code)]);
  };

  const run = async () => {
    if (teams.length < 2) {
      setError("Select two different teams to run a trade.");
      return;
    }
    let sides;
    try {
      sides = drafts.map((d) => teamBody(d, labels.filter((l) => l !== d.label), exceptionTypes));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    if (sides.every((s) => s.players.length === 0)) {
      setError("Add at least one player using the roster list and/or manual lines.");
      return;
    }
    setError("");
    setStatus("Running…");
    setDone(null);
    setSeen(null);
    try {
      const [team_a, team_b, ...more_teams] = sides;
      const request: TradeRequest = {
        league_year: leagueYear,
        trade_date: tradeDate || null,
        team_a: team_a!,
        team_b: team_b!,
        more_teams,
      };
      const result = await analyzeTrade(request);
      setDone({ request, result });
      // Keep the trade in the address, so reloading the page or copying the address keeps it too.
      window.history.replaceState(null, "", await shareHash(request, result));
      setStatus("");
    } catch (e) {
      setStatus("");
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const onReload = async () => {
    setError("");
    setStatus("Reloading CSV…");
    try {
      await reloadPool();
      const { teams: list } = await getTeams();
      setTeams(list);
      setDrafts((ds) => onKnownTeams(ds, list));
      setStatus("Cache cleared. Next analysis loads fresh data.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("");
    }
  };

  return (
    <div className="min-h-screen bg-app-gradient">
      <header className="relative overflow-hidden border-b border-white/[0.07] bg-gradient-to-b from-surface via-[#0c0e14] to-canvas">
        <div
          className="pointer-events-none absolute inset-0 bg-hero-shine opacity-90"
          aria-hidden
        />
        <div className="pointer-events-none absolute inset-0 bg-[url('data:image/svg+xml,%3Csvg width=\'72\' height=\'72\' viewBox=\'0 0 72 72\' xmlns=\'http://www.w3.org/2000/svg\'%3E%3Cg fill=\'none\' fill-rule=\'evenodd\'%3E%3Cg fill=\'%23ffffff\' fill-opacity=\'0.025\'%3E%3Cpath d=\'M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z\'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E')]" />
        <div className="relative mx-auto max-w-6xl px-4 py-12 sm:px-6">
          <div className="flex flex-wrap items-start justify-between gap-8">
            <div className="max-w-xl">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-gradient-to-br from-accent/20 to-sideb/15 shadow-[0_0_24px_-4px_rgba(56,189,248,0.4)]">
                  <span className="text-lg font-bold text-gradient-brand" aria-hidden>
                    T
                  </span>
                </span>
                <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-accent">
                  NBA · trade desk
                </p>
              </div>
              <h1 className="mt-4 text-3xl font-bold tracking-tight text-ink sm:text-4xl sm:leading-tight">
                Professional <span className="text-gradient-brand">Trade Analyzer</span>
              </h1>
              <p className="mt-3 text-sm leading-relaxed text-muted">
                Salary-matching checks, pick trade value, roster-aware packaging, and balance notes—modeled on your player
                pool.
                {mlMetricsAvailable && (
                  <span className="mt-2 block text-accentdim">
                    Offline ML scores (PIE regression) are merged into the pool—compare heuristic vs ML columns in
                    results.
                  </span>
                )}
              </p>
            </div>
            <div className="w-full max-w-sm rounded-2xl border border-white/[0.08] bg-surface2/80 px-5 py-4 text-xs shadow-card backdrop-blur-md sm:w-auto">
              <p className="font-semibold uppercase tracking-wide text-ink2">Local stack</p>
              <p className="mt-2 font-mono text-[11px] leading-relaxed text-muted">
                <span className="text-accentdim">api</span> uvicorn webapp:app —port 8000
                <br />
                <span className="text-sideb">ui</span> npm run dev → :5173
              </p>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <section className="rounded-2xl border border-white/[0.06] bg-surface/75 p-6 shadow-lift backdrop-blur-xl sm:p-8">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
            <div>
              <h2 className="text-lg font-semibold tracking-tight text-ink">Build trade</h2>
              <p className="mt-1.5 text-sm text-muted">
                Roster multi-select or manual lines:{" "}
                <code className="rounded-md border border-white/10 bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-accent">
                  Name|TEAM
                </code>{" "}
                ·{" "}
                <code className="rounded-md border border-white/10 bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-accent">
                  id:2544
                </code>
              </p>
              <p className="mt-2 text-xs text-muted">
                <span className="font-medium text-ink2">Season end year</span> filters draft picks to future classes
                only.
              </p>
              {dataNote && (
                <p className="mt-2 text-xs text-amber-300" role="status">
                  {dataNote}
                </p>
              )}
            </div>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-muted">Trade date (blank for today)</span>
              <input
                type="date"
                value={tradeDate}
                onChange={(e) => setTradeDate(e.target.value)}
                className="rounded-xl border border-line bg-elevated px-3 py-2.5 font-mono text-sm text-ink shadow-inset outline-none ring-accent/20 transition [color-scheme:dark] focus:border-accent/40 focus:ring-2"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-muted">Season end year (pick TV)</span>
              <input
                type="number"
                value={leagueYear}
                onChange={(e) => setLeagueYear(parseInt(e.target.value, 10) || 2025)}
                className="w-28 rounded-xl border border-line bg-elevated px-3 py-2.5 font-mono text-sm text-ink shadow-inset outline-none ring-accent/20 transition focus:border-accent/40 focus:ring-2"
              />
            </label>
          </div>

          <div className="mt-8 grid gap-8 lg:grid-cols-2">
            {drafts.map((d, i) => (
              <TeamPanel
                key={d.id}
                index={i}
                value={d}
                onChange={(c) => change(d.id, c)}
                onTeam={(code) => {
                  if (code !== d.label) change(d.id, { ...emptyTeam(d.id, code), bracket: d.bracket });
                }}
                onRemove={drafts.length > 2 ? () => setDrafts((ds) => ds.filter((x) => x.id !== d.id)) : undefined}
                teamOptions={teams.filter((t) => t === d.label || !labels.includes(t))}
                teamsLoading={teamsLoading}
                others={labels.filter((l) => l !== d.label)}
                brackets={brackets}
                exceptionTypes={exceptionTypes}
                leagueYear={leagueYear}
              />
            ))}
          </div>
          {drafts.length < MAX_TEAMS && unused.length > 0 && (
            <button
              type="button"
              onClick={addTeam}
              className="mt-6 w-full rounded-2xl border border-dashed border-white/15 px-5 py-4 text-sm font-medium text-accent transition hover:border-accent/40 hover:bg-white/[0.02]"
            >
              + Add another team
            </button>
          )}

          <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-line pt-6">
            <button
              type="button"
              disabled={teams.length < 2 || teamsLoading}
              onClick={() => void run()}
              className="rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 px-6 py-3 text-sm font-semibold text-slate-950 shadow-[0_0_20px_-4px_rgba(56,189,248,0.55)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Run analysis
            </button>
            <button
              type="button"
              onClick={() => void onReload()}
              className="rounded-xl border border-white/10 bg-elevated px-5 py-3 text-sm font-medium text-ink2 shadow-inset transition hover:border-white/15 hover:bg-surface2"
            >
              Reload data
            </button>
            {status && <span className="text-sm text-muted">{status}</span>}
            {error && (
              <span className="text-sm text-red-400" role="alert">
                {error}
              </span>
            )}
          </div>
        </section>

        {seen && <SeenThen seen={seen} result={done?.result ?? null} />}

        {done && (
          <div className="mt-12">
            <div className="mb-6 flex items-center gap-3">
              <span className="h-px flex-1 bg-gradient-to-r from-transparent via-line to-transparent" />
              <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Analysis</h2>
              <span className="h-px flex-1 bg-gradient-to-r from-transparent via-line to-transparent" />
            </div>
            <SharePanel request={done.request} result={done.result} />
            <div className="mt-6">
              <ResultsView data={done.result} />
            </div>
          </div>
        )}

        <footer className="mt-16 border-t border-white/[0.05] pt-8 text-center text-[11px] text-muted">
          Illustrative analytics only. Not legal or financial advice.
        </footer>
      </main>
    </div>
  );
}

/** Swap out any team the player data does not have, without repeating one. */
function onKnownTeams(drafts: TeamDraft[], known: string[]): TeamDraft[] {
  if (known.length < drafts.length) return drafts;
  const used = new Set(drafts.map((d) => d.label));
  return drafts.map((d) => {
    if (known.includes(d.label)) return d;
    const code = known.find((t) => !used.has(t))!;
    used.add(code);
    return emptyTeam(d.id, code);
  });
}

/** Empty when the data matches the current season or its season was not recorded. */
function staleDataNote(c: Awaited<ReturnType<typeof getSeasonConfig>>): string {
  const old = [
    c.stats_season && c.stats_season !== c.nba_season_id ? `stats are from ${c.stats_season}` : "",
    c.salary_season && c.salary_season !== c.league_year_id ? `salaries are from ${c.salary_season}` : "",
  ].filter(Boolean);
  return old.length > 0 ? `It is now ${c.league_year_id}, but player ${old.join(" and ")}.` : "";
}
