// Saves screenshots of the running app and checks what each one should show.
// Usage: node scripts/screenshots.mjs [--url http://127.0.0.1:8000] [--out DIR] [--only blocked,assumed]
import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const roster = (page, team) => page.getByLabel(`Players on ${team}`);
const runButton = (page) => page.getByRole("button", { name: "Run analysis", exact: true });
// A fixed day, so that the trade deadline and signing dates never change the answer.
const TRADE_DATE = "2026-12-26";
const SIZES = [[1440, 900], [390, 844]];
const THEMES = ["light", "dark"];

/** Each state puts the page in place and returns what to bring into view, if the app has not done so. */
const STATES = {
  form: ready,
  async waiting(page) {
    await page.route("**/api/team-cap?*", () => {}); // Never answered.
    await page.goto(args.url);
    await expectText(page, "Waiting for cap figures: OKC, DEN");
    const run = runButton(page);
    if (!(await run.isDisabled())) throw new Error("Run analysis can be pressed while cap figures are loading.");
    return run;
  },
  async blocked(page) {
    await check(page);
    await expectBlocked(page);
  },
  async assumed(page) {
    await page.route("**/api/team-cap?*team=OKC*", (route) => route.fulfill({ status: 500, json: { detail: "Down" } }));
    await check(page);
    await expectText(page, "Assumes OKC stays below the first apron, because its cap figures did not load.");
  },
  async outdated(page) {
    await check(page);
    await expectBlocked(page);
    await page.getByLabel("Cash from OKC to DEN ($M)").fill("1");
    await expectText(page, "Out of date. You changed the trade after this check.");
    return page.getByText("Out of date. You changed");
  },
  async unknown(page) {
    await page.route("**/api/analyze", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: withoutSalary(await response.json(), "Alex Caruso") });
    });
    await check(page);
    await expectText(page, "Not decided");
    await expectText(page, "Sends unknown salary and gets $50.1M. No salary on file for Alex Caruso.");
    if (/\$0(\.0+)?M/.test(await page.locator("main").innerText())) throw new Error("A missing salary is shown as $0.");
  },
};

const { values: args } = parseArgs({
  options: {
    url: { type: "string", default: "http://127.0.0.1:8000" },
    out: { type: "string", default: join(tmpdir(), "trade-emulator-screenshots") },
    only: { type: "string", default: Object.keys(STATES).join(",") },
  },
});
const only = args.only.split(",");
const out = resolve(args.out);
const wrong = only.filter((s) => !Object.hasOwn(STATES, s));
if (wrong.length > 0) stop(`Unknown state: ${wrong.join(", ")}. Choose from ${Object.keys(STATES).join(", ")}.`);

const { chromium } = loadPlaywright();
const answer = await fetch(args.url).catch((e) => stop(`The app is not reachable at ${args.url}: ${e.cause?.message ?? e.message}`));
if (!answer.ok) stop(`${args.url} answered ${answer.status}: ${(await answer.text()).slice(0, 200)}`);

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const failures = [];
await Promise.all(SIZES.flatMap((size) => THEMES.map((theme) => shoot(size, theme))));
await browser.close();
console.log(`Screenshots are in ${out}`);
if (failures.length > 0) stop(failures.join("\n"));

async function shoot([width, height], theme) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce" });
  await context.addInitScript((t) => localStorage.setItem("theme", t), theme); // The key in src/theme.ts.
  context.setDefaultTimeout(10_000);
  for (const state of only) {
    const name = `${state}-${width}x${height}-${theme}.png`;
    const fail = (e) => failures.push(`${name}: ${e.message}`);
    const page = await context.newPage();
    page.on("pageerror", (e) => fail(new Error(`The page threw an error: ${e.message}`)));
    try {
      const target = await STATES[state](page);
      await target?.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      const root = page.locator("html");
      const over = await root.evaluate((el) => el.scrollWidth - el.clientWidth);
      if (over > 0) fail(new Error(`The page scrolls sideways by ${over}px.`));
      if (((await root.getAttribute("data-theme")) ?? "light") !== theme) fail(new Error("The page opened in the other theme."));
    } catch (e) {
      fail(e);
    }
    await page.screenshot({ path: join(out, name), animations: "disabled" }).catch(fail);
    await page.close();
  }
  await context.close();
}

/** Opens the app and waits until the rosters and cap figures are in. */
async function ready(page) {
  await page.goto(args.url);
  await page.locator("button:enabled", { hasText: "Run analysis" }).waitFor();
  await playerOption(page, "OKC", "Alex Caruso");
  await playerOption(page, "DEN", "Jamal Murray");
}

/** Runs Caruso for Murray and waits for the verdict to be on screen. */
async function check(page) {
  await ready(page);
  await page.getByLabel("Trade date").fill(TRADE_DATE);
  for (const [team, name] of [["OKC", "Alex Caruso"], ["DEN", "Jamal Murray"]]) {
    await roster(page, team).selectOption(await playerOption(page, team, name));
  }
  await runButton(page).click();
  const verdict = page.getByRole("heading", { level: 2, name: /^(Not |Allowed)/ });
  await verdict.waitFor();
  await page.waitForFunction((el) => el.getBoundingClientRect().bottom <= innerHeight, await verdict.elementHandle());
}

/** The option's value for a player, found by name. */
async function playerOption(page, team, name) {
  const option = roster(page, team).locator("option", { hasText: name });
  await option.waitFor({ state: "attached" }).catch(() => {
    throw new Error(`${name} is not on the ${team} roster. If a data refresh moved him, change the trade in this script.`);
  });
  return option.getAttribute("value");
}

async function expectText(page, text) {
  await page.getByText(text).first().waitFor().catch(() => {
    throw new Error(`Expected to see "${text}". If a data refresh changed the salaries, update this script.`);
  });
}

/** $21.5M is the gap if OKC's cap figures are ignored. */
async function expectBlocked(page) {
  await expectText(page, "Not allowed: OKC takes back $30.6M too much");
  if ((await page.locator("main").innerText()).includes("$21.5M")) throw new Error("$21.5M is shown, so OKC's apron tier is wrong.");
}

/** The answer as trade_logic.py gives it when a player the first team sends has no salary on file. */
function withoutSalary(data, name) {
  const player = data.profiles.find((p) => p.player_name === name);
  Object.assign(player, { salary_mm: null, aggregation_salary_mm: null, salary_known: false, contract_years_remaining: null });
  Object.assign(data.salary, {
    trade_legal: null, team_a_ok: null, team_a_rules: [], team_b_ok: null, team_b_rules: [],
    team_a_outgoing_mm: 0, team_b_incoming_mm: 0, team_a_max_incoming_mm: null, team_a_unknown_salaries: [name],
  });
  data.trade_rules.status = "undecided";
  data.balance_suggestions = [{ title: "Salary check not possible", detail: `No salary on file for ${name}.` }];
  return data;
}

/** Playwright is not a dependency of this project, so use a local or global copy. */
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  for (const find of [() => "playwright", () => join(execSync("npm root -g", { encoding: "utf8" }).trim(), "playwright")]) {
    try {
      return require(find());
    } catch {}
  }
  stop("Playwright is not installed. In frontend/, run:\n  npm install --no-save playwright && npx playwright install chromium");
}

function stop(message) {
  console.error(message);
  process.exit(1);
}
