export type PlayerLine = {
  query: string;
  team: string | null;
  player_id: number | null;
  match_salary_mm: number | null;
  minimum_contract?: boolean;
  agrees_to_trade?: boolean;
};

/** Names one player in a trade, to remember which team gets him. */
export function lineKey(p: Pick<PlayerLine, "player_id"> & Partial<PlayerLine>): string {
  return p.player_id != null ? `id:${p.player_id}` : `${p.query}|${p.team ?? ""}`;
}

/** Players chosen from roster multi-select (stable IDs from CSV). */
export function playerLinesFromIds(
  playerIds: number[],
  minimumIds: number[] = [],
  agreedIds: number[] = [],
): PlayerLine[] {
  return playerIds.map((player_id) => ({
    query: "",
    team: null,
    player_id,
    match_salary_mm: null,
    minimum_contract: minimumIds.includes(player_id),
    agrees_to_trade: agreedIds.includes(player_id),
  }));
}

/** Roster selections first, then manual lines (name / id:… / Name|TEAM). */
export function mergeRosterAndManualLines(
  playerIds: number[],
  manualText: string,
  minimumIds: number[] = [],
  agreedIds: number[] = [],
): PlayerLine[] {
  return [...playerLinesFromIds(playerIds, minimumIds, agreedIds), ...parsePlayerLines(manualText)];
}

export function parsePlayerLines(text: string): PlayerLine[] {
  const out: PlayerLine[] = [];
  for (const raw of text.split("\n")) {
    const t = raw.trim();
    if (!t) continue;
    const idm = t.match(/^id:\s*(\d+)\s*$/i);
    if (idm) {
      // The same fields as a roster selection, which is how this reads when it comes back from a request.
      out.push(...playerLinesFromIds([parseInt(idm[1]!, 10)]));
      continue;
    }
    const parts = t.split("|").map((s) => s.trim());
    if (parts.length === 2) {
      out.push({
        query: parts[0]!,
        team: parts[1] || null,
        player_id: null,
        match_salary_mm: null,
      });
    } else {
      out.push({ query: t, team: null, player_id: null, match_salary_mm: null });
    }
  }
  return out;
}
