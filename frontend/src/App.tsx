import { useEffect, useRef, useState } from "react";
import {
  analyzeTrade,
  getBrackets,
  getSeasonConfig,
  getTeams,
  reloadPool,
  type AnalysisResult,
  type ExceptionType,
} from "./api";
import { ResultsView } from "./ResultsView";
import { draftsFrom, shareHash, type LinkedTrade, type Seen, type SharedTrade, type TradeRequest } from "./share";
import { SeenThen, SharePanel } from "./SharePanel";
import { currentTheme, setTheme } from "./theme";
import { teamColors } from "./teamColors";
import { apronRoomId } from "./CapToolsInput";
import { emptyTeam, reloadCap, teamBody, type TeamDraft } from "./teamDraft";
import { TeamPanel } from "./TeamPanel";
import { assumedTeams, capState, stillMatches, waitingFor, type CapState } from "./tradeState";

/** The API takes at most this many. */
const MAX_TEAMS = 8;

export default function App({ shared, linkError }: { shared: SharedTrade | null; linkError: string }) {
  const [leagueYear, setLeagueYear] = useState(shared?.trade.league_year ?? 2025);
  /** Until the season is known, cap figures would load for the wrong one. A shared trade brings its own. */
  const [seasonKnown, setSeasonKnown] = useState(shared !== null);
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
  /** The last analysis, with the request it answers and each team's cap state then: the form may have changed since. */
  const [done, setDone] = useState<{
    request: TradeRequest | LinkedTrade;
    result: AnalysisResult;
    caps: Record<string, CapState>;
  } | null>(null);
  const results = useRef<HTMLDivElement>(null);
  /** Counts checks, so that a late answer never replaces a newer one. */
  const checks = useRef(0);
  const [seen, setSeen] = useState<Seen | null>(shared?.seen ?? null);

  useEffect(() => {
    getSeasonConfig()
      .then((c) => {
        if (!shared) setLeagueYear(c.league_year_end);
        setDataNote(staleDataNote(c));
      })
      .catch(() => {})
      .finally(() => setSeasonKnown(true));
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
    const check = ++checks.current;
    const isLatest = () => check === checks.current;
    setStatus("Running…");
    analyzeTrade(shared.trade)
      .then((result) => {
        if (isLatest()) setDone({ request: shared.trade, result, caps: {} });
      })
      .catch((e: Error) => {
        if (isLatest()) setError(`This shared trade cannot be checked any more. ${e.message}`);
      })
      .finally(() => {
        if (isLatest()) setStatus("");
      });
    return () => {
      checks.current++;
    };
  }, [shared]);

  // The form is long, so bring the answer into view. A shared link has its own note to read first.
  useEffect(() => {
    if (done && !seen) results.current?.scrollIntoView();
  }, [done]);

  const labels = drafts.map((d) => d.label);
  const colors = teamColors(labels);
  const unused = teams.filter((t) => !labels.includes(t));

  const change = (id: number, c: Partial<TeamDraft> | ((t: TeamDraft) => Partial<TeamDraft>)) =>
    setDrafts((ds) => ds.map((d) => (d.id === id ? { ...d, ...(typeof c === "function" ? c(d) : c) } : d)));

  const addTeam = () => {
    const code = unused[0];
    if (code) setDrafts((ds) => [...ds, emptyTeam(nextId.current++, code)]);
  };

  const waiting = seasonKnown ? waitingFor(drafts, leagueYear) : labels;
  const outdated = done !== null && !stillMatches(done.request, drafts, leagueYear, tradeDate);
  const canRun = teams.length >= 2 && !teamsLoading && waiting.length === 0;

  const run = async () => {
    if (waiting.length > 0) return;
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
    const check = ++checks.current;
    const caps = Object.fromEntries(drafts.map((d) => [d.label, capState(d, leagueYear)]));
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
      if (check !== checks.current) return;
      setDone({ request, result, caps });
      // Keep the trade in the address, so reloading the page or copying the address keeps it too.
      const hash = await shareHash(request, result);
      if (check !== checks.current) return;
      window.history.replaceState(null, "", hash);
      setStatus("");
    } catch (e) {
      if (check !== checks.current) return;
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
    <div className="min-h-screen">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 sm:px-8">
          <h1 className="font-display text-3xl font-extrabold leading-none">Trade Emulator</h1>
          <p className="mr-auto text-sm text-muted">Check a mock trade against the salary rules and see who it favors.</p>
          <ThemeButton />
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
        <section>
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
            <div>
              <h2 className="heading">Build a trade</h2>
              <p className="mt-1.5 text-sm text-muted">
                Roster multi-select or manual lines:{" "}
                <code className="rounded-md border border-line bg-field px-1.5 py-0.5 text-[11px] text-accent">
                  Name|TEAM
                </code>{" "}
                ·{" "}
                <code className="rounded-md border border-line bg-field px-1.5 py-0.5 text-[11px] text-accent">
                  id:2544
                </code>
              </p>
              <p className="mt-2 text-xs text-muted">
                <span className="font-medium text-ink2">Season end year</span> filters draft picks to future classes
                only.
              </p>
              {dataNote && (
                <p className="mt-2 text-xs text-wait" role="status">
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
                className="rounded-md border border-line bg-field px-3 py-2.5 text-sm text-ink outline-none ring-accent/20 transition focus:border-accent/40 focus:ring-2"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium text-muted">Season end year (pick TV)</span>
              <input
                type="number"
                value={leagueYear}
                onChange={(e) => setLeagueYear(parseInt(e.target.value, 10) || 2025)}
                className="w-28 rounded-md border border-line bg-field px-3 py-2.5 text-sm text-ink outline-none ring-accent/20 transition focus:border-accent/40 focus:ring-2"
              />
            </label>
          </div>

          <div className="mt-8 grid gap-8 lg:grid-cols-2">
            {drafts.map((d) => (
              <TeamPanel
                key={d.id}
                color={colors[d.label]!}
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
              className="mt-6 w-full rounded-md border border-dashed border-line px-5 py-4 text-sm font-medium text-accent transition hover:border-accent/40 hover:bg-panel"
            >
              + Add another team
            </button>
          )}

          <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-line pt-6">
            <button
              type="button"
              disabled={!canRun}
              onClick={() => void run()}
              className="rounded-md bg-action px-6 py-3 text-base font-semibold text-onaction transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Run analysis
            </button>
            <button
              type="button"
              onClick={() => void onReload()}
              className="rounded-md border border-line bg-field px-5 py-3 text-sm font-medium text-ink2 transition hover:border-muted hover:bg-panel"
            >
              Reload data
            </button>
            {waiting.length > 0 && (
              <span className="text-sm text-muted">Waiting for cap figures: {waiting.join(", ")}</span>
            )}
            {outdated && <span className="text-sm text-wait">You changed the trade. The verdict below is out of date.</span>}
            {status && <span className="text-sm text-muted">{status}</span>}
            {error && (
              <span className="text-sm text-bad" role="alert">
                {error}
              </span>
            )}
          </div>
        </section>

        {seen && <SeenThen seen={seen} result={done?.result ?? null} />}

        {done && (
          <div ref={results} className="mt-12 scroll-mt-4">
            <ResultsView
              data={done.result}
              outdated={outdated ? { canRun, onRun: () => void run() } : undefined}
              assumed={assumedTeams(done.request).map((team) => {
                const draft = drafts.find((d) => d.label === team);
                const then = done.caps[team];
                const state = draft && capState(draft, leagueYear);
                return {
                  team,
                  why: then === "failed" ? "did not load" : then === "missing" ? "are not in the cap sheet" : "were not entered",
                  onReload: draft && state !== "missing" && state !== "loading" ? () => change(draft.id, reloadCap) : undefined,
                  onEnter: draft && (() => document.getElementById(apronRoomId(team))?.focus()),
                };
              })}
              share={<SharePanel request={done.request} result={done.result} />}
            />
          </div>
        )}

        <footer className="mt-16 border-t border-line pt-8 text-center text-[11px] text-muted">
          Illustrative analytics only. Not legal or financial advice.
        </footer>
      </main>
    </div>
  );
}

function ThemeButton() {
  const [theme, show] = useState(currentTheme);
  const other = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={() => {
        setTheme(other);
        show(other);
      }}
      className="min-h-11 rounded-md px-3 text-sm font-semibold text-accent hover:bg-panel"
    >
      {other === "dark" ? "Dark theme" : "Light theme"}
    </button>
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
