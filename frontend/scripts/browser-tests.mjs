// Uses the running app and the read-only page in a real browser, the way people and hostile links do.
// scripts/screenshots.mjs checks what each state shows. This checks what happens around that.
// Usage: node --test scripts/browser-tests.mjs, with the app at APP_URL (http://127.0.0.1:8000 if not set).
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const APP = (process.env.APP_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** A trade that is not allowed on a fixed day, so that dates never change the answer. */
const seen = { on: "2026-12-26", status: "not_allowed", nets: { OKC: 1, DEN: -1 } };
const team = (label, ...names) => ({ label, players: names.map((query) => ({ query })) });
const caruso = team("OKC", "Alex Caruso");
const murray = team("DEN", "Jamal Murray");
/** The same two players and one from BOS, each going on to the next team. */
const threeTeams = () => {
  const [okc, den, bos] = [team("OKC", "Alex Caruso"), team("DEN", "Jamal Murray"), team("BOS", "Derrick White")];
  for (const [from, to] of [[okc, den], [den, bos], [bos, okc]]) from.players[0].to = to.label;
  return linkTo(okc, den, { more_teams: [bos] });
};
const linkTo = async (team_a, team_b, more = {}) =>
  `#trade=1.${await pack({ trade: { league_year: 2027, trade_date: "2026-12-26", team_a, team_b, ...more }, seen })}`;

// Links as they were first made. Never remake these: they stand for the ones people have saved.
const OLD_TRADE =
  "#trade=1.dc7NCoJAFMXxV5GzHkFnYXB3YW2K6gEihite2oxa80GJzLuH1iKC1ocf5z8hOG4FNMEKX6OYUdiBdKFX6r2ZloOAoAtd5aXOdQWFINwZXhg3YkE47Wso3CyP4jzoPOEexY0grK08s5pd9APSJX1w84032-MfvOOObXaIzvE466TgRfoZD_1vlQ8cogehH4Jha4eHtFDoJfgZzIlUquWN8jKl9AI";
const OLD_VIEW_REPORT = {
  status: "not_allowed", date: "2026-12-26", salaryOk: false, assumed: [],
  teams: [
    { label: "OKC", net: 5, salaryOk: false, sendsMm: 19.6, getsMm: 50.1, rules: [], notes: [] },
    { label: "DEN", net: -5, salaryOk: null, sendsMm: 50.1, getsMm: 19.6, rules: [], notes: [] },
  ],
  assets: [
    { name: "Alex Caruso", from: "OKC", to: "DEN", pay: "$19.6M", value: 4 },
    { name: "Jamal Murray", from: "DEN", to: "OKC", pay: "salary unknown", value: 9 },
  ],
  checks: [], lean: "OKC", reason: "OKC gets more.",
};

let browser;
let viewer;
let VIEWER;

before(async () => {
  const answer = await fetch(`${APP}/api/health`).catch(() => null);
  assert.ok(answer?.ok, `The app is not running at ${APP}. See "Run the app" in README.md.`);
  browser = await loadPlaywright().chromium.launch();
  viewer = createServer(serveViewer).listen(0, "127.0.0.1");
  await new Promise((done) => viewer.once("listening", done));
  VIEWER = `http://127.0.0.1:${viewer.address().port}/`;
});
after(async () => {
  await browser?.close();
  viewer?.close();
});

describe("trade desk", { concurrency: 3 }, () => {
  for (const [size, screen] of Object.entries({ desktop: DESKTOP, phone: PHONE })) {
    for (const theme of ["light", "dark"]) {
      test(`${size}, ${theme}: no accessibility rule is broken, whatever is open`, async (t) => {
        const page = await open(t, { ...screen, theme }, "");
        await onRoster(page, "OKC", "Alex Caruso");
        await accessible(page, "empty");

        await go(page, await threeTeams());
        await verdict(page);
        for (const part of await page.locator("main summary:visible").all()) await part.click();
        await accessible(page, "a checked trade with every part open");

        await bar(page).getByRole("button", { name: /^Open the deal/ }).click();
        await page.getByRole("dialog", { name: "The deal" }).waitFor();
        await accessible(page, "the open deal");
      });
    }
  }

  test("a trade can be made, read and undone with the keyboard alone", async (t) => {
    const page = await open(t, DESKTOP, "");
    await onRoster(page, "OKC", "Alex Caruso");
    await onRoster(page, "DEN", "Jamal Murray");
    await tabTo(page, /^Send( to DEN)? ?: Alex Caruso$/);
    await page.keyboard.press("Enter");
    await tabTo(page, /^Send( to OKC)? ?: Jamal Murray$/);
    await page.keyboard.press("Space");
    await verdict(page);

    await tabTo(page, /^Open the deal/);
    await page.keyboard.press("Enter");
    const deal = page.getByRole("dialog", { name: "The deal" });
    await deal.waitFor();
    assert.ok(await deal.evaluate((el) => el.contains(document.activeElement)), "Focus is not in the open deal.");
    await page.keyboard.press("Escape");
    await deal.waitFor({ state: "hidden" });
    assert.match(await focused(page), /^Open the deal/, "Focus did not return to the button that opened the deal.");

    await tabTo(page, /^Undo.*Alex Caruso/);
    await page.keyboard.press("Enter");
    await tabTo(page, /^Undo.*Jamal Murray/);
    await page.keyboard.press("Enter");
    await bar(page).getByText("Add a player to check the trade").waitFor();
  });

  test("a screen reader hears only the settled verdict, once", async (t) => {
    const page = await open(t, DESKTOP, "");
    await onRoster(page, "OKC", "Alex Caruso");
    await onRoster(page, "DEN", "Jamal Murray");
    await page.evaluate(() => {
      window.heard = [];
      const said = new Map();
      new MutationObserver(() => {
        for (const el of document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')) {
          const text = el.textContent.trim();
          if (text && said.get(el) !== text) window.heard.push(text);
          said.set(el, text);
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await sendBoth(page);
    await page.waitForTimeout(800);
    const heard = await page.evaluate(() => window.heard);
    assert.ok(heard.length >= 1 && heard.length <= 2, `Heard: ${heard.join(" | ")}`); // One for each player sent, at most.
    for (const text of heard) assert.match(text, /^(Allowed|Not allowed|Not decided)/);
  });

  for (const width of [320, 390, 768, 1024, 1920]) {
    test(`at ${width}px nothing is cut off sideways`, async (t) => {
      const page = await open(t, { viewport: { width, height: 800 } }, await threeTeams());
      await verdict(page);
      for (const part of await page.locator("main summary:visible").all()) await part.click();
      assert.ok((await sideways(page)) <= 0, `The page scrolls sideways by ${await sideways(page)}px.`);
    });
  }

  test("text twice as large still fits", async (t) => {
    const page = await open(t, DESKTOP, await linkTo(caruso, murray));
    await verdict(page);
    await page.addStyleTag({ content: "html { font-size: 200% }" });
    assert.ok((await sideways(page)) <= 0);
    assert.ok(await bar(page).evaluate((el) => el.getBoundingClientRect().height < innerHeight / 2), "The bar covers half the screen.");
  });

  test("text is at least 12px everywhere, on a phone too", async (t) => {
    const page = await open(t, PHONE, await linkTo(caruso, murray));
    await verdict(page);
    assert.deepEqual(await smallText(page, 12), []);
  });

  test("what is tapped to build a trade on a phone is at least 44px high", async (t) => {
    const page = await open(t, PHONE, await linkTo(caruso, murray));
    await verdict(page);
    const low = await tooLow(page, 'ul[aria-label$=" players"] button, [aria-label="Team to edit"] button, [aria-label="The deal"] button, [aria-label="Draft picks"] li button');
    assert.deepEqual(low, []);
  });

  // The project asks for 44px touch rows.
  knownBug("the share buttons and cash rows are at least 44px high on a phone", async (t) => {
    const page = await open(t, PHONE, await linkTo(caruso, murray));
    await verdict(page);
    await page.getByRole("button", { name: "Copy link" }).waitFor();
    assert.deepEqual(await tooLow(page, 'button, input[aria-label^="Cash from"]'), []);
  });

  test("with reduced motion nothing moves", async (t) => {
    const page = await open(t, { ...DESKTOP, reducedMotion: "reduce" }, "");
    await onRoster(page, "OKC", "Alex Caruso");
    await page.evaluate(() => {
      window.moved = [];
      const moves = /transform|translate|scale|height|width|top|left/;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        if (moves.test(JSON.stringify(frames))) window.moved.push(JSON.stringify(frames));
        return animate.call(this, frames, options);
      };
      // A pressed button shrinks, which the next test is about.
      document.addEventListener("transitionrun", (e) => {
        if (moves.test(e.propertyName) && !e.target.closest("button")) window.moved.push(e.propertyName);
      });
    });
    await sendBoth(page);
    await bar(page).getByRole("button", { name: /^Open the deal/ }).click();
    await page.getByRole("dialog", { name: "The deal" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.moved), []);
  });

  // The class for a pressed button is stronger than motion-reduce:transform-none.
  knownBug("with reduced motion a pressed button does not shrink", async (t) => {
    const page = await open(t, { ...DESKTOP, reducedMotion: "reduce" }, "");
    await onRoster(page, "OKC", "Alex Caruso");
    await row(page, "OKC", "Alex Caruso").getByRole("button").first().hover();
    await page.mouse.down();
    await page.waitForTimeout(200);
    const pressed = await page.evaluate(() => getComputedStyle(document.querySelector("li button:active")).transform);
    assert.equal(pressed, "none");
  });

  test("the theme follows the system until one is chosen, which a reload keeps", async (t) => {
    const page = await open(t, { ...DESKTOP, colorScheme: "dark" }, "");
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const dark = await background();
    await page.locator("header").getByRole("button").click();
    const light = await background();
    assert.notEqual(light, dark);
    await page.reload();
    assert.equal(await background(), light);
  });

  // Links

  test("a link from before still opens and is checked again", async (t) => {
    const page = await open(t, DESKTOP, OLD_TRADE);
    await verdict(page, /^Not allowed/);
    await page.getByText("Answer in the link", { exact: false }).first().waitFor();
    await bar(page).getByText("Alex Caruso").first().waitFor();
  });

  test("a damaged link says so and leaves a working form", async (t) => {
    const page = await open(t, DESKTOP, OLD_TRADE.slice(0, 90));
    await page.getByRole("alert").getByText("This trade link is incomplete or damaged.").waitFor();
    await onRoster(page, "OKC", "Alex Caruso");
    await send(page, "OKC", "Alex Caruso");
    await verdict(page);
  });

  test("a link with code in every field runs none of it", async (t) => {
    const code = `"><img src=x onerror="window.ran=1"><script>window.ran=1</script>`;
    const hostile = (label) => ({
      label, bracket: code, players: [{ query: code, team: code, to: code }], picks: [{ id: code, to: code }],
      rights: [{ id: code, to: code }], exceptions: [{ kind: code, amount_mm: 1, expires: code }],
    });
    const page = await open(t, { ...DESKTOP, expectErrors: true }, await linkTo(hostile("OKC"), hostile(code), { trade_date: code }));
    await onRoster(page, "OKC", "Alex Caruso");
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => window.ran), undefined);
    assert.equal(await page.locator("img").count(), 0);
  });

  test("reloading and going back keep the trade", async (t) => {
    const page = await open(t, DESKTOP, "");
    await onRoster(page, "OKC", "Alex Caruso");
    await send(page, "OKC", "Alex Caruso");
    const said = await (await verdict(page)).innerText();
    await page.waitForURL(/#trade=1\./);
    await page.reload();
    assert.equal(await (await verdict(page)).innerText(), said);
    await page.goto("about:blank");
    await page.goBack();
    assert.equal(await (await verdict(page)).innerText(), said);
  });

  // Slow, failed and wrong answers

  test("a slow answer to an earlier trade never replaces a newer one", async (t) => {
    const page = await open(t, DESKTOP, "");
    await onRoster(page, "OKC", "Alex Caruso");
    await onRoster(page, "DEN", "Jamal Murray");
    let late;
    let answered = false;
    await page.route("**/api/analyze", async (route) => {
      if (!late) {
        const response = await route.fetch();
        late = () => route.fulfill({ response }).catch(() => {}); // The page may have given up on it.
      } else {
        await route.fallback();
        answered = true;
      }
    });
    await send(page, "OKC", "Alex Caruso");
    await until(() => late);
    await send(page, "DEN", "Jamal Murray");
    await until(() => answered);
    await page.waitForLoadState("networkidle");
    const said = await (await verdict(page)).innerText();
    await late();
    await page.waitForTimeout(500);
    assert.equal(await (await verdict(page)).innerText(), said);
  });

  for (const [what, answer] of Object.entries({
    "an error": { status: 500, body: "Internal Server Error" },
    "a sign-in page": { status: 200, contentType: "text/html", body: "<html>Sign in</html>" },
    "no connection": null,
  })) {
    test(`${what} instead of a check gives no verdict, and "Check again" works`, async (t) => {
      const page = await open(t, { ...DESKTOP, expectErrors: true }, "");
      await onRoster(page, "OKC", "Alex Caruso");
      await page.route("**/api/analyze", (route) => (answer ? route.fulfill(answer) : route.abort()));
      await send(page, "OKC", "Alex Caruso");
      const again = bar(page).getByRole("button", { name: "Check again" });
      await again.waitFor();
      assert.doesNotMatch(await bar(page).innerText(), /\b(allowed|not decided)\b/i);
      await page.unroute("**/api/analyze");
      await again.click();
      await verdict(page);
    });
  }

  for (const path of ["season-config", "teams", "cba-brackets", "players", "picks", "team-cap", "cash-and-rights"]) {
    test(`the page stands when /api/${path} fails, and never calls an unchecked trade allowed`, async (t) => {
      const page = await open(t, { ...DESKTOP, expectErrors: true, failing: `**/api/${path}*` }, await linkTo(caruso, murray));
      await page.waitForTimeout(1500);
      await page.getByRole("heading", { name: "Build a trade" }).waitFor();
      assert.doesNotMatch(await bar(page).innerText(), /^Allowed/m);
      assert.ok(!/\bNaN\b|undefined|\[object/.test(await page.locator("body").innerText()), "The page shows a value that is not one.");
    });
  }

  test("fast clicking ends in the state of the last click", async (t) => {
    const page = await open(t, DESKTOP, "");
    await onRoster(page, "OKC", "Alex Caruso");
    const button = row(page, "OKC", "Alex Caruso").getByRole("button").first();
    for (let n = 0; n < 9; n++) await button.click({ delay: 0 });
    await verdict(page);
    await bar(page).getByText("Alex Caruso").first().waitFor();
    await button.click();
    await bar(page).getByText("Add a player to check the trade").waitFor();
  });

  // Speed and privacy

  test("the page is ready quickly, small, and talks to no other site", async (t) => {
    const page = await open(t, DESKTOP);
    const hosts = new Set();
    const sizes = [];
    page.on("request", (r) => hosts.add(new URL(r.url()).origin));
    page.on("response", async (r) => /\.(js|css)$/.test(r.url()) && sizes.push((await r.body()).length));
    const start = Date.now();
    await page.goto(APP);
    await onRoster(page, "OKC", "Alex Caruso");
    const ms = Date.now() - start;
    assert.ok(ms < 5000, `The rosters took ${ms}ms.`);
    assert.deepEqual([...hosts], [new URL(APP).origin]);
    const total = sizes.reduce((a, b) => a + b, 0);
    assert.ok(total > 0 && total < 600_000, `Scripts and styles are ${total} bytes.`);
  });

  test("a verdict follows a click quickly, and typing never waits for one", async (t) => {
    const page = await open(t, DESKTOP, await linkTo(caruso, murray));
    await verdict(page);
    const start = Date.now();
    await checked(page, () => send(page, "OKC", "Jaylin Williams"));
    await verdict(page);
    assert.ok(Date.now() - start < 3000, `The verdict took ${Date.now() - start}ms.`);
    const slowest = await page.evaluate(async () => {
      const box = document.querySelector('input[type="search"]');
      let worst = 0;
      for (const text of ["a", "al", "ale", "alex", ""]) {
        const from = performance.now();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, text);
        box.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
        worst = Math.max(worst, performance.now() - from);
      }
      return worst;
    });
    assert.ok(slowest < 300, `A letter took ${Math.round(slowest)}ms to show.`);
  });
});

describe("read-only page", { concurrency: 3 }, () => {
  for (const [size, screen] of Object.entries({ desktop: DESKTOP, phone: PHONE })) {
    for (const theme of ["light", "dark"]) {
      test(`${size}, ${theme}: shows the trade, breaks no accessibility rule and asks no one else`, async (t) => {
        const page = await open(t, { ...screen, colorScheme: theme });
        const asked = [];
        page.on("request", (r) => asked.push(r.url()));
        await page.goto(`${VIEWER}#view=1.${await pack(OLD_VIEW_REPORT)}`);
        await page.getByText("Jamal Murray").first().waitFor();
        await page.getByText("salary unknown").first().waitFor();
        await accessible(page, "the read-only page");
        assert.ok((await sideways(page)) <= 0);
        assert.deepEqual(asked.filter((url) => !url.startsWith(VIEWER)), []);
        assert.doesNotMatch(await page.locator("body").innerText(), /\b(points|rebounds|assists|net rating|PIE)\b/i);
      });
    }
  }

  for (const [what, hash] of [["no trade", ""], ["half a link", "#view=1.dc7NCoJAFMXxV5Gz"], ["an editable link", OLD_TRADE]]) {
    test(`${what} is explained in words`, async (t) => {
      const page = await open(t, DESKTOP);
      await page.goto(VIEWER + hash);
      await page.getByText(/^(There is no trade in this address|This trade link is incomplete or damaged)/).waitFor();
    });
  }

  test("code in a link does not run, and a new link replaces the old trade", async (t) => {
    const page = await open(t, DESKTOP);
    const code = `"><img src=x onerror="window.ran=1"><svg onload="window.ran=1">`;
    const swap = (value) => (typeof value === "string" ? code : value);
    const hostile = {
      ...OLD_VIEW_REPORT, lean: code, reason: code, date: code, assumed: [code],
      teams: OLD_VIEW_REPORT.teams.map((x) => ({ ...x, label: code, notes: [code], rules: [{ name: code, source: `javascript:window.ran=1`, text: code }] })),
      assets: OLD_VIEW_REPORT.assets.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, swap(v)]))),
      checks: [[code, "fail", { name: code, source: "javascript:window.ran=1", text: code }]],
    };
    await page.goto(`${VIEWER}#view=1.${await pack(hostile)}`);
    await page.getByText("onerror").first().waitFor();
    assert.equal(await page.locator('img, svg[onload], a[href^="javascript:"]').count(), 0);
    assert.equal(await page.evaluate(() => window.ran), undefined);
    await page.goto(`${VIEWER}#view=1.${await pack(OLD_VIEW_REPORT)}`);
    await page.getByText("Alex Caruso").first().waitFor();
    assert.equal(await page.getByText("onerror").count(), 0);
  });
});

