import type { AnalysisResult, RuleCheck, TradeRules } from "./api";

export const VERDICTS: Record<TradeRules["status"], string> = {
  allowed: "Allowed under the rules checked",
  conditional: "Allowed only if certain steps happen",
  undecided: "Not decided",
  not_allowed: "Not allowed",
};

export const CHECK_LABELS: Record<RuleCheck["status"], string> = {
  fail: "Breaks a rule",
  condition: "Needed",
  undecided: "Can't tell",
  unchecked: "Not checked",
  note: "Note",
};

/** Every rule that applied, with the team it applied to. */
export function ruleChecks(data: AnalysisResult): Array<[string, RuleCheck]> {
  const r = data.trade_rules;
  return [
    ...r.general.map((c): [string, RuleCheck] => [data.teams.length > 2 ? "All teams" : "Both teams", c]),
    ...data.teams.flatMap((t) => r[t.key]!.map((c): [string, RuleCheck] => [t.label, c])),
  ];
}

export function passes(ok: unknown): string {
  return ok === null ? "not decided" : ok ? "passes" : "fails";
}

/** Trade value each team gets minus what it sends. */
export function netValues(data: AnalysisResult): Record<string, number> {
  return Object.fromEntries(data.teams.map((t) => [t.label, Number(data.trade_value[`${t.key}_net`])]));
}

export function signed(v: number | null): string {
  if (v == null) return "—";
  // Rounding must not leave a sign on a zero.
  return Math.abs(v) < 0.05 ? "0.0" : `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}

export function netText(nets: Record<string, number>): string {
  return Object.entries(nets)
    .map(([label, net]) => `${label} ${signed(net)}`)
    .join(" · ");
}
