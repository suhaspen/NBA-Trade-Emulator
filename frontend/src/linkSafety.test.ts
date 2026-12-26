// @vitest-environment jsdom
/** Links and stored text that are damaged, edited or hostile. Anyone can send a link, so none may break the page. */
import { beforeAll, expect, test, vi } from "vitest";
import { pack, unpackHash } from "./linkText";
import { readViewHash, type Report } from "./report";
import { draftsFrom, readShareHash, type LinkedTrade } from "./share";
import { emptyTeam, teamBody, type TeamDraft } from "./teamDraft";
import { tradeHtml, tradePage } from "./tradePage";

const DAMAGED = "This trade link is incomplete or damaged. Ask for it to be copied again.";

beforeAll(async () => {
  // jsdom's Blob cannot be streamed, which reading a link needs. Use Node's.
  vi.stubGlobal("Blob", (await new Response("").blob()).constructor);
});

/** Numbers from 0 to 1 that are the same in every run. */
function randomFrom(seed: number) {
  return () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };
}

const any = (v: unknown): v is unknown => v !== undefined;
const seen = { on: "2026-12-26", status: "allowed", nets: { OKC: 1.5, DEN: -1.5 } };
const trade: LinkedTrade = {
  league_year: 2027,
  team_a: { label: "OKC", players: [{ player_id: 1, to: "DEN" }] },
  team_b: { label: "DEN", picks: [{ id: "DEN_2031_1st", to: "OKC" }] },
};
const shareLink = async (value: unknown) => `#trade=1.${await pack(value)}`;

test.each([
  "", "é李🏀\u0000\u2028", "\ud83c", "</script><script>", "a".repeat(5000), null, 0, -0.1, true, [], {}, [[["x"]]],
  { "": "", __proto__x: 1 },
])("any value comes out of a link as it went in (%#)", async (value) => {
  const back = await unpackHash(`#x=1.${await pack({ value })}`, "x", 1, any);
  expect(JSON.stringify(back)).toBe(JSON.stringify({ value }));
});

test("a link cut off anywhere is refused in words", async () => {
  const link = await shareLink({ trade, seen });
  await expect(readShareHash(link)).resolves.toMatchObject({ trade });
  for (let end = "#trade=".length; end < link.length; end++) {
    await expect(readShareHash(link.slice(0, end)), `cut at ${end}`).rejects.toThrow(DAMAGED);
  }
});

test("a link with any one character changed is refused in words or still a valid trade", async () => {
  const link = await shareLink({ trade, seen });
  for (let i = "#trade=1.".length; i < link.length; i++) {
    const changed = link.slice(0, i) + (link[i] === "A" ? "B" : "A") + link.slice(i + 1);
    const read = await readShareHash(changed).catch((e: Error) => e.message);
    if (typeof read === "string") expect(read).toBe(DAMAGED);
    else expect(() => draftsFrom(read!)).not.toThrow();
  }
});

test.each(["#trade=", "#trade=1.", "#trade=1.!!!", "#trade=2.abc", "#trade=1.%00", `#trade=1.${"A".repeat(30_000)}`, "#trade=1.李"])(
  "an address that is not a link is refused in words (%#)",
  async (hash) => {
    await expect(readShareHash(hash)).rejects.toThrow(DAMAGED);
  },
);

test.each(["", "#", "#view=1.abc", "#other", "#Trade=1.abc", "trade=1.abc"])("an address without a trade is left alone: %s", async (hash) => {
  await expect(readShareHash(hash)).resolves.toBeNull();
});

test("a small link that unpacks to a huge one is dealt with quickly", async () => {
  const bomb = await shareLink({ trade, seen, extra: "0".repeat(10_000_000) });
  expect(bomb.length).toBeLessThan(20_000);
  const start = performance.now();
  await readShareHash(bomb).catch(() => null);
  expect(performance.now() - start).toBeLessThan(3000);
});

const wrong: Array<[string, unknown]> = [
  ["no trade", { seen }],
  ["no answer", { trade }],
  ["a season in words", { trade: { ...trade, league_year: "2027" }, seen }],
  ["a date that is a number", { trade: { ...trade, trade_date: 20261226 }, seen }],
  ["one team", { trade: { league_year: 2027, team_a: trade.team_a }, seen }],
  ["teams that are a text", { trade: { ...trade, more_teams: "BOS" }, seen }],
  ["a team without a name", { trade: { ...trade, team_a: { players: [] } }, seen }],
  ["players that are a number", { trade: { ...trade, team_a: { label: "OKC", players: 5 } }, seen }],
  ["a player who is null", { trade: { ...trade, team_a: { label: "OKC", players: [null] } }, seen }],
  ["a player with no name or id", { trade: { ...trade, team_a: { label: "OKC", players: [{ to: "DEN" }] } }, seen }],
  ["a pick without an id", { trade: { ...trade, team_a: { label: "OKC", picks: [{ to: "DEN" }] } }, seen }],
  ["cash in words", { trade: { ...trade, team_a: { label: "OKC", cash: [{ amount_mm: "1", to: "DEN" }] } }, seen }],
  ["an exception without a kind", { trade: { ...trade, team_a: { label: "OKC", exceptions: [{ amount_mm: 1 }] } }, seen }],
  ["an unknown verdict", { trade, seen: { ...seen, status: "legal" } }],
  ["a verdict every object has", { trade, seen: { ...seen, status: "constructor" } }],
  ["values in words", { trade, seen: { ...seen, nets: { OKC: "1" } } }],
];
test.each(wrong)("an edited link is refused: %s", async (_, value) => {
  await expect(readShareHash(await shareLink(value))).rejects.toThrow(DAMAGED);
});

