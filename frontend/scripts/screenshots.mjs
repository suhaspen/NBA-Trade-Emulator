// Saves screenshots of the running app and checks what each one should show.
// Usage: node scripts/screenshots.mjs [--url http://127.0.0.1:8000] [--out DIR] [--only blocked,assumed]
import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

/** On a small screen the other teams' boards are hidden, but they are still there. */
const rows = (page, team) => page.getByRole("list", { name: `${team} players`, includeHidden: true }).locator("li");
const row = (page, team, name) => rows(page, team).filter({ hasText: name });
const sendButton = (page, team, name) =>
  row(page, team, name).getByRole("button", { name: new RegExp(`^Send( to [A-Z]+)? ?: ${name}$`) });
const picks = (page) => page.getByRole("region", { name: "Draft picks" });
/** One draft's picks, for every team. */
const draft = (page, year) => picks(page).getByRole("region", { name: String(year), exact: true });
const sendPick = (page, label) =>
  picks(page).getByRole("button", { name: new RegExp(`^Send( to [A-Z]+)? ?: ${label}$`) }).click();
const dealMap = (page) => page.getByRole("region", { name: "Deal map" });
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
/** DEN has no first in 2032, so it can't send this one. */
const DEN_2031 = "DEN 2031 1st";
const VETO = CONDITIONAL.OKC;

