import type { ExceptionType, TradeRules } from "./api";
import { parsePlayerLines } from "./playerLines";
import type { TradeRequest } from "./share";
import { teamBody, type TeamDraft } from "./teamDraft";

/** Whether the form holds something that can be checked, and what is missing if not. */
export type FormState =
  | { kind: "empty" }
  | { kind: "waiting"; teams: string[] }
  | { kind: "incomplete"; message: string }
  | { kind: "ready"; request: TradeRequest };

/** Where the check stands for the trade in the form now. */
export type Progress =
  | Exclude<FormState, { kind: "ready" }>
  | { kind: "checking" }
  | { kind: "failed"; message: string }
  | { kind: "settled" };

function sendsNothing(t: TeamDraft): boolean {
  return (
    t.rosterIds.length + t.pickIds.length + t.rightsIds.length + parsePlayerLines(t.manualText).length === 0 &&
    Object.values(t.cash).every((amount) => !amount.trim())
  );
}

export function readForm(
  drafts: TeamDraft[],
  form: {
    leagueYear: number;
    tradeDate: string;
    /** The date box holds only part of a date, so its value is blank. */
    dateUnfinished: boolean;
    types: ExceptionType[];
    /** Teams whose cap figures are on the way. */
    waiting: string[];
  },
): FormState {
  if (drafts.every(sendsNothing)) return { kind: "empty" };
  if (form.waiting.length > 0) return { kind: "waiting", teams: form.waiting };
  // A year being typed passes through 0002 and 0020.
  if (form.dateUnfinished || (form.tradeDate && form.tradeDate < "2000")) {
    return { kind: "incomplete", message: "Finish the trade date in Trade settings." };
  }
  const labels = drafts.map((d) => d.label);
  try {
    const [team_a, team_b, ...more_teams] = drafts.map((d) =>
      teamBody(d, labels.filter((l) => l !== d.label), form.types),
    );
    return {
      kind: "ready",
      request: {
        league_year: form.leagueYear,
        trade_date: form.tradeDate || null,
        team_a: team_a!,
        team_b: team_b!,
        more_teams,
      },
    };
  } catch (e) {
    return { kind: "incomplete", message: e instanceof Error ? e.message : String(e) };
  }
}

/** What the verdict line shows. */
export type Face = {
  /** null when the line is not a verdict. */
  status: TradeRules["status"] | null;
  text: string;
  detail: string;
  /** The verdict is for the trade as it was before the last change. */
  muted: boolean;
  /** Say that a check is running. */
  busy: boolean;
  canRetry: boolean;
};

export type Verdict = { status: TradeRules["status"]; text: string; detail: string };

const plain = (text: string, detail = ""): Face => ({
  status: null,
  text,
  detail,
  muted: false,
  busy: false,
  canRetry: false,
});

export const EMPTY_FACE = plain("Add a player to check the trade");

/**
 * The verdict line after `last`. A verdict stays, muted, while its replacement is worked out.
 * Nothing announces a wait until it is `slow`, so that quick answers don't flicker.
 */
export function nextFace(last: Face, progress: Progress, slow: boolean, verdict: Verdict | null): Face {
  switch (progress.kind) {
    case "empty":
      return EMPTY_FACE;
    case "settled":
      return { ...verdict!, muted: false, busy: false, canRetry: false };
    case "incomplete":
      return plain("Not checked yet", progress.message);
    case "failed":
      return { ...plain("The check failed", progress.message), canRetry: true };
    case "waiting":
      return slow ? plain("Waiting for cap figures", progress.teams.join(", ")) : muted(last);
    case "checking":
      if (!slow) return muted(last);
      return last.status ? { ...muted(last), busy: true } : { ...plain("Checking"), busy: true };
  }
}

/** Only a verdict can be out of date. Any other line stays as it is. */
function muted(face: Face): Face {
  return { ...face, muted: face.status !== null, canRetry: false };
}