test("fields that a newer version adds do not stop a link from opening", async () => {
  const newer = { trade: { ...trade, new_field: [1], team_a: { ...trade.team_a, also_new: {} } }, seen: { ...seen, more: 1 }, extra: 1 };
  await expect(readShareHash(await shareLink(newer))).resolves.toMatchObject({ trade });
});

test("what a form holds comes back from its link, for many random forms", async () => {
  const random = randomFrom(7);
  const pickOf = <T,>(all: T[]) => all[Math.floor(random() * all.length)]!;
  const some = <T,>(all: T[]) => all.filter(() => random() < 0.5);
  for (let n = 0; n < 150; n++) {
    const labels = ["OKC", "DEN", "BOS", "Équipe 1"].slice(0, 2 + Math.floor(random() * 3));
    const drafts = labels.map((label, i): TeamDraft => {
      const others = labels.filter((l) => l !== label);
      const rosterIds = some([1, 2, 3].map((id) => id + 10 * i));
      const pickIds = some([`${label}_2030`, `${label}_2031`]);
      return {
        ...emptyTeam(i, label),
        bracket: pickOf(["auto", "first_apron", "second_apron"]),
        rosterIds,
        minimumIds: some(rosterIds),
        agreedIds: some(rosterIds),
        manualText: pickOf(["", "Luka Dončić", "Typed One|LAL\nTyped Two"]),
        pickIds,
        cash: random() < 0.5 ? { [pickOf(others)]: pickOf(["1.1", "0.25"]) } : {},
        capTools: {
          apronRoom: pickOf(["", "-8.634", "0", "12"]),
          hardCap: "",
          capRoom: pickOf(["", "0", "3.5"]),
          rosterSize: pickOf(["", "0", "15"]),
          exceptions: some([{ id: "a", kind: "bi_annual", amount: "5.477", prior_season: false, expires: null }]),
        },
        to: Object.fromEntries([...rosterIds.map((id) => `id:${id}`), ...pickIds.map((id) => `pick:${id}`)].map((k) => [k, pickOf(others)])),
      };
    });
    const bodies = (ds: TeamDraft[]) => ds.map((d) => teamBody(d, labels.filter((l) => l !== d.label), []));
    const [team_a, team_b, ...more_teams] = bodies(drafts);
    const read = await readShareHash(await shareLink({ trade: { league_year: 2027, team_a, team_b, more_teams }, seen }));
    expect(bodies(draftsFrom(read!))).toEqual(bodies(drafts));
  }
});

// The read-only page.

const HOSTILE = [
  "<script>alert(1)</script>",
  '"><img src=x onerror=alert(1)>',
  "'><svg onload=alert(1)>",
  "</style><script>alert(1)</script>",
  "</title><script>alert(1)</script>",
  "&lt;script&gt;",
  "javascript:alert(1)",
];

function hostileReport(text: string): Report {
  const rule = { name: text, source: text, text };
  return {
    status: "not_allowed",
    date: text,
    salaryOk: false,
    assumed: [text],
    teams: [text, `${text}2`].map((label) => ({ label, net: 1, salaryOk: null, sendsMm: 1, getsMm: 0, rules: [rule], notes: [text] })),
    assets: [{ name: text, from: text, to: `${text}2`, pay: text, value: 3 }],
    checks: [[text, "fail", rule]],
    lean: text,
    reason: text,
  };
}

/** Everything on the page that could run code or lead somewhere. */
function dangers(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll("*")].flatMap((el) => [
    ...(["SCRIPT", "IMG", "SVG", "IFRAME", "OBJECT", "FORM"].includes(el.tagName.toUpperCase()) ? [el.outerHTML] : []),
    ...[...el.attributes].filter((a) => a.name.startsWith("on") || (a.name === "href" && !/^https:\/\//.test(a.value))).map((a) => `${a.name}=${a.value}`),
  ]);
}

test.each(HOSTILE)("hostile text is shown as text on the read-only page: %s", async (text) => {
  const report = (await readViewHash(`#view=1.${await pack(hostileReport(text))}`))!;
  expect(dangers(tradeHtml(report, ""))).toEqual([]);
  expect(dangers(tradePage(report, "https://example.com/#trade=1.abc"))).toEqual([]);
  const shown = new DOMParser().parseFromString(tradeHtml(report, ""), "text/html").body.textContent;
  expect(shown).toContain(text);
});

test.each([
  "https://evil.example/",
  "https://cbaguide.com.evil.example/",
  "https://cbaguide.com@evil.example/",
  "http://cbaguide.com/",
  "https://github.com/suhaspen-evil/",
  "https://github.com/suhaspen",
  "//evil.example",
  "data:text/html,x",
])("the read-only page does not lead to %s", async (source) => {
  const report = hostileReport("x");
  report.checks = [["OKC", "fail", { name: "Rule", source, text: "" }]];
  const read = (await readViewHash(`#view=1.${await pack(report)}`))!;
  expect(tradeHtml(read, "")).not.toContain(source);
});

test("a read-only link cut off anywhere is refused in words", async () => {
  const link = `#view=1.${await pack(hostileReport("OKC"))}`;
  for (let end = "#view=".length; end < link.length; end += 3) {
    await expect(readViewHash(link.slice(0, end))).rejects.toThrow(DAMAGED);
  }
});

const REPORT_FIELDS = ["status", "date", "salaryOk", "teams", "assets", "checks", "lean", "reason"] as const;
test.each(REPORT_FIELDS)("a read-only link without its %s is refused", async (field) => {
  const { [field]: _, ...rest } = hostileReport("OKC");
  await expect(readViewHash(`#view=1.${await pack(rest)}`)).rejects.toThrow(DAMAGED);
});