/** Fits Isaiah Joe's exception, and OKC is over the first apron, so it can't use the one made in an earlier season. */
const INTO_EXCEPTION = { DEN: "Kris Dunn" };
const wallet = (page, team) => page.getByRole("region", { name: `${team} exceptions` });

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
  async roster(page) {
    await trade(page, { OKC: VETO });
    await verdict(page, "");
    const sent = row(page, "OKC", VETO);
    await expectText(sent, "Going to DEN");
    await sent.getByRole("button", { name: /^Undo/ }).waitFor();
    await sent.getByRole("checkbox", { name: `${VETO} has agreed to this trade` }).waitFor();
    return sent;
  },
  async menu(page) {
    await ready(page);
    await page.getByRole("button", { name: "Add another team" }).click();
    await showTeam(page, "OKC");
    const send = sendButton(page, "OKC", VETO);
    // Just above the bar, where a menu that opens downwards does not fit.
    await send.evaluate((el) => {
      const deal = document.querySelector('section[aria-label="The deal"]');
      scrollBy({ top: el.getBoundingClientRect().bottom - deal.getBoundingClientRect().top + 8, behavior: "instant" });
    });
    await send.click();
    await expectMenuInView(page, VETO);
  },
  async search(page) {
    await ready(page);
    await showTeam(page, "DEN");
    const box = page.getByRole("searchbox", { name: "Search DEN players" });
    await box.fill("jokic");
    await row(page, "DEN", "Nikola Jokić").waitFor();
    const found = await rows(page, "DEN").count();
    if (found !== 1) throw new Error(`Searching DEN for "jokic" leaves ${found} players, not 1.`);
    return box;
  },
  async picks(page) {
    await setUp(page);
    const cell = (year) => draft(page, year).locator("li").filter({ hasText: /^DEN/ }).first();
    await expectText(cell(2031), "Own 2031 first");
    await expectText(cell(2032), "No first in 2032");
    await sendPick(page, DEN_2031);
    await expectText(cell(2031), "Going to OKC");
    await expectText(cell(2031), "No first left in 2031");
    await expectText(cell(2032), "Breaks the back-to-back rule");
    await expectText(draft(page, 2031), "DEN would have no first-round pick in 2031 and 2032.");
    await expectText(draft(page, 2031).locator("li").first(), "DEN 2031 first");
    await expectText(draft(page, 2031), "Coming from DEN");
    return picks(page).getByRole("heading", { name: "2031" });
  },
  async generic(page) {
    await setUp(page);
    await picks(page).getByText("Second-rounders and swaps").click();
    await sendPick(page, "2028 2nd round from OKC");
    await expectText(picks(page), "1 in the trade");
    await verdict(page, "");
    await expectText(picks(page), "The picks OKC sends leave no new back-to-back gap.");
    return picks(page).getByText("Second-rounders and swaps");
  },
  async nopicks(page) {
    await page.route("**/api/picks?*team=OKC*", (route) => route.fulfill({ status: 500, json: { detail: "Down" } }));
    await setUp(page);
    const load = picks(page).getByRole("button", { name: "Load OKC picks" });
    await load.waitFor();
    return load;
  },
  async typed(page) {
    await ready(page);
    await showTeam(page, "OKC");
    await page.getByText("Can't find a player?").filter({ visible: true }).first().click();
    const box = page.getByRole("textbox", { name: "Type the players OKC sends, one per line" });
    await box.waitFor();
    return box;
  },
  async wallet(page) {
    await trade(page, INTO_EXCEPTION);
    await verdict(page, "");
    await showTeam(page, "OKC");
    const okc = wallet(page, "OKC");
    await expectText(okc, "Used here");
    await expectText(okc, "Takes on Kris Dunn, $5.7M.");
    await expectText(okc, "Made in an earlier season, so not available over the first apron.");
    return okc;
  },
  async figures(page) {
    await trade(page, INTO_EXCEPTION);
    await showTeam(page, "OKC");
    const okc = wallet(page, "OKC");
    await okc.getByText("Edit figures").click();
    await okc.getByLabel("Isaiah Joe trade exception, amount left ($M)").fill("4");
    await okc.getByRole("button", { name: "Remove Aaron Wiggins trade exception" }).click();
    await okc.getByLabel("Room under the first apron").fill("2");
    await verdict(page, "");
    await expectText(okc, "Edited, cap sheet says $11.3M");
    await expectText(okc, "3 figures differ from the cap sheet.");
    return okc.getByText("Edit figures");
  },
  async blocked(page) {
    if (page.viewportSize().width >= 1024) await expectTwoClicks(page);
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
    await settled(page);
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
  async ladder(page) {
    await STATES.blocked(page);
    await expectText(page, "OKC's apron salary goes up $30.6M, from $217.6M to $248.2M, over the second apron.");
    return ladder(page);
  },
  async ladderAssumed(page) {
    await STATES.assumed(page);
    await expectText(page, "The check assumes OKC is below the first apron.");
    return ladder(page);
  },
  async ladderUnknown(page) {
    await STATES.undecided(page);
    await expectText(page, "Where it ends is unknown, because there is no salary on file for Alex Caruso.");
    return ladder(page);
  },
  async ladderEight(page) {
    await tradeAround(page, 8);
    return ladder(page);
  },
  three: (page) => tradeAround(page, 3),
  async map(page) {
    await mixedTrade(page);
    return dealMap(page);
  },
  /** An item sent to the third team from the list, and on a wide screen back again from the map. */
  async mapChosen(page) {
    const { teams, name } = await mixedTrade(page);
    await showTeam(page, teams[0]);
    const gets = (team) => dealMap(page).getByRole("region", { name: `${team} gets` });
    await gets(teams[1]).getByRole("button", { name }).click();
    await gets(teams[1]).getByRole("button", { name: `Send to ${teams[2]}` }).click();
    await gets(teams[2]).getByRole("button", { name }).waitFor();
    await expectText(row(page, teams[0], name), `Going to ${teams[2]}`);
    if (page.viewportSize().width >= 1024) {
      await dealMap(page).locator(`[data-node="${teams[1]}"]`).click();
      await gets(teams[1]).getByRole("button", { name }).waitFor();
      await expectText(row(page, teams[0], name), `Going to ${teams[1]}`);
    }
    await verdict(page, "");
    return dealMap(page);
  },
  /** A typed name has no "Send" button, so its form leads to the map. */
  async mapChange(page) {
    await tradeAround(page, 3);
    await showTeam(page, "OKC");
    await page.getByText("Can't find a player?").first().click();
    await page.getByLabel(/^Type the players OKC sends/).fill("Kenrich Williams");
    const change = page.getByRole("button", { name: "Change where Kenrich Williams goes" });
    await change.click();
    const item = dealMap(page).getByRole("button", { name: /Kenrich Williams/ });
    if (!(await item.evaluate((el) => el === document.activeElement))) throw new Error("Focus did not go to the map.");
    return item;
  },
  async mapEight(page) {
    await tradeAround(page, 8);
    return dealMap(page);
  },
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
      await page.mouse.move(0, 0); // The last click leaves it over a button, which then looks different.
      await settled(page);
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

/** The chart of every team against the aprons. None of its amounts may be cut off or run into another. */
async function ladder(page) {
  const chart = page.locator("[data-apron-ladder]");
  const problem = await chart.evaluate((el) => {
    const boxes = [...el.querySelectorAll("[data-amount]")].map((a) => ({
      text: a.textContent, box: a.getBoundingClientRect(), column: a.closest("[data-column]").getBoundingClientRect(),
    }));
    const cut = boxes.find(({ box, column }) => box.right > column.right + 1 || box.top < column.top || box.bottom > column.bottom);
    if (cut) return `${cut.text} is cut off`;
    for (const [i, a] of boxes.entries()) {
      const b = boxes.slice(i + 1).find(
        ({ box }) => box.left < a.box.right && a.box.left < box.right && box.top < a.box.bottom - 1 && a.box.top < box.bottom - 1,
      );
      if (b) return `${a.text} runs into ${b.text}`;
    }
    return "";
  });
  if (problem) throw new Error(`In the apron ladder, ${problem}.`);
  return chart;
}

/** Opens the app and waits until the rosters and cap figures are in. */
async function ready(page) {
  await page.goto(args.url);
  await expectOnRoster(page, "OKC", "Alex Caruso");
  await expectOnRoster(page, "DEN", "Jamal Murray");
  await page.waitForFunction(() => !/Loading .*…/.test(document.querySelector("main").textContent));
}

/** Waits until nothing on the page moves or fades. */
async function settled(page) {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState === "finished"));
  if ((await page.locator("[data-travelling]").count()) > 0) throw new Error("A name travels to the bar despite reduced motion.");
}

function toTop(page) {
  return page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
}

async function setUp(page) {
  await ready(page);
  await setDate(page);
}

