import type { AnalysisResult, TradeRules } from "./api";
import { apronScale, apronShort, changeText, type Apron, type ApronScale } from "./apron";
import { isListOf, isObject, isText } from "./linkText";
import { headline, teamResults } from "./results";
import { readShareHash, shareHash, type SharedTrade, type TradeRequest } from "./share";
import { assumedTeams } from "./tradeState";
import { netValues, signed, VERDICTS } from "./verdict";

export const MAX_VERSIONS = 4;
export const KEY = "trade-versions";

/** What the check said when a version was saved. Shown beside other versions, never as today's answer. */
export type Answer = {
  status: TradeRules["status"];
  text: string;
  /** Teams whose apron position the check assumed. */
  assumed: string[];
  /** The aprons of the season, null when they are not published. */
  aprons: { first: number; second: number } | null;
  teams: Array<{
    label: string;
    gets: string[];
    net: number;
    /** What it gets minus what it sends, in $M. null when a salary is not on file. */
    salaryChange: number | null;
    apron: Apron;
  }>;
};

export type Version = SharedTrade & {
  /** 1 to MAX_VERSIONS. */
  number: number;
  /** The trade as the part of an editable link after the page address. */
  link: string;
  answer: Answer;
};

/** What is stored. The trade is read back from the link, which old versions of the app can also open. */
type Stored = Pick<Version, "number" | "link" | "answer">;

export const versionName = (v: Pick<Version, "number">) => `Version ${v.number}`;

/** What a team's players are paid this season, in minus out. The matching totals average a new rookie extension. */
function payChange(result: AnalysisResult, team: string): number {
  const pay = (end: "side" | "to") =>
    result.profiles
      .filter((p) => p[end] === team && p.asset_type === "player")
      .reduce((sum, p) => sum + Number(p.aggregation_salary_mm ?? p.salary_mm ?? 0), 0);
  return pay("to") - pay("side");
}

export function answerFrom(request: TradeRequest, result: AnalysisResult): Answer {
  const teams = teamResults(result);
  const nets = netValues(result);
  const { first_apron_mm: first, second_apron_mm: second } = result.salary;
  return {
    status: result.trade_rules.status,
    text: headline(result, teams),
    assumed: assumedTeams(request),
    aprons: first == null || second == null ? null : { first, second },
    teams: teams.map((t) => ({
      label: t.label,
      gets: t.gets.map((p) => String(p.player_name)),
      net: nets[t.label]!,
      salaryChange: t.getsUnknown.length + t.sendsUnknown.length > 0 ? null : payChange(result, t.label),
      apron: t.apron,
    })),
  };
}

export type VersionState = {
  versions: Version[];
  /** The browser refused to store them, so they last only as long as the page. */
  blocked: boolean;
  /** How many stored versions could not be read. */
  damaged: number;
};

/** Saved versions, in browser storage when it is allowed and in memory either way. */
export function versionStore(storage: () => Storage) {
  let state: VersionState = { versions: [], blocked: false, damaged: 0 };
  const listeners = new Set<() => void>();
  let reads = 0;

  const set = (next: Partial<VersionState>) => {
    reads++; // A read still on its way is out of date now.
    state = { ...state, ...next };
    listeners.forEach((tell) => tell());
  };

  const write = (versions: Version[]) => {
    const kept: Stored[] = versions.map(({ number, link, answer }) => ({ number, link, answer }));
    let blocked = false;
    try {
      storage().setItem(KEY, JSON.stringify(kept));
    } catch {
      blocked = true;
    }
    set({ versions, blocked, damaged: 0 });
  };

  return {
    get: () => state,
    subscribe(tell: () => void) {
      listeners.add(tell);
      return () => void listeners.delete(tell);
    },
    async load() {
      // Versions the browser refused to store are nowhere else.
      if (state.blocked && state.versions.length > 0) return;
      const read = ++reads;
      let text: string | null;
      try {
        text = storage().getItem(KEY);
      } catch {
        return set({ blocked: true });
      }
      const { versions, damaged } = await parse(text);
      if (read === reads) set({ versions, damaged, blocked: false });
    },
    /** Saves a checked trade, in place of `replaces` if given. Returns null when there is no room. */
    async save(request: TradeRequest, result: AnalysisResult, replaces?: number): Promise<Version | null> {
      const link = await shareHash(request, result);
      const shared = (await readShareHash(link))!;
      const others = state.versions.filter((v) => v.number !== replaces);
      const free = [...Array(MAX_VERSIONS).keys()].map((i) => i + 1).find((n) => others.every((v) => v.number !== n));
      const number = replaces ?? free;
      if (number === undefined || others.length >= MAX_VERSIONS) return null;
      const version = { ...shared, number, link, answer: answerFrom(request, result) };
      write(inOrder([...others, version]));
      return version;
    },
    remove(number: number) {
      write(state.versions.filter((v) => v.number !== number));
    },
    /** Puts back a removed version, unless its place was taken since. */
    restore(version: Version) {
      if (state.versions.some((v) => v.number === version.number)) return;
      write(inOrder([...state.versions, version]));
    },
  };
}