/** A test of right behavior that the app does not have yet. It fails once the app does, so that this mark is removed. */
function knownBug(name, check) {
  test(`known bug: ${name}`, (t) => assert.rejects(() => check(t), assert.AssertionError, "This is fixed now. Make it a normal test."));
}

/** A new page with its own storage, closed after the test. An error on it fails the test. Opens the app if given a hash. */
async function open(t, { theme, failing, expectErrors, ...options }, hash) {
  const context = await browser.newContext({ reducedMotion: "reduce", ...options });
  context.setDefaultTimeout(10_000);
  if (theme) await context.addInitScript((name) => location.host && localStorage.setItem("theme", name), theme); // The key in src/theme.ts.
  if (failing) await context.route(failing, (route) => route.fulfill({ status: 500, body: "Down" }));
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (!expectErrors) page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  if (hash !== undefined) await page.goto(`${APP}/${hash}`);
  return page;
}

/** Another hash alone does not load the page again, so this goes by way of an empty one. */
async function go(page, hash) {
  await page.goto("about:blank");
  await page.goto(`${APP}/${hash}`);
}

const bar = (page) => page.getByRole("region", { name: "The deal" });
const row = (page, label, name) =>
  page.getByRole("list", { name: `${label} players`, includeHidden: true }).locator("li").filter({ hasText: name });
