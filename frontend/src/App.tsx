import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import {
  analyzeTrade,
  getBrackets,
  getSeasonConfig,
  getTeams,
  type AnalysisResult,
  type ExceptionType,
} from "./api";
import { apronScale } from "./apron";
import { apronRoomId, type CapTools } from "./capTools";
import { sentCash, type DealAsset } from "./dealAssets";
import { DealBar, type DealTeam } from "./DealBar";
import { DealMap, mapItemId } from "./DealMap";
import { EMPTY_FACE, nextFace, readForm, type Progress } from "./dealState";
import { actionNames, addFix, planFix, removeFix, stillThere, type AppliedFix, type FixAction } from "./fixes";
import { assetId } from "./mapAssets";
import type { WalletCheck } from "./ExceptionWallet";
import type { PickSheet } from "./timelinePicks";
import { PickTimeline } from "./PickTimeline";
import { headline, teamResults } from "./results";
import { ResultsView } from "./ResultsView";
import { draftsFrom, shareHash, type SharedTrade } from "./share";
import { sameAnswer, SeenThen, SharePanel } from "./SharePanel";
import { teamColors } from "./teamColors";
import { afterTeamChange, emptyTeam, focusTeam, reloadCap, type TeamDraft } from "./teamDraft";
import { TeamPanel } from "./TeamPanel";
import { TeamSwitcher } from "./TeamSwitcher";
import { currentTheme, setTheme } from "./theme";
import { seasonName, TradeSettings } from "./TradeSettings";
import { assumedTeams, capState, stillMatches, waitingFor } from "./tradeState";
import { useKeepFocusInView } from "./useKeepFocusInView";
import { usePicks } from "./usePicks";
import { useTradeCheck } from "./useTradeCheck";
import { VersionCompare } from "./VersionCompare";
import { answerFrom, versions, type Version } from "./versions";

/** The API takes at most this many. */
const MAX_TEAMS = 8;

const COLUMNS: Record<number, string> = {
  2: "lg:grid-cols-2",
  3: "lg:grid-cols-3",
  4: "lg:grid-cols-2",
  5: "lg:grid-cols-3",
  6: "lg:grid-cols-3",
  7: "lg:grid-cols-3",
  8: "lg:grid-cols-3",
};

/** A form without an answer yet, which no link can hold. */
export type KeptForm = { drafts: TeamDraft[]; leagueYear: number; tradeDate: string };

/**
 * Kept with the address. `own` when this app put the trade there, `version` when it is a saved one, by name,
 * and `form` when a saved version was opened before the trade in the form had its answer.
 */
export type AddressState = { own?: true; version?: string; form?: KeptForm } | null;