/** Fills in a trade for TRADE_DATE. The app checks it by itself. */
async function trade(page, players) {
  await setUp(page);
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

/** Sends a player. With three or more teams, `to` is the one to pick from the menu. */
async function choose(page, team, name, to) {
  await expectOnRoster(page, team, name);
  await showTeam(page, team);
  await sendButton(page, team, name).click();
  if (to) {
    const menu = await expectMenuInView(page, name);
    await menu.getByRole("menuitem", { name: new RegExp(`^${to}`) }).click();
    await expectText(row(page, team, name), `Going to ${to}`);
  }
}

/** A trade between this many teams, in which each sends its first listed player to the next. */
async function tradeAround(page, count) {
  await ready(page);
  await setDate(page);
  for (let n = 2; n < count; n++) await page.getByRole("button", { name: "Add another team" }).click();
  const teams = await page.getByRole("group", { name: "Team to edit", includeHidden: true }).locator("button").allInnerTexts();
  if (teams.length !== count) throw new Error(`Expected ${count} teams, not ${teams.length}.`);
  for (const [i, team] of teams.entries()) {
    const first = rows(page, team).first().locator("button");
    await first.waitFor({ state: "attached" });
    const name = (await first.textContent()).split(": ")[1];
    await choose(page, team, name, teams[(i + 1) % count]);
    // Checked once every team has a part in it. The bar's height then decides where the next menu opens.
    if (i >= count - 2) await verdict(page, "");
  }
  await toTop(page);
  const gets = await bar(page).innerText();
  if (/Nothing yet/.test(gets) || /gets\s+0\b/.test(gets)) throw new Error("A team in the bar gets nothing.");
}

/** Three teams, in which the first two swap picks as well, and the second gets cash from both others. */
async function mixedTrade(page) {
  await tradeAround(page, 3);
  const teams = await page.getByRole("group", { name: "Team to edit", includeHidden: true }).locator("button").allInnerTexts();
  await showTeam(page, teams[0]);
  const name = (await rows(page, teams[0]).filter({ hasText: "Going to" }).locator("button").first().textContent()).split(": ")[1];
  await page.getByLabel(`Cash from ${teams[0]} to ${teams[1]} ($M)`).fill("1.1");
  await showTeam(page, teams[2]);
  await page.getByLabel(`Cash from ${teams[2]} to ${teams[1]} ($M)`).fill("2");
  const send = picks(page).getByRole("button", { name: /^Send ?: (OKC|DEN) \d{4} 1st$/ });
  const labels = await send.evaluateAll((all) => all.map((b) => b.textContent.split(": ")[1]));
  for (const [team, to] of [[teams[0], teams[1]], [teams[1], teams[0]]]) {
    const label = labels.find((l) => l.startsWith(team));
    await picks(page).getByRole("button", { name: new RegExp(`^Send ?: ${label}$`) }).click();
    await page.getByRole("menu").getByRole("menuitem", { name: new RegExp(`^${to}`) }).click();
  }
  await verdict(page, "");
  return { teams, name };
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

async function expectOnRoster(page, team, name) {
  await row(page, team, name).waitFor({ state: "attached" }).catch(() => {
    throw new Error(`${name} is not on the ${team} roster. If a data refresh moved him, change the trade in this script.`);
  });
}

/** From a fresh page, one click a player is all that a trade between two teams takes. */
async function expectTwoClicks(page) {
  await ready(page);
  for (const [team, name] of Object.entries(BLOCKED)) await sendButton(page, team, name).click();
  await verdict(page, "");
  for (const name of Object.values(BLOCKED)) await expectText(bar(page), name);
}

/** The open menu of teams must be on the screen as a whole, above the bar and not cut off. */
async function expectMenuInView(page, name) {
  const menu = page.getByRole("menu", { name: `Send ${name} to` });
  await menu.waitFor();
  const problem = () =>
    menu.evaluate((el) => {
      const { top, bottom, left, right } = el.getBoundingClientRect();
      const cover = document.querySelector('section[aria-label="The deal"]').getBoundingClientRect().top;
      return top < 0 || left < 0 || right > innerWidth || bottom > cover ? `${top}px to ${bottom}px, and the bar starts at ${cover}px` : "";
    });
  // When the bar grows, the menu moves just before that frame is drawn. A look in between is not what anyone sees.
  if ((await problem()) && (await page.waitForTimeout(100), await problem())) {
    throw new Error(`The menu for ${name} is not in full view: it spans ${await problem()}.`);
  }
  const hidden = await menu.getByRole("menuitem").evaluateAll((items) =>
    items.filter((el) => {
      const { top, bottom, left, right } = el.getBoundingClientRect();
      return [top + 1, bottom - 1].some((y) => !el.contains(document.elementFromPoint((left + right) / 2, y)));
    }).map((el) => el.innerText.replace(/\s+/g, " ")),
  );
  if (hidden.length > 0) throw new Error(`The menu for ${name} is cut off or covered at ${hidden.join(", ")}.`);
  return menu;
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
    team_a_apron_after_mm: null, team_b_apron_after_mm: null,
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