const inOrder = (versions: Version[]) => [...versions].sort((a, b) => a.number - b.number);

async function parse(text: string | null): Promise<{ versions: Version[]; damaged: number }> {
  if (text === null) return { versions: [], damaged: 0 };
  let items: unknown;
  try {
    items = JSON.parse(text);
  } catch {
    items = null;
  }
  if (!Array.isArray(items)) return { versions: [], damaged: 1 };
  const versions: Version[] = [];
  for (const item of items as unknown[]) {
    if (!isStored(item) || versions.some((v) => v.number === item.number)) continue;
    const shared = await readShareHash(item.link).catch(() => null);
    if (shared) versions.push({ ...shared, number: item.number, link: item.link, answer: item.answer });
  }
  return { versions: inOrder(versions), damaged: items.length - versions.length };
}

const isAmount = (v: unknown) => v === null || typeof v === "number";
const isFlag = (v: unknown) => typeof v === "boolean";

function isStored(v: unknown): v is Stored {
  return isObject(v) && [1, 2, 3, 4].includes(v.number as number) && isText(v.link) && isAnswer(v.answer);
}

function isAnswer(v: unknown): v is Answer {
  return (
    isObject(v) &&
    isText(v.status) &&
    Object.hasOwn(VERDICTS, v.status) &&
    isText(v.text) &&
    isListOf(v.assumed, isText) &&
    (v.aprons === null || (isObject(v.aprons) && [v.aprons.first, v.aprons.second].every((n) => typeof n === "number"))) &&
    Array.isArray(v.teams) &&
    v.teams.every(isTeam)
  );
}

function isTeam(v: unknown): boolean {
  return (
    isObject(v) &&
    isText(v.label) &&
    isListOf(v.gets, isText) &&
    typeof v.net === "number" &&
    isAmount(v.salaryChange) &&
    isApron(v.apron)
  );
}

function isApron(v: unknown): boolean {
  return (
    isObject(v) &&
    isAmount(v.before) &&
    isAmount(v.after) &&
    ["below_first_apron", "first_apron", "second_apron"].includes(v.bracket as string) &&
    [v.assumed, v.chosen, v.newHardCap].every(isFlag) &&
    [null, "first", "second"].includes(v.hardCap as string | null)
  );
}

type TeamAnswer = Answer["teams"][number];

/** One line of the comparison: a text for each version. They differ when the texts do. */
export type Row = { name: "Gets" | "Trade value" | "Salary change" | "Apron position"; cells: string[]; differs: boolean };

export const ABSENT = "Not in this trade";

/** The rows for each team, in the order the versions name them. */
export function compare(answers: Answer[]): Array<{ team: string; rows: Row[] }> {
  const labels = [...new Set(answers.flatMap((a) => a.teams.map((t) => t.label)))];
  return labels.map((team) => {
    const row = (name: Row["name"], text: (t: TeamAnswer) => string): Row => {
      const cells = answers.map((a) => {
        const t = a.teams.find((x) => x.label === team);
        return t ? text(t) : ABSENT;
      });
      return { name, cells, differs: differ(cells) };
    };
    return {
      team,
      rows: [
        row("Gets", (t) => t.gets.join(", ") || "Nothing"),
        row("Trade value", (t) => valueCell(t.net)),
        row("Salary change", (t) => (t.salaryChange === null ? "Unknown" : changeText({ before: 0, after: t.salaryChange }))),
        row("Apron position", (t) => apronCell(t.apron)),
      ],
    };
  });
}

/** Whether these texts are not all the same. */
export const differ = (cells: string[]) => new Set(cells).size > 1;

const valueCell = (net: number) => signed(net).replace("-", "−");

function apronCell(a: Apron): string {
  const cap = a.hardCap ? `. ${a.newHardCap ? "New hard cap" : "Hard cap"} at the ${a.hardCap} apron` : "";
  return `${apronShort(a)}${cap}`;
}

/** One scale for all versions of a season, so that their markers can be compared. */
export function versionScale(answers: Answer[], of: Answer): ApronScale | null {
  if (!of.aprons) return null;
  const { first, second } = of.aprons;
  const same = answers.filter((a) => a.aprons?.first === first && a.aprons.second === second);
  return apronScale(
    { first_apron_mm: first, second_apron_mm: second },
    same.flatMap((a) => a.teams.map((t) => t.apron)),
  );
}

export const versions = versionStore(() => window.localStorage);
