import { UNKNOWN_PAY, type Report } from "./report";
import { salaryTotal } from "./results";
import { NBA_TEAM_NAMES } from "./teamMeta";
import STYLE from "./tradePage.css?raw";
import { CHECK_LABELS, netText, passes, signed, VERDICTS } from "./verdict";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => ESCAPES[c]!);
const link = (url: string, text: string) =>
  /^https?:\/\//.test(url) ? `<a href="${esc(url)}">${esc(text)}</a>` : esc(text);
const list = (items: string[]) => (items.length > 0 ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "");

export function tradeTitle(report: Report): string {
  return `${report.teams.map((t) => t.label).join(", ")} mock trade`;
}

/** One trade as a web page in a single file, readable without the emulator. */
export function tradePage(report: Report, appUrl: string | null): string {
  const footer = appUrl ? `<p><a href="${esc(appUrl)}">Open this trade in the emulator</a> to change it.</p>` : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(tradeTitle(report))}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${tradeHtml(report, footer)}
</main>
</body>
</html>
`;
}

/** The page's contents. `footer` is HTML; everything from the report is escaped. */
export function tradeHtml(report: Report, footer: string): string {
  const nets = Object.fromEntries(report.teams.map((t) => [t.label, t.net]));
  const assets = (end: "from" | "to", label: string, other: "from" | "to") =>
    list(
      report.assets
        .filter((a) => a[end] === label)
        .map((a) => {
          const facts = [`${other} ${a[other]}`, a.pay, a.value == null ? "" : `value ${a.value.toFixed(1)}`];
          return `<strong>${esc(a.name)}</strong> <span>${esc(facts.filter(Boolean).join(", "))}</span>`;
        }),
    ) || "<p>Nothing</p>";

  const teams = report.teams.map(
    ({ label, net }) => `<section class="team"><h2>${esc(NBA_TEAM_NAMES[label] ?? label)}</h2>
<h3>Gets</h3>${assets("to", label, "from")}
<h3>Sends</h3>${assets("from", label, "to")}
<p class="net">Trade value: <strong>${signed(net)}</strong></p></section>`,
  );

  const checks = report.checks.map(
    ([team, status, rule]) =>
      `<strong>${CHECK_LABELS[status]}</strong> · ${esc(team)} · ${link(rule.source, rule.name)}<br>${esc(rule.text)}`,
  );

  // The report's totals leave out missing salaries, so say when there is one.
  const total = (end: "from" | "to", label: string, known: number) =>
    salaryTotal(known, report.assets.filter((a) => a[end] === label && a.pay === UNKNOWN_PAY).map((a) => a.name));

  const assumed = (report.assumed ?? []).map(
    (team) =>
      `<p><strong>Assumes ${esc(team)} stays below the first apron, because its apron room was not known. The answer may change.</strong></p>\n`,
  );

  const salaries = report.teams.map(
    (t) => `<h3>${esc(t.label)}: ${passes(t.salaryOk)}</h3>
<p>Sends ${total("from", t.label, t.sendsMm)} and gets ${total("to", t.label, t.getsMm)}.</p>
${list([...t.rules.map((r) => `${link(r.source, r.name)}. ${esc(r.text)}`), ...t.notes.map(esc)])}`,
  );

  return `<h1>${esc(tradeTitle(report))}</h1>
<p class="verdict ${report.status}">${VERDICTS[report.status]}</p>
${assumed.join("")}<p>On ${esc(report.date)}. Salary: ${passes(report.salaryOk)}. Value, received minus sent: ${esc(netText(nets))}.</p>
<div class="teams">${teams.join("\n")}</div>
<h2>Can this trade happen?</h2>
${list(checks) || "<p>Besides salary, no rule stands in the way.</p>"}
<h2>Salary</h2>
${salaries.join("\n")}
<h2>Value</h2>
<p>Leans to: <strong>${esc(report.lean)}</strong>. ${esc(report.reason)}</p>
<p>Trade value scores talent, age and contract, with stars counting extra. The best player is 100.</p>
<footer>
${footer}
<p>A hypothetical trade from the NBA Trade Emulator, not a report of a real one. The rules are a simplified version of
the CBA, and values are estimates. Not affiliated with the NBA. Trade values are worked out from statistics by
<a href="https://www.nba.com/stats">NBA.com</a>. Cap figures and player restrictions are mostly from
<a href="https://jjnba.com/">jjnba.com</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>),
with amounts converted to $M.</p>
</footer>`;
}