const onRoster = (page, label, name) => row(page, label, name).waitFor({ state: "attached" });
const send = (page, label, name) => row(page, label, name).getByRole("button", { name: /^Send/ }).click();
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The button with the bar's verdict on the trade as it now is. */
async function verdict(page, text = /./) {
  const button = bar(page).getByRole("button", { name: /^(?!Before ).*See why$/ }).filter({ hasText: text });
  await button.waitFor();
  return button;
}

/** Does this and waits until the trade it makes has its answer from the API. */
const checked = (page, act) => Promise.all([page.waitForResponse("**/api/analyze"), act()]);

/** Makes the trade that is not allowed, from an empty form. */
async function sendBoth(page) {
  await onRoster(page, "DEN", "Jamal Murray");
  await checked(page, () => send(page, "OKC", "Alex Caruso"));
  await verdict(page);
  await checked(page, () => send(page, "DEN", "Jamal Murray"));
  await verdict(page);
}

async function until(done) {
  for (let n = 0; !done(); n++) {
    assert.ok(n < 200, "Waited too long.");
    await new Promise((r) => setTimeout(r, 25));
  }
}

const focused = (page) =>
  page.evaluate(() => (document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent).replace(/\s+/g, " ").trim());

/** Presses Tab until what has focus has this name, and checks that the focus can be seen. */
async function tabTo(page, name) {
  for (let n = 0; n < 400; n++) {
    await page.keyboard.press("Tab");
    if (!name.test(await focused(page))) continue;
    const visible = await page.evaluate(() => {
      const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(document.activeElement);
      return (outlineStyle !== "none" && outlineWidth !== "0px") || boxShadow !== "none";
    });
    assert.ok(visible, `${name} has focus, but nothing shows it.`);
    return;
  }
  assert.fail(`Tab never reaches ${name}.`);
}

