// Saves screenshots of the running app and checks what each one should show.
// Usage: node scripts/screenshots.mjs [--url http://127.0.0.1:8000] [--out DIR] [--only blocked,assumed]
import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const roster = (page, team) => page.getByLabel(`Players on ${team}`);
const bar = (page) => page.getByRole("region", { name: "The deal" });
// A fixed day, so that the trade deadline and signing dates never change the answer.
const TRADE_DATE = "2026-12-26";
const SIZES = [[1440, 900], [390, 844]];
const THEMES = ["light", "dark"];

// Real trades between OKC and DEN that get each answer on TRADE_DATE.
const BLOCKED = { OKC: "Alex Caruso", DEN: "Jamal Murray" };
const ALLOWED = { OKC: "Aday Mara", DEN: "Kris Dunn" };
/** Williams can veto a trade. */
const CONDITIONAL = { OKC: "Kenrich Williams", DEN: "Kris Dunn" };

/** Each state puts the page in place and returns what to bring into view, if the app has not done so. */
const STATES = {
  async empty(page) {
    await ready(page);
    await expectText(bar(page), "Add a player to check the trade");
  },
  async waiting(page) {
    let checks = 0;
    page.on("request", (r) => (checks += r.url().endsWith("/api/analyze") ? 1 : 0));
    await page.route("**/api/team-cap?*", () => {}); // Never answered.
    await page.goto(args.url);
    await choose(page, "OKC", "Alex Caruso");
    await expectText(bar(page), "Waiting for cap figures");
    await expectText(bar(page), "OKC, DEN");
    await page.waitForTimeout(400); // Longer than the app waits before a check.
    if (checks > 0) throw new Error("The trade was checked before the cap figures were in.");
    await toTop(page);
  },
  async checking(page) {
    await trade(page, BLOCKED);
    await expectBlocked(page);
    await page.route("**/api/analyze", () => {}); // Never answered.
    await showTeam(page, "OKC");
    await page.getByLabel("Cash from OKC to DEN ($M)").fill("1");
    await bar(page).getByRole("button", { name: /^Before your last change: Not allowed: OKC .*Checking$/ }).waitFor();
    await toTop(page);
  },
  async allowed(page) {
    await trade(page, ALLOWED);
    await verdict(page, "Allowed under the rules checked");
  },
  async conditional(page) {
    await trade(page, CONDITIONAL);
    await verdict(page, "Allowed only if certain steps happen");
  },
  async undecided(page) {
    await page.route("**/api/analyze", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: withoutSalary(await response.json(), "Alex Caruso") });
    });
    await trade(page, BLOCKED);
    await verdict(page, "Not decided");
    await expectText(page, "Sends unknown salary and gets $50.1M. No salary on file for Alex Caruso.");
    if (/\$0(\.0+)?M/.test(await page.locator("body").innerText())) throw new Error("A missing salary is shown as $0.");
  },
  async blocked(page) {
    await trade(page, BLOCKED);
    await expectBlocked(page);
    await expectFocusClear(page);
    await toTop(page);
  },
  async assumed(page) {
    await page.route("**/api/team-cap?*team=OKC*", (route) => route.fulfill({ status: 500, json: { detail: "Down" } }));
    await trade(page, BLOCKED);
    await verdict(page, "Not allowed");
    await expectText(bar(page), "Assumes OKC stays below the first apron");
    const why = "Assumes OKC stays below the first apron, because its cap figures did not load.";
    await expectText(page, why);
    return page.getByText(why);
  },
  async failed(page) {
    await page.route("**/api/analyze", (route) => route.fulfill({ status: 500, json: { detail: "Down" } }));
    await trade(page, BLOCKED);
    await expectText(bar(page), "The check failed");
    await bar(page).getByRole("button", { name: "Check again" }).waitFor();
  },
  async reasons(page) {
    await trade(page, BLOCKED);
    await expectBlocked(page);
    await (await verdict(page, "Not allowed")).click();
    const headline = page.locator("main").getByRole("heading", { level: 2, name: /^Not allowed/ });
    const [box, cover] = [await headline.boundingBox(), await bar(page).boundingBox()];
    if (box.y < 0 || box.y + box.height > cover.y) throw new Error("The reasons headline is not in view above the bar.");
  },
  async sheet(page) {
    await trade(page, BLOCKED);
    await expectBlocked(page);
    await bar(page).getByRole("button", { name: /^Open the deal/ }).click();
    const sheet = page.getByRole("dialog", { name: "The deal" });
    for (const name of Object.values(BLOCKED)) await expectText(sheet, name);
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState === "finished"));
    const [box, size] = [await sheet.boundingBox(), page.viewportSize()];
    if (size.width < 1024 && (box.y !== 0 || box.height !== size.height)) {
      throw new Error(`The open deal is ${box.height}px high from ${box.y}px, not the full screen.`);
    }
  },
  async settings(page) {
    await ready(page);
    await page.getByText("Trade settings", { exact: true }).click();
    await page.getByLabel("Trade date").fill(TRADE_DATE);
    await page.getByRole("combobox", { name: /^Season/ }).waitFor();
    await expectText(page, `dated ${TRADE_DATE}`);
  },
  three: (page) => tradeAround(page, 3),
  eight: (page) => tradeAround(page, 8),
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
      await expectVerdictInView(page);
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
  await playerOption(page, "OKC", "Alex Caruso");
  await playerOption(page, "DEN", "Jamal Murray");
  await page.waitForFunction(() => !/Loading .*…/.test(document.querySelector("main").textContent));
}

