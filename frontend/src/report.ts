import type { AnalysisResult, SalaryRule, TradeRules } from "./api";
import { isListOf, isObject, isText, pack, unpackHash } from "./linkText";
import { CHECK_LABELS, netValues, ruleChecks, VERDICTS } from "./verdict";

type Rule = { name: string; source: string; text: string };
type Check = [team: string, status: keyof typeof CHECK_LABELS, rule: Rule];

/**
 * What a trade page shows: the verdict and its reasons, without the app.
 * Player statistics are left out on purpose: NBA.com limits how they may be republished.
 */
export type Report = {
  status: TradeRules["status"];
  date: string;
  salaryOk: boolean | null;
  /** Teams whose apron position the check assumed. Missing from links made before this was recorded. */
  assumed?: string[];
  teams: Array<{
    label: string;
    net: number;
    salaryOk: boolean | null;
    sendsMm: number;
    getsMm: number;
    rules: Rule[];
    notes: string[];
  }>;
  assets: Array<{ name: string; from: string; to: string; pay: string; value: number | null }>;
  checks: Check[];
  lean: string;
  reason: string;
};

export function reportFrom(data: AnalysisResult, assumed: string[] = []): Report {
  const { salary, trade_rules, verdict } = data;
  const nets = netValues(data);
  return {
    status: trade_rules.status,
    date: trade_rules.trade_date,
    salaryOk: salary.trade_legal as boolean | null,
    ...(assumed.length > 0 && { assumed }),
    teams: data.teams.map(({ key, label }) => {
      const unknown = (salary[`${key}_unknown_salaries`] ?? []) as string[];
      return {
        label,
        net: nets[label]!,
        salaryOk: salary[`${key}_ok`] as boolean | null,
        sendsMm: Number(salary[`${key}_outgoing_mm`]),
        getsMm: Number(salary[`${key}_incoming_mm`]),
        rules: ((salary[`${key}_rules`] ?? []) as SalaryRule[]).map((r) => ({
          name: r.name,
          source: r.source,
          text:
            (r.players.length > 0 ? `For ${r.players.join(", ")}. ` : "") +
            r.text +
            (r.hard_cap ? ` Hard-caps the team at the ${r.hard_cap}.` : ""),
        })),
        notes: [
          ...((salary[`${key}_notes`] ?? []) as string[]),
          ...(unknown.length > 0 ? [`Salary unknown for ${unknown.join(", ")}.`] : []),
        ],
      };
    }),
    assets: data.profiles.map((p) => ({
      name: String(p.player_name),
      from: String(p.side),
      to: String(p.to),
      pay: pay(p),
      value: typeof p.trade_value_score === "number" ? Math.round(p.trade_value_score * 10) / 10 : null,
    })),
    checks: ruleChecks(data).map(([team, c]) => [team, c.status, { name: c.rule, source: c.source, text: c.detail }]),
    lean: String(verdict.verdict_team),
    reason: String(verdict.reason),
  };
}

/** What `pay` says when no salary is on file. Links already sent hold this text, so it must not change. */
export const UNKNOWN_PAY = "salary unknown";

function pay(p: Record<string, unknown>): string {
  if (p.asset_type !== "player") return "";
  if (p.two_way) return "two-way contract";
  return typeof p.salary_mm === "number" ? `$${p.salary_mm.toFixed(1)}M` : UNKNOWN_PAY;
}

/** Where .github/workflows/pages.yml publishes the read-only page. */
const VIEWER_URL = "https://suhaspen.github.io/NBA-Trade-Emulator/";

/** A link anyone can open. The report is inside it, so no server stores or sees the trade. */
export async function viewLink(data: AnalysisResult, assumed: string[] = []): Promise<string> {
  return `${VIEWER_URL}#view=1.${await pack(reportFrom(data, assumed))}`;
}

/** Sites the app cites. Anyone can edit a link, so the public page links nowhere else. */
const CITED = [
  "cbaguide.com",
  "github.com/suhaspen/",
  "hoopsrumors.com",
  "www.hoopsrumors.com",
  "s3.documentcloud.org",
  "www.nbcchicago.com",
  "www.yardbarker.com",
].map((site) => (site.includes("/") ? `https://${site}` : `https://${site}/`));

/** The report in a link, or null when the address has none. Throws if the link is damaged. */
export async function readViewHash(hash: string): Promise<Report | null> {
  const report = await unpackHash(hash, "view", 1, isReport);
  if (!report) return null;
  const cited = (r: Rule): Rule => ({ ...r, source: CITED.some((site) => r.source.startsWith(site)) ? r.source : "" });
  return {
    ...report,
    teams: report.teams.map((t) => ({ ...t, rules: t.rules.map(cited) })),
    checks: report.checks.map(([team, status, rule]) => [team, status, cited(rule)]),
  };
}

const isNumber = (v: unknown): v is number => typeof v === "number";
const isAnswer = (v: unknown) => v === null || typeof v === "boolean";
const isRule = (v: unknown): v is Rule => isObject(v) && [v.name, v.source, v.text].every(isText);

const isTeam = (v: unknown): v is Report["teams"][number] =>
  isObject(v) &&
  isText(v.label) &&
  [v.net, v.sendsMm, v.getsMm].every(isNumber) &&
  isAnswer(v.salaryOk) &&
  isListOf(v.rules, isRule) &&
  isListOf(v.notes, isText);

const isAsset = (v: unknown): v is Report["assets"][number] =>
  isObject(v) && [v.name, v.from, v.to, v.pay].every(isText) && (v.value === null || isNumber(v.value));

const isCheck = (v: unknown): v is Check =>
  Array.isArray(v) && isText(v[0]) && isText(v[1]) && Object.hasOwn(CHECK_LABELS, v[1]) && isRule(v[2]);

function isReport(v: unknown): v is Report {
  return (
    isObject(v) &&
    isText(v.status) &&
    Object.hasOwn(VERDICTS, v.status) &&
    [v.date, v.lean, v.reason].every(isText) &&
    isAnswer(v.salaryOk) &&
    (v.assumed === undefined || isListOf(v.assumed, isText)) &&
    isListOf(v.teams, isTeam) &&
    isListOf(v.assets, isAsset) &&
    isListOf(v.checks, isCheck)
  );
}
