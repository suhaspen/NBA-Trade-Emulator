import type { RosterPlayer } from "./api";

export type RosterRow = RosterPlayer & { player_id: number };
export type SortBy = "salary" | "value" | "name";
export type Tag = { text: string; kind: "limit" | "note" };

/** Letters that Unicode does not split into a plain letter and an accent. */
const PLAIN: Record<string, string> = { đ: "d", ð: "d", ø: "o", ł: "l", ı: "i", ß: "ss", æ: "ae", œ: "oe" };

/** A name as someone would type it: no accents, capitals or punctuation. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\p{M}.'’]/gu, "")
    .replace(/[đðøłıßæœ]/g, (c) => PLAIN[c]!)
    .replace(/-/g, " ");
}

/** The players whose name has every word of the search, in the chosen order. Those without a salary go last. */
export function rosterRows(players: RosterPlayer[], search: string, sortBy: SortBy): RosterRow[] {
  const words = plain(search).split(/\s+/).filter(Boolean);
  const byName = (a: RosterRow, b: RosterRow) => a.player_name.localeCompare(b.player_name);
  const order: Record<SortBy, (a: RosterRow, b: RosterRow) => number> = {
    salary: (a, b) => (b.salary_mm ?? -1) - (a.salary_mm ?? -1),
    value: (a, b) => b.trade_value_score - a.trade_value_score,
    name: byName,
  };
  return players
    .filter((p): p is RosterRow => p.player_id != null)
    .filter((p) => {
      const name = plain(p.player_name);
      return words.every((w) => name.includes(w));
    })
    .sort((a, b) => order[sortBy](a, b) || byName(a, b));
}

/** What sets a player apart. Limits are what can stop or hold up a trade. */
export function rosterTags(p: RosterPlayer): Tag[] {
  const tags: Array<Tag | false> = [
    !!p.can_veto && { text: "Can veto", kind: "limit" },
    !!p.no_trade_before && { text: `No trade before ${dayName(p.no_trade_before)}`, kind: "limit" },
    p.salary_mm == null && !p.two_way && { text: "Salary not on file", kind: "limit" },
    !!p.two_way && { text: "Two-way", kind: "note" },
    !!p.one_year_minimum && { text: "Minimum", kind: "note" },
    !!p.stats_season && { text: `${p.stats_season} stats`, kind: "note" },
  ];
  return tags.filter((t) => t !== false);
}

/** 2027-01-06 as Jan 6, 2027, whatever the time zone. */
export function dayName(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}