function toTop(page) {
  return page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
}

/** Fills in a trade for TRADE_DATE. The app checks it by itself. */
async function trade(page, players) {
  await ready(page);
  await setDate(page);
  for (const [team, name] of Object.entries(players)) await choose(page, team, name);
  await toTop(page);
}

async function setDate(page) {
  const settings = page.getByText("Trade settings", { exact: true });
  await settings.click();
  await page.getByLabel("Trade date").fill(TRADE_DATE);
  await settings.click();
}

/** On a small screen only one team's form shows. */
async function showTeam(page, team) {
  const button = page.getByRole("group", { name: "Team to edit" }).getByRole("button", { name: team, exact: true });
  if (await button.isVisible()) await button.click();
}

async function choose(page, team, name) {
  const value = await playerOption(page, team, name);
  await showTeam(page, team);
  await roster(page, team).selectOption(value);
}

/** A trade between this many teams, in which each sends its first listed player to the next. */
async function tradeAround(page, count) {
  await ready(page);
  await setDate(page);
  for (let n = 2; n < count; n++) await page.getByRole("button", { name: "Add another team" }).click();
  const teams = await page.getByRole("group", { name: "Team to edit", includeHidden: true }).locator("button").allInnerTexts();
  if (teams.length !== count) throw new Error(`Expected ${count} teams, not ${teams.length}.`);
  for (const [i, team] of teams.entries()) {
    const first = roster(page, team).locator("option").first();
    await first.waitFor({ state: "attached" });
    const name = (await first.textContent()).split(" · ")[0];
    await choose(page, team, name);
    await page.getByLabel(`Team that gets ${name}`).selectOption(teams[(i + 1) % count]);
  }
  await toTop(page);
  await verdict(page, "");
  const gets = await bar(page).innerText();
  if (/Nothing yet/.test(gets) || /gets\s+0\b/.test(gets)) throw new Error("A team in the bar gets nothing.");
}

/** The bar's verdict, once it starts with this text and answers the trade in the form. */
async function verdict(page, text) {
  const button = bar(page).getByRole("button", { name: new RegExp(`^(?!Before )${text}.*See why$`) });
  await button.waitFor().catch(async () => {
    throw new Error(
      `Expected the verdict "${text}", but the bar says "${await bar(page).innerText()}". If a data refresh changed the answer, update this script.`,
    );
  });
  return button;
}

/** The verdict line, in the bar or in the open sheet, must be on the first screen and not under anything. */
async function expectVerdictInView(page) {
  const problem = await page.evaluate(() => {
    const root = document.querySelector("dialog[open]") ?? document.querySelector('section[aria-label="The deal"]');
    const line = root.querySelector(".bg-idlefill");
    const { top, bottom, left, right } = line.getBoundingClientRect();
    if (top < 0 || left < 0 || bottom > innerHeight || right > innerWidth) return `spans ${top}px to ${bottom}px`;
    return line.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)) ? "" : "is covered";
  });
  if (problem) throw new Error(`The verdict line is not in full view: it ${problem}.`);
}

/** Tabs through the page. The bar must not cover any part of what has focus. */
async function expectFocusClear(page) {
  await toTop(page);
  await page.evaluate(() => document.activeElement?.blur());
  let seen = 0;
  for (let n = 1; n <= 40; n++) {
    await page.keyboard.press("Tab");
    const covered = await page.evaluate(() => {
      const el = document.activeElement;
      const deal = document.querySelector('section[aria-label="The deal"]');
      if (el === document.body || deal.contains(el)) return null;
      const under = el.getBoundingClientRect().bottom - deal.getBoundingClientRect().top;
      return under > 0.5 ? `${el.getAttribute("aria-label") ?? el.closest("label")?.innerText.slice(0, 60) ?? el.innerText} (${Math.round(under)}px)` : "";
    });
    if (covered) throw new Error(`Tab stop ${n} is under the bar: ${covered}.`);
    if (covered === "") seen++;
  }
  await page.evaluate(() => document.activeElement?.blur());
  if (seen < 30) throw new Error(`Only ${seen} of 40 tab stops were outside the bar, so the check says little.`);
}

/** The option's value for a player, found by name. */
async function playerOption(page, team, name) {
  const option = roster(page, team).locator("option", { hasText: name });
  await option.waitFor({ state: "attached" }).catch(() => {
    throw new Error(`${name} is not on the ${team} roster. If a data refresh moved him, change the trade in this script.`);
  });
  return option.getAttribute("value");
}

/** `within` is the page or a part of it. */
async function expectText(within, text) {
  await within.getByText(text).first().waitFor().catch(() => {
    throw new Error(`Expected to see "${text}". If a data refresh changed the salaries, update this script.`);
  });
}

/** $21.5M is the gap if OKC's cap figures are ignored. */
async function expectBlocked(page) {
  await verdict(page, "Not allowed: OKC takes back \\$30\\.6M too much");
  if ((await page.locator("body").innerText()).includes("$21.5M")) throw new Error("$21.5M is shown, so OKC's apron tier is wrong.");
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