export default function App({
  shared,
  linkError,
  kept,
  onOpenVersion,
  arriving = false,
}: {
  shared: SharedTrade | null;
  linkError: string;
  /** The form to go on with, when going back to one that had no answer yet. */
  kept?: KeptForm;
  /** Starts the app again on a saved version. */
  onOpenVersion: (version: Version) => void;
  /** The page was just replaced by opening a version. */
  arriving?: boolean;
}) {
  const [leagueYear, setLeagueYear] = useState(shared?.trade.league_year ?? kept?.leagueYear ?? 2025);
  /** The season and the list of teams. Until they are in, a check could be for the wrong season. */
  const [start, setStart] = useState<{ state: "loading" | "ready" | "failed"; try: number }>({ state: "loading", try: 0 });
  const [currentYear, setCurrentYear] = useState<number | null>(null);
  const [dataNote, setDataNote] = useState("");
  const [brackets, setBrackets] = useState<
    Array<{ id: string; short_label: string; rule: string }>
  >([]);
  const [teams, setTeams] = useState<string[]>([]);

  const [drafts, setDrafts] = useState<TeamDraft[]>(() =>
    shared ? draftsFrom(shared) : kept ? draftsKept(kept) : [emptyTeam(0, "OKC"), emptyTeam(1, "DEN")],
  );
  const nextId = useRef(Math.max(...drafts.map((d) => d.id)) + 1);
  /** What each team sends, named, by draft id. The team forms know the names. */
  const [sent, setSent] = useState<Record<number, DealAsset[]>>({});
  /** The asset highlighted in the deal map. */
  const [mapped, setMapped] = useState<string | null>(null);
  const mapHeading = useRef<HTMLHeadingElement>(null);
  /** The team whose form shows on a small screen. */
  const [shownId, setShownId] = useState(drafts[0]!.id);
  /** What the app itself took out of the trade, and why. */
  const [notice, setNotice] = useState("");
  const build = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLElement>(null);
  useKeepFocusInView(main);
  const [exceptionTypes, setExceptionTypes] = useState<ExceptionType[]>([]);
  const [tradeDate, setTradeDate] = useState(shared?.trade.trade_date ?? kept?.tradeDate ?? "");
  const [dateUnfinished, setDateUnfinished] = useState(false);

  /** Today's answer to the trade exactly as the link has it, even if the form can no longer offer all of it. */
  const [linked, setLinked] = useState<{ now: AnalysisResult | null; error: string }>({ now: null, error: "" });
  /** The address as it was opened. Its state tells a reload or a saved version from a link. */
  const [opened] = useState(() => ({ hash: window.location.hash, state: window.history.state as AddressState }));
  const saved = useSyncExternalStore(versions.subscribe, versions.get);
  const reasons = useRef<HTMLHeadingElement>(null);
  /** What the suggestion buttons added, oldest first. */
  const [applied, setApplied] = useState<AppliedFix[]>([]);
  const nextFix = useRef(0);
  // One that was taken out by hand must not come back if its assets do.
  useEffect(() => {
    setApplied((all) => (all.every((f) => stillThere(drafts, f)) ? all : all.filter((f) => stillThere(drafts, f))));
  }, [drafts]);

  useEffect(() => {
    let stale = false;
    Promise.all([getSeasonConfig(), getTeams()])
      .then(([c, { teams: list }]) => {
        if (stale) return;
        if (!shared && !kept) setLeagueYear(c.league_year_end);
        setCurrentYear(c.league_year_end);
        setDataNote(staleDataNote(c));
        setTeams(list);
        setDrafts((ds) => onKnownTeams(ds, list));
        setStart((s) => ({ ...s, state: "ready" }));
      })
      .catch(() => !stale && setStart((s) => ({ ...s, state: "failed" })));
    return () => {
      stale = true;
    };
  }, [start.try]);

  useEffect(() => {
    getBrackets()
      .then((b) => {
        setBrackets(b.brackets);
        setExceptionTypes(b.exceptions);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!shared) return;
    const controller = new AbortController();
    analyzeTrade(shared.trade, controller.signal)
      .then((now) => setLinked({ now, error: "" }))
      .catch((e: Error) => !controller.signal.aborted && setLinked({ now: null, error: e.message }));
    return () => controller.abort();
  }, [shared]);

  const labels = drafts.map((d) => d.label);
  const colors = teamColors(labels);
  const unused = teams.filter((t) => !labels.includes(t));
  const shown = drafts.find((d) => d.id === shownId) ?? drafts[0]!;

  const change = (id: number, c: Partial<TeamDraft> | ((t: TeamDraft) => Partial<TeamDraft>)) =>
    setDrafts((ds) => ds.map((d) => (d.id === id ? { ...d, ...(typeof c === "function" ? c(d) : c) } : d)));

  const { sheets: pickSheets, reload: reloadPicks } = usePicks(drafts, leagueYear, change, (names) =>
    setNotice(`${listed(names)} ${names.length > 1 ? "are" : "is"} not offered in the ${seasonName(leagueYear)} season, so no longer in the trade.`),
  );

  const addTeam = () => {
    const code = unused[0];
    if (!code) return;
    const id = nextId.current++;
    flushSync(() => {
      setNotice("");
      setDrafts((ds) => [...ds, emptyTeam(id, code)]);
      setShownId(id);
    });
    // The button is gone once no other team can join.
    if (drafts.length + 1 >= MAX_TEAMS || unused.length === 1) focusTeam(code);
  };

  /** What the other teams have to do with one that leaves the trade or is swapped for `next`. */
  const withoutTeam = (ds: TeamDraft[], gone: string, next: string | null) =>
    ds.map((d) =>
      d.label === gone ? d : afterTeamChange(d, ds.map((x) => x.label).filter((l) => l !== d.label), gone, next),
    );
  const swapTeam = (d: TeamDraft, code: string) => {
    if (code === d.label) return;
    setNotice("");
    setDrafts((ds) =>
      withoutTeam(ds, d.label, code).map((x) => (x.id === d.id ? { ...emptyTeam(d.id, code), bracket: d.bracket } : x)),
    );
  };
  const removeTeam = (d: TeamDraft) => {
    const lost = drafts.flatMap((from) =>
      from.id === d.id
        ? []
        : [...(sent[from.id] ?? []), ...sentCash(from, labels.filter((l) => l !== from.label))].filter((a) => a.to === d.label),
    );
    const names = lost.map((a) => a.name);
    setNotice(
      names.length > 0
        ? `${listed(names)} ${names.length > 1 ? "were" : "was"} going to ${d.label}, so no longer in the trade.`
        : "",
    );
    setDrafts((ds) => withoutTeam(ds, d.label, null).filter((x) => x.id !== d.id));
    build.current?.focus();
  };

  const form = readForm(drafts, {
    leagueYear,
    tradeDate,
    dateUnfinished,
    types: exceptionTypes,
    waiting: start.state === "ready" ? waitingFor(drafts, leagueYear) : labels,
  });
  const caps = Object.fromEntries(drafts.map((d) => [d.label, capState(d, leagueYear)]));
  const check = useTradeCheck(form, caps, (request) => stillMatches(request, drafts, leagueYear, tradeDate));
  const { done, slow } = check;
  const progress: Progress =
    start.state === "failed" ? { kind: "failed", message: "The season and teams did not load." } : check.progress;
  const settled = progress.kind === "settled";
  const retry = () =>
    start.state === "failed" ? setStart((s) => ({ state: "loading", try: s.try + 1 })) : check.retry();

  const isLinked = shared !== null && stillMatches(shared.trade, drafts, leagueYear, tradeDate);
  const sameAsLink = shared !== null && linked.now !== null && sameAnswer(shared.seen, linked.now);

  // Keep the checked trade in the address, so reloading the page or copying the address keeps it too.
  const isEmpty = form.kind === "empty";
  useEffect(() => {
    const put = (hash: string, state: AddressState) =>
      window.history.replaceState(state, "", hash || window.location.pathname + window.location.search);
    if (isEmpty && !linkError) put("", null);
    if (!settled || !done) return;
    if (isLinked) return put(opened.hash, opened.state);
    let stale = false;
    void shareHash(done.request, done.result).then((hash) => !stale && put(hash, { own: true }));
    return () => {
      stale = true;
    };
  }, [isEmpty, settled, done, isLinked]);

  const results = done && teamResults(done.result);
  const aprons = done && apronScale(done.result.salary, results!.map((t) => t.apron));
  const assumed = done ? assumedTeams(done.request) : [];
  const verdict = done && {
    status: done.result.trade_rules.status,
    text: headline(done.result, results!),
    detail: assumed.length > 0 ? `Assumes ${listed(assumed)} ${assumed.length > 1 ? "stay" : "stays"} below the first apron` : "",
  };
  const lastFace = useRef(EMPTY_FACE);
  const face = (lastFace.current = nextFace(lastFace.current, progress, slow, verdict));

  const dealTeams = drafts.map((d): DealTeam => {
    const result = results?.find((t) => t.label === d.label);
    const incoming = drafts.flatMap((from) => {
      const others = labels.filter((l) => l !== from.label);
      return [...(sent[from.id] ?? []), ...sentCash(from, others)].filter((a) => a.to === d.label).map((a) => a.name);
    });
    return {
      label: d.label,
      color: colors[d.label]!,
      // The check knows who a typed name stands for.
      gets: settled && result ? result.gets.map((p) => String(p.player_name)) : incoming,
      salary:
        result && (settled || progress.kind === "checking")
          ? {
              in: result.getsMm,
              inUnknown: result.getsUnknown.length > 0,
              out: result.sendsMm,
              outUnknown: result.sendsUnknown.length > 0,
              muted: !settled,
              apron: aprons ? { ...result.apron, scale: aprons } : undefined,
            }
          : undefined,
    };
  });

  /** What the check says about a team's exceptions. Nothing unless it answers this trade, or the one just before it. */
  const walletCheck = (team: string): WalletCheck | undefined => {
    const result = results?.find((t) => t.label === team);
    if (!done || !result || !(settled || progress.kind === "checking")) return;
    return {
      states: done.result.salary[`${result.key}_exceptions`] ?? [],
      rules: result.rules,
      assumed: assumed.includes(team),
      muted: !settled,
    };
  };

  const showReasons = () => {
    reasons.current?.scrollIntoView();
    reasons.current?.focus({ preventScroll: true });
  };

  const showMap = () => {
    mapHeading.current?.scrollIntoView();
    mapHeading.current?.focus({ preventScroll: true });
  };

  /** Selects one of a team's assets in the deal map and moves focus to it. */
  const changeInMap = (id: string) => {
    flushSync(() => setMapped(id));
    document.getElementById(mapItemId(id))?.focus();
  };

  const fixNames = (action: FixAction) =>
    actionNames(action, (id) => picksOf(pickSheets[action.from]).find((p) => p.id === id)?.label);
  const applyFix = (action: FixAction) => {
    const names = fixNames(action);
    const fix = planFix(drafts, action, nextFix.current++, `${action.from} now also sends ${names} to ${action.to}.`);
    if (!fix) return;
    change(fix.draftId, (t) => addFix(t, fix));
    setApplied((all) => [...all, fix]);
  };
  const undoFix = (fix: AppliedFix) => {
    change(fix.draftId, (t) => removeFix(t, fix));
    setApplied((all) => all.filter((f) => f.id !== fix.id));
    reasons.current?.focus();
  };

  /** The field is behind "Edit figures", and a small screen may hide the whole form. */
  const enterRoom = (draft: TeamDraft) => {
    flushSync(() => setShownId(draft.id));
    const field = document.getElementById(apronRoomId(draft.label));
    field?.closest("details")?.setAttribute("open", "");
    field?.focus();
  };

  // A saved trade always has a date. A blank one in the form means the day of the check.
  const day = tradeDate || done?.result.trade_rules.trade_date || "";
  const compareVersions = (
    <VersionCompare
      {...saved}
      inForm={saved.versions.find((v) => stillMatches(v.trade, drafts, leagueYear, day))?.number}
      now={settled && done ? answerFrom(done.request, done.result) : null}
      state={settled ? "ready" : progress.kind === "checking" ? "checking" : progress.kind === "empty" ? "empty" : "unanswered"}
      onSave={(replaces) => versions.save(done!.request, done!.result, replaces)}
      onOpen={(version) => {
        // The address only follows trades that have an answer, so keep any other form with it for "Back".
        if (!settled && !isEmpty) {
          const state: AddressState = { ...(window.history.state as AddressState), form: { drafts, leagueYear, tradeDate } };
          window.history.replaceState(state, "");
        }
        onOpenVersion(version);
      }}
      onRemove={versions.remove}
      onRestore={versions.restore}
    />
  );

  return (
    <div className="min-h-screen">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-[90rem] items-center gap-x-6 px-4 py-1 sm:px-8">
          <h1 className="font-display text-3xl font-extrabold leading-none">Trade Emulator</h1>
          <p className="mr-auto text-base text-muted max-md:sr-only">
            Check a mock trade against the salary rules and see who it favors.
          </p>
          <div className="ml-auto">
            <ThemeButton />
          </div>
        </div>
      </header>

      <main ref={main} className="mx-auto max-w-[90rem] px-4 pt-5 sm:px-8" style={{ paddingBottom: "calc(var(--deal-bar, 0px) + 2rem)" }}>
        {linkError && (
          <p className="mb-6 text-base text-bad" role="alert">
            {linkError}
          </p>
        )}
        {shared && (!opened.state?.own || (isLinked && linked.now && !sameAsLink)) && (
          <SeenThen seen={shared.seen} {...linked} same={sameAsLink} changed={!isLinked} version={opened.state?.version} focus={arriving} />
        )}

        <section>
          <div className="flex flex-wrap items-start gap-x-8 gap-y-1">
            <h2 id="build-a-trade" ref={build} tabIndex={-1} className="heading !leading-[2.75rem]">Build a trade</h2>
            <TradeSettings
              leagueYear={leagueYear}
              currentYear={currentYear}
              onLeagueYear={(year) => {
                setNotice("");
                setLeagueYear(year);
              }}
              tradeDate={tradeDate}
              onTradeDate={(date, unfinished) => {
                setTradeDate(date);
                setDateUnfinished(unfinished);
              }}
            />
            {drafts.length < MAX_TEAMS && unused.length > 0 && (
              <button
                type="button"
                onClick={addTeam}
                className="min-h-11 rounded-md border border-line px-4 text-base font-semibold text-accent hover:bg-panel lg:ml-auto"
              >
                Add another team
              </button>
            )}
            {drafts.length > 2 && (
              <button
                type="button"
                onClick={showMap}
                className="min-h-11 px-2 text-base font-semibold text-accent underline underline-offset-4"
              >
                See the deal map
              </button>
            )}
          </div>
          {notice && <p className="mt-2 text-base font-semibold text-wait">{notice}</p>}
          {dataNote && (
            <p className="mt-2 text-sm text-wait" role="status">
              {dataNote}
            </p>
          )}

          <TeamSwitcher teams={drafts} colors={colors} shown={shown.id} onShow={setShownId} />
          <div className={`mt-2 grid items-start gap-6 lg:mt-5 ${COLUMNS[drafts.length]}`}>
            {drafts.map((d) => (
              <TeamPanel
                key={d.id}
                colors={colors}
                value={d}
                shown={d.id === shown.id}
                picks={picksOf(pickSheets[d.label])}
                onChange={(c) => change(d.id, c)}
                onAssets={(assets) => setSent((all) => ({ ...all, [d.id]: assets }))}
                onChangeInMap={(key) => changeInMap(assetId(d.id, key))}
                onTeam={(code) => swapTeam(d, code)}
                onRemove={drafts.length > 2 ? () => removeTeam(d) : undefined}
                teamOptions={teams.filter((t) => t === d.label || !labels.includes(t))}
                teamsLoading={start.state === "loading"}
                others={labels.filter((l) => l !== d.label)}
                brackets={brackets}
                exceptionTypes={exceptionTypes}
                leagueYear={leagueYear}
                walletCheck={walletCheck(d.label)}
              />
            ))}
          </div>
        </section>

        <PickTimeline
          drafts={drafts}
          sheets={pickSheets}
          colors={colors}
          check={{
            state: settled ? "current" : progress.kind !== "checking" ? "none" : slow ? "checking" : "old",
            findings: Object.fromEntries(done?.result.teams.map((t) => [t.label, done.result.trade_rules.stepien?.[t.key]]) ?? []),
          }}
          change={change}
          onReload={reloadPicks}
        />

        {drafts.length > 2 && (
          <DealMap
            drafts={drafts}
            sent={sent}
            colors={colors}
            selected={mapped}
            onSelect={setMapped}
            change={change}
            heading={mapHeading}
          />
        )}

        {!done && <div className="mt-12">{compareVersions}</div>}
        {done && (
          <div className="mt-12">
            <ResultsView
              data={done.result}
              reasons={reasons}
              outdated={
                settled
                  ? null
                  : progress.kind === "checking"
                    ? { note: slow ? "Checking your last change" : "" }
                    : { note: "Out of date. You changed the trade after this check." }
              }
              assumed={assumed.map((team) => {
                const draft = drafts.find((d) => d.label === team);
                const state = draft && capState(draft, leagueYear);
                const then = settled ? state : done.caps[team];
                return {
                  team,
                  why: then === "failed" ? "did not load" : then === "missing" ? "are not in the cap sheet" : "were not entered",
                  onReload: draft && state !== "missing" && state !== "loading" ? () => change(draft.id, reloadCap) : undefined,
                  onEnter: draft && (() => enterRoom(draft)),
                };
              })}
              fixes={{
                names: fixNames,
                onApply: applyFix,
                applied: applied.map((f) => ({ id: f.id, text: f.what, onUndo: () => undoFix(f) })),
              }}
              share={
                <>
                  <SharePanel request={done.request} result={done.result} />
                  <div className="mt-8">{compareVersions}</div>
                </>
              }
            />
          </div>
        )}

        <footer className="mt-16 border-t border-line pt-6 text-center text-sm text-muted">
          Illustrative analytics only. Not legal or financial advice.
        </footer>
      </main>

      <DealBar face={face} pending={progress.kind === "checking" || progress.kind === "waiting"} teams={dealTeams} onReasons={showReasons} onRetry={retry} />
      <p className="sr-only" role="status">
        {settled || face.canRetry ? [face.text, face.detail].filter(Boolean).join(". ") : ""}
      </p>
    </div>
  );
}

/** The kept form, with its own cap figures where it had them. They load again where it did not. */
function draftsKept({ drafts, leagueYear }: KeptForm): TeamDraft[] {
  const typed = (c: CapTools) => Boolean(c.apronRoom || c.hardCap || c.capRoom || c.rosterSize || c.exceptions.length);
  return drafts.map((d) =>
    typed(d.capTools) ? { ...d, capTools: { ...d.capTools, fromLink: leagueYear } } : { ...d, capLoad: undefined },
  );
}

const picksOf = (sheet?: PickSheet) => (sheet?.state === "ready" ? sheet.picks : []);

function listed(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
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
