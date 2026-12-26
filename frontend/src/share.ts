import type { AnalysisResult, TradeRules } from "./api";
import type { CapTools } from "./CapToolsInput";
import { lineKey } from "./playerLines";
import { emptyTeam, pickKey, type teamBody, type TeamDraft } from "./TeamPanel";
import { netValues, VERDICTS } from "./verdict";

type Side = ReturnType<typeof teamBody>;

/** Body of POST /api/analyze. */
export type TradeRequest = {
  league_year: number;
  trade_date: string | null;
  team_a: Side;
  team_b: Side;
  more_teams: Side[];
};

/** As read from a link: anything left at its default is missing. */
type LinkedSide = Pick<Side, "label"> & { [K in keyof Side]?: Side[K] extends Array<infer T> ? Partial<T>[] : Side[K] };
export type LinkedTrade = {
  league_year: number;
  trade_date?: string;
  team_a: LinkedSide;
  team_b: LinkedSide;
  more_teams?: LinkedSide[];
};

/** The answer on the day the link was made, to compare with today's. */
export type Seen = { on: string; status: TradeRules["status"]; nets: Record<string, number> };
export type SharedTrade = { trade: LinkedTrade; seen: Seen };

const PREFIX = "#trade=1.";
const MAX_LENGTH = 20_000;

export function seenNow(result: AnalysisResult): Seen {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return {
    on: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
    status: result.trade_rules.status,
    nets: netValues(result),
  };
}

/** The part of a link after the page address. It holds the whole trade, so nothing is stored on a server. */
export async function shareHash(request: TradeRequest | LinkedTrade, result: AnalysisResult): Promise<string> {
  const shared = {
    // A blank date means today, so fix it: otherwise the link would answer for the day it is opened.
    trade: { ...request, trade_date: result.trade_rules.trade_date },
    seen: seenNow(result),
  };
  const text = JSON.stringify(shared, (key, v) =>
    key !== "nets" && (v === null || v === false || v === "" || (Array.isArray(v) && v.length === 0)) ? undefined : v,
  );
  const packed = await pipe(new TextEncoder().encode(text), new CompressionStream("deflate-raw"));
  const base64 = btoa(Array.from(packed, (b) => String.fromCharCode(b)).join(""));
  return PREFIX + base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The trade in a link, or null when the address has none. Throws if the link is damaged. */
export async function readShareHash(hash: string): Promise<SharedTrade | null> {
  if (!hash.startsWith("#trade=")) return null;
  try {
    if (!hash.startsWith(PREFIX) || hash.length > MAX_LENGTH) throw new Error("unsupported");
    const packed = atob(hash.slice(PREFIX.length).replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = await pipe(Uint8Array.from(packed, (c) => c.charCodeAt(0)), new DecompressionStream("deflate-raw"));
    const shared: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isShared(shared)) throw new Error("unexpected contents");
    return shared;
  } catch {
    throw new Error("This trade link is incomplete or damaged. Ask for it to be copied again.");
  }
}

/** Form contents for a shared trade. */
export function draftsFrom({ trade }: SharedTrade): TeamDraft[] {
  return [trade.team_a, trade.team_b, ...(trade.more_teams ?? [])].map((side, i) => {
    const players = side.players ?? [];
    const listed = players.filter((p) => p.player_id != null);
    const ids = (keep: (p: (typeof listed)[number]) => unknown) => listed.filter(keep).map((p) => p.player_id!);
    const picks = side.picks ?? [];
    const to: Record<string, string> = {};
    for (const p of players) if (p.to) to[lineKey({ ...p, player_id: p.player_id ?? null })] = p.to;
    for (const p of picks) if (p.to) to[pickKey(p.id!)] = p.to;
    return {
      ...emptyTeam(i, side.label),
      bracket: side.salary_bracket ?? "auto",
      rosterIds: ids(() => true),
      minimumIds: ids((p) => p.minimum_contract),
      agreedIds: ids((p) => p.agrees_to_trade),
      manualText: players
        .filter((p) => p.player_id == null)
        .map((p) => (p.team ? `${p.query}|${p.team}` : p.query))
        .join("\n"),
      pickIds: picks.map((p) => p.id!),
      capTools: capToolsFrom(side, trade.league_year),
      to,
    };
  });
}

function capToolsFrom(side: LinkedSide, leagueYear: number): CapTools {
  const text = (n: number | null | undefined) => (n == null ? "" : String(n));
  return {
    apronRoom: text(side.first_apron_room_mm),
    hardCap: side.hard_cap ?? "",
    capRoom: text(side.cap_room_mm),
    rosterSize: text(side.standard_players),
    exceptions: (side.exceptions ?? []).map((e) => ({
      kind: e.kind!,
      amount: text(e.amount_mm),
      prior_season: e.prior_season ?? false,
    })),
    fromLink: leagueYear,
  };
}

async function pipe(bytes: Uint8Array, through: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(through)).arrayBuffer());
}

/** Anyone can edit a link, so check what the form relies on. The API checks the rest. */
function isShared(v: unknown): v is SharedTrade {
  if (!isObject(v) || !isObject(v.trade) || !isObject(v.seen)) return false;
  const { trade, seen } = v;
  const more = trade.more_teams ?? [];
  return (
    typeof trade.league_year === "number" &&
    (trade.trade_date === undefined || typeof trade.trade_date === "string") &&
    Array.isArray(more) &&
    [trade.team_a, trade.team_b, ...more].every(isSide) &&
    typeof seen.on === "string" &&
    typeof seen.status === "string" &&
    Object.hasOwn(VERDICTS, seen.status) &&
    isObject(seen.nets) &&
    Object.values(seen.nets).every((n) => typeof n === "number")
  );
}

function isSide(v: unknown): boolean {
  const list = (x: unknown, ok: (item: Record<string, unknown>) => boolean) =>
    x === undefined || (Array.isArray(x) && x.every((item) => isObject(item) && ok(item)));
  return (
    isObject(v) &&
    typeof v.label === "string" &&
    list(v.players, (p) => typeof p.player_id === "number" || typeof p.query === "string") &&
    list(v.picks, (p) => typeof p.id === "string") &&
    list(v.exceptions, (e) => typeof e.kind === "string")
  );
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
