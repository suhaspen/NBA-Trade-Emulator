import type { ExceptionType, TeamCap } from "./api";
import { millions } from "./results";

export type ExceptionRow = {
  /** From the cap sheet, or made up for one typed in by hand. The API names an exception by it. */
  id: string;
  kind: string;
  /** Left to use, in $M, as typed. */
  amount: string;
  prior_season: boolean;
  /** Last day to use it (YYYY-MM-DD); null when not known. */
  expires?: string | null;
};

/** Ways a team can take on salary besides matching it. Amounts stay as typed text until submit. */
export type CapTools = {
  apronRoom: string;
  hardCap: "" | "first" | "second";
  capRoom: string;
  rosterSize: string;
  exceptions: ExceptionRow[];
  /** Season end year of the shared link these came from; absent when they did not come from one. */
  fromLink?: number;
};

export const EMPTY_CAP_TOOLS: CapTools = { apronRoom: "", hardCap: "", capRoom: "", rosterSize: "", exceptions: [] };

/** The API takes at most this many for each team. */
export const MAX_EXCEPTIONS = 8;

/** Lets a verdict that assumed the apron position lead to where it is entered. */
export const apronRoomId = (team: string) => `apron-room-${team}`;

export function fromSheet(row: TeamCap): CapTools {
  if (!row.available) return EMPTY_CAP_TOOLS;
  const text = (n: number | null | undefined) => (n == null ? "" : String(n));
  return {
    apronRoom: text(row.first_apron_room_mm),
    hardCap: row.hard_cap ?? "",
    capRoom: text(row.cap_room_mm),
    rosterSize: text(row.standard_players),
    exceptions: (row.exceptions ?? []).slice(0, MAX_EXCEPTIONS).map((e, i) => ({
      id: e.id ?? `sheet_${i}`,
      kind: e.kind,
      amount: String(e.amount_mm),
      prior_season: e.prior_season,
      expires: e.expires ?? null,
    })),
  };
}

/** The number in a figure, or null. A comma may only group thousands, so "1,5" is never read as 15. */
function readNumber(text: string): number | null {
  const figure = text.replace(/[$\s]/g, "");
  if (figure.includes(",") && !/^-?[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(figure)) return null;
  const n = Number(figure.replaceAll(",", ""));
  return Number.isFinite(n) ? n : null;
}

export function parseAmount(text: string, what: string, allowNegative = false): number {
  const n = readNumber(text);
  if (n === null || (n < 0 && !allowNegative)) throw new Error(`${what}: enter an amount in $M, such as 14.1.`);
  return n;
}

/** Request fields for one side. Throws a readable error for an amount that is not a number. */
export function capToolsBody(v: CapTools, types: ExceptionType[]) {
  if (v.hardCap && !v.apronRoom.trim()) throw new Error("Enter the apron room so the hard cap can be checked.");
  const size = v.rosterSize.trim();
  if (size && !(/^\d+$/.test(size) && Number(size) <= 21)) throw new Error("Roster size: enter a whole number up to 21.");
  return {
    standard_players: size ? Number(size) : null,
    first_apron_room_mm: v.apronRoom.trim() ? parseAmount(v.apronRoom, "Apron room", true) : null,
    hard_cap: v.hardCap || null,
    cap_room_mm: v.capRoom.trim() ? parseAmount(v.capRoom, "Cap room") : null,
    exceptions: v.exceptions.map((e) => {
      const label = kindName(e.kind, types);
      if (!e.amount.trim()) throw new Error(`${label}: enter the amount left.`);
      return {
        id: e.id,
        kind: e.kind,
        amount_mm: parseAmount(e.amount, label),
        prior_season: e.prior_season,
        expires: e.expires ?? null,
      };
    }),
  };
}

export function kindName(kind: string, types: ExceptionType[]): string {
  if (kind === "trade_exception") return "Trade exception";
  return types.find((t) => t.id === kind)?.label ?? kind.replace(/_/g, " ");
}

/** The number in a figure as typed, or null when it is blank or not a number yet. */
export function typedNumber(text: string): number | null {
  return text.trim() ? readNumber(text) : null;
}

/** Whether two figures as typed mean the same. Blank is not 0. */
export function sameFigure(a: string, b: string): boolean {
  const [x, y] = [typedNumber(a), typedNumber(b)];
  return x === null || y === null ? a.trim() === b.trim() : x === y;
}

const sameException = (a: ExceptionRow, b: ExceptionRow) =>
  sameFigure(a.amount, b.amount) && a.prior_season === b.prior_season;

/** How the figures differ from the cap sheet's. */
export function editsTo(v: CapTools, sheet: CapTools) {
  const figures = (["apronRoom", "hardCap", "capRoom", "rosterSize"] as const).filter((f) => !sameFigure(v[f], sheet[f]));
  const inSheet = (e: ExceptionRow) => sheet.exceptions.find((s) => s.id === e.id);
  const changed = v.exceptions.filter((e) => inSheet(e) && !sameException(e, inSheet(e)!));
  const added = v.exceptions.filter((e) => !inSheet(e));
  const removed = sheet.exceptions.filter((s) => !v.exceptions.some((e) => e.id === s.id));
  // An old link has no ids. The same exception under another id is no difference.
  for (const e of [...added]) {
    const twin = removed.findIndex((s) => s.kind === e.kind && sameException(s, e));
    if (twin < 0) continue;
    removed.splice(twin, 1);
    added.splice(added.indexOf(e), 1);
  }
  return { figures, changed, added, removed, count: figures.length + changed.length + added.length + removed.length };
}

/** Puts a removed exception back where the cap sheet has it. */
export function putBack(v: CapTools, row: ExceptionRow, sheet: CapTools): CapTools {
  const all = [...v.exceptions, row];
  const listed = sheet.exceptions.flatMap((s) => all.find((e) => e.id === s.id) ?? []);
  return { ...v, exceptions: [...listed, ...all.filter((e) => !listed.includes(e))] };
}

/** An id that no exception in the list has. */
export function newId(rows: ExceptionRow[]): string {
  let n = 1;
  while (rows.some((e) => e.id === `added_${n}`)) n++;
  return `added_${n}`;
}

/** Whether this is a real date written as YYYY-MM-DD. */
export function isDay(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const day = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(v);
}

/** "2027-02-05" as "5 February 2027", the way the API writes dates. */
export function dayText(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** A figure in the cap sheet, in full where rounding would hide how it differs from what was typed. */
export function sheetAmount(sheet: string, typed: string): string {
  const [n, now] = [Number(sheet), typedNumber(typed)];
  return now !== null && millions(now) === millions(n) ? `$${n}M` : millions(n);
}
