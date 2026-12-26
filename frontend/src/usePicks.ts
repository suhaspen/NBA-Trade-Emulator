import { useEffect, useRef, useState } from "react";
import { getPicks } from "./api";
import type { PickSheet } from "./timelinePicks";
import type { TeamDraft } from "./teamDraft";

const LOADING: PickSheet = { state: "loading" };

/** The picks of every team in the trade, by label. Selections that are no longer offered are dropped. */
export function usePicks(
  drafts: TeamDraft[],
  leagueYear: number,
  change: (id: number, change: (t: TeamDraft) => Partial<TeamDraft>) => void,
): { sheets: Record<string, PickSheet>; reload: (team: string) => void } {
  /** By season and team, so that an answer for another season is never shown for this one. */
  const [loaded, setLoaded] = useState<Record<string, PickSheet>>({});
  const asked = useRef(new Set<string>());
  const keyOf = (team: string) => `${leagueYear} ${team}`;

  const load = (team: string, again = false) => {
    const key = keyOf(team);
    if (asked.current.has(key)) return;
    asked.current.add(key);
    const put = (sheet: PickSheet) => setLoaded((all) => ({ ...all, [key]: sheet }));
    put({ state: "loading", again });
    getPicks(leagueYear, team)
      .then((r) => put({ state: "ready", picks: r.picks, frozen: r.frozen, drafts: r.drafts, asOf: r.as_of }))
      .catch(() => {
        asked.current.delete(key);
        put({ state: "failed" });
      });
  };

  const labels = drafts.map((d) => d.label);
  useEffect(() => labels.forEach((l) => load(l)), [leagueYear, labels.join()]);

  useEffect(() => {
    for (const d of drafts) {
      const sheet = loaded[keyOf(d.label)];
      if (sheet?.state !== "ready") continue;
      const offered = new Set(sheet.picks.map((p) => p.id));
      if (d.pickIds.some((id) => !offered.has(id))) {
        change(d.id, (t) => ({ pickIds: t.pickIds.filter((id) => offered.has(id)) }));
      }
    }
  }, [loaded, drafts, leagueYear]);

  return { sheets: Object.fromEntries(labels.map((l) => [l, loaded[keyOf(l)] ?? LOADING])), reload: (team) => load(team, true) };
}
