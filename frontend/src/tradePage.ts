import type { AnalysisResult, SalaryRule } from "./api";
import { NBA_TEAM_NAMES } from "./teamMeta";
import { CHECK_LABELS, netText, netValues, ruleChecks, salaryWord, signed, VERDICTS } from "./verdict";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => ESCAPES[c]!);
const link = (url: string, text: string) =>
  /^https?:\/\//.test(url) ? `<a href="${esc(url)}">${esc(text)}</a>` : esc(text);
const list = (items: string[]) => (items.length > 0 ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "");

export function tradeTitle(data: AnalysisResult): string {
  return `${data.teams.map((t) => t.label).join(", ")} mock trade`;
}

/**
 * One trade as a web page in a single file, readable without the emulator.
 * Player statistics are left out on purpose: NBA.com limits how they may be republished.
 */
export function tradePage(data: AnalysisResult, shareUrl: string | null): string {
  const { trade_rules: rules, salary, verdict } = data;
  const nets = netValues(data);

  const teams = data.teams.map(({ label }) => {
    const gets = data.profiles.filter((p) => p.to === label).map((p) => asset(p, `from ${p.side}`));
    const sends = data.profiles.filter((p) => p.side === label).map((p) => asset(p, `to ${p.to}`));
    return `<section class="team"><h2>${esc(NBA_TEAM_NAMES[label] ?? label)}</h2>
<h3>Gets</h3>${list(gets) || "<p>Nothing</p>"}
<h3>Sends</h3>${list(sends) || "<p>Nothing</p>"}
<p class="net">Trade value: <strong>${signed(nets[label]!)}</strong></p></section>`;
  });

  const checks = ruleChecks(data).map(
    ([team, c]) =>
      `<strong>${CHECK_LABELS[c.status]}</strong> · ${esc(team)} · ${link(c.source, c.rule)}<br>${esc(c.detail)}`,
  );

  const salaries = data.teams.map(({ key, label }) => {
    const ok = salary[`${key}_ok`];
    const unknown = (salary[`${key}_unknown_salaries`] ?? []) as string[];
    const reasons = ((salary[`${key}_rules`] ?? []) as SalaryRule[]).map(
      (r) =>
        `${link(r.source, r.name)}${r.players.length > 0 ? ` for ${esc(r.players.join(", "))}` : ""}. ${esc(r.text)}` +
        (r.hard_cap ? ` Hard-caps the team at the ${esc(r.hard_cap)}.` : ""),
    );
    const notes = ((salary[`${key}_notes`] ?? []) as string[]).map(esc);
    if (unknown.length > 0) notes.push(`Salary unknown for ${esc(unknown.join(", "))}.`);
    return `<h3>${esc(label)}: ${ok === null ? "not decided" : ok ? "passes" : "fails"}</h3>
<p>Sends $${esc(salary[`${key}_outgoing_mm`])}M and gets $${esc(salary[`${key}_incoming_mm`])}M in known salaries.</p>
${list([...reasons, ...notes])}`;
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(tradeTitle(data))}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${esc(tradeTitle(data))}</h1>
<p class="verdict ${rules.status}">${VERDICTS[rules.status]}</p>
<p>On ${esc(rules.trade_date)}. Salary: ${salaryWord(data)}. Value, received minus sent: ${esc(netText(nets))}.</p>
<div class="teams">${teams.join("\n")}</div>
<h2>Can this trade happen?</h2>
${list(checks) || "<p>Besides salary, no rule stands in the way.</p>"}
<h2>Salary</h2>
${salaries.join("\n")}
<h2>Value</h2>
<p>Leans to: <strong>${esc(verdict.verdict_team)}</strong>. ${esc(verdict.reason)}</p>
<p>Trade value scores talent, age and contract, with stars counting extra. The best player is 100.</p>
<footer>
${shareUrl ? `<p><a href="${esc(shareUrl)}">Open this trade in the emulator</a> to change it.</p>` : ""}
<p>A hypothetical trade from the NBA Trade Emulator, not a report of a real one. The rules are a simplified version of
the CBA, and values are estimates. Not affiliated with the NBA. Trade values are worked out from statistics by
<a href="https://www.nba.com/stats">NBA.com</a>. Cap figures and player restrictions are mostly from
<a href="https://jjnba.com/">jjnba.com</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>),
with amounts converted to $M.</p>
</footer>
</main>
</body>
</html>
`;
}

function asset(p: Record<string, unknown>, where: string): string {
  const pay =
    p.asset_type === "pick"
      ? ""
      : p.two_way
        ? ", two-way contract"
        : typeof p.salary_mm === "number"
          ? `, $${p.salary_mm.toFixed(1)}M`
          : ", salary unknown";
  const value = typeof p.trade_value_score === "number" ? `, value ${p.trade_value_score.toFixed(1)}` : "";
  return `<strong>${esc(p.player_name)}</strong> <span>${esc(where)}${pay}${value}</span>`;
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--ink:#171b24;--soft:#565f70;--line:#d9dde5;--link:#0369a1;--good:#047857;--wait:#92400e;--bad:#b91c1c}
@media (prefers-color-scheme:dark){:root{--bg:#0f1118;--card:#171b26;--ink:#e8ecf4;--soft:#a2aabc;--line:#2a3145;--link:#38bdf8;--good:#6ee7b7;--wait:#fcd34d;--bad:#fca5a5}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,sans-serif}
main{max-width:52rem;margin:0 auto;padding:2rem 1.25rem 3rem}
h1{font-size:1.75rem;line-height:1.2;margin:0 0 .75rem}
h2{font-size:1.15rem;margin:2rem 0 .5rem}
h3{font-size:.95rem;margin:1rem 0 .25rem}
p{margin:.35rem 0}
ul{margin:.35rem 0;padding-left:1.1rem}
li{margin:.4rem 0}
a{color:var(--link)}
.verdict{font-size:1.25rem;font-weight:650}
.allowed{color:var(--good)}.conditional,.undecided{color:var(--wait)}.not_allowed{color:var(--bad)}
.teams{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:1rem;margin-top:1.5rem}
.team{background:var(--card);border:1px solid var(--line);border-radius:.6rem;padding:1rem}
.team h2{margin:0}.team li span{color:var(--soft)}
.net{margin-top:1rem;padding-top:.75rem;border-top:1px solid var(--line)}
footer{margin-top:2.5rem;padding-top:1rem;border-top:1px solid var(--line);color:var(--soft);font-size:.875rem}
`;