async function accessible(page, state) {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState === "finished"));
  await page.evaluate(AXE);
  const broken = await page.evaluate(async (rules) => {
    // A button half behind the fixed bar or the team switcher counts as too small, so neither floats meanwhile.
    const floating = [...document.querySelectorAll("main *, section")].filter((el) => /fixed|sticky/.test(getComputedStyle(el).position));
    for (const el of floating) el.style.position = "static";
    const { violations } = await window.axe.run(document, { runOnly: rules });
    for (const el of floating) el.style.position = "";
    return violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.html.slice(0, 160)}`));
  }, WCAG);
  assert.deepEqual(broken, [], `Accessibility of ${state}`);
}

/** Text on the page smaller than this many pixels. */
function smallText(page, px) {
  return page.evaluate((least) => {
    const found = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const el = walk.currentNode.parentElement;
      if (!walk.currentNode.data.trim() || !el.checkVisibility() || el.closest(".sr-only")) continue;
      if (parseFloat(getComputedStyle(el).fontSize) < least) found.push(walk.currentNode.data);
    }
    return found;
  }, px);
}

/** The controls that are less than 44px high, by name. */
function tooLow(page, controls) {
  return page.locator(controls).evaluateAll((all) => {
    if (all.length === 0) return ["No control was found, so this checks nothing."];
    const height = (el) => Math.round(el.getBoundingClientRect().height);
    return all.filter((el) => el.checkVisibility() && height(el) < 44).map((el) => `${el.getAttribute("aria-label") ?? el.textContent}: ${height(el)}px`);
  });
}

/** A value as src/linkText.ts puts it in a link. */
async function pack(value) {
  const packed = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return Buffer.from(await new Response(packed).arrayBuffer()).toString("base64url");
}

/** Serves dist-viewer, as GitHub Pages does. */
function serveViewer(request, response) {
  const root = resolve(fileURLToPath(import.meta.url), "../../dist-viewer");
  const { pathname } = new URL(request.url, "http://localhost");
  const file = join(root, pathname === "/" ? "index.html" : pathname);
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
  try {
    if (!file.startsWith(root + sep)) throw new Error("outside");
    const body = readFileSync(file);
    response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}

/** Playwright is not a dependency of this project, so use a local or global copy. */
function loadPlaywright() {
  for (const find of [() => "playwright", () => join(execSync("npm root -g", { encoding: "utf8" }).trim(), "playwright")]) {
    try {
      return require(find());
    } catch {}
  }
  throw new Error("Playwright is not installed. In frontend/, run:\n  npm install --no-save playwright && npx playwright install chromium");
}
