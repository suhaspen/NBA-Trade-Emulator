import { useEffect, useState } from "react";
import { analyzeTrade, RejectedError, type AnalysisResult } from "./api";
import type { FormState, Progress } from "./dealState";
import type { TradeRequest } from "./share";
import type { CapState } from "./tradeState";

/** How long the form must be still before a check. */
export const CHECK_DELAY = 150;
/** How long to wait before saying that something is on its way. */
export const SLOW_DELAY = 200;
const GIVE_UP = 15_000;

/** An answer, with the request it is for and each team's cap state at the time. */
export type Checked = { request: TradeRequest; result: AnalysisResult; caps: Record<string, CapState> };

/**
 * Checks the trade in the form after every change to it. A new change cancels the check before it,
 * and an answer to anything but the latest request is dropped.
 */
export function useTradeCheck(
  form: FormState,
  caps: Record<string, CapState>,
  matches: (request: TradeRequest) => boolean,
): { done: Checked | null; progress: Progress; slow: boolean; retry: () => void } {
  const [done, setDone] = useState<Checked | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string; rejected: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const key = form.kind === "ready" ? JSON.stringify(form.request) : "";
  const answered = form.kind === "ready" && done !== null && matches(done.request);

  useEffect(() => {
    if (form.kind !== "ready" || answered) return;
    const { request } = form;
    const controller = new AbortController();
    let cancelled = false;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    setFailure(null);

    const check = async () => {
      giveUp = setTimeout(() => controller.abort(), GIVE_UP);
      try {
        const result = await analyzeTrade(request, controller.signal);
        if (!cancelled) setDone({ request, result, caps });
      } catch (e) {
        if (cancelled) return;
        const rejected = e instanceof RejectedError;
        const unanswered = e instanceof TypeError || controller.signal.aborted;
        const message = rejected
          ? e.message
          : unanswered
            ? "No answer came back from the server."
            : "The server ran into a problem.";
        setFailure({ key, rejected, message });
      } finally {
        clearTimeout(giveUp);
      }
    };
    const start = setTimeout(() => void check(), CHECK_DELAY);
    return () => {
      cancelled = true;
      clearTimeout(start);
      clearTimeout(giveUp);
      controller.abort();
    };
  }, [key, attempt]);

  // An emptied trade has no answer.
  const emptied = form.kind === "empty" && done !== null;
  useEffect(() => {
    if (emptied) setDone(null);
  }, [emptied]);

  const progress = ((): Progress => {
    if (form.kind !== "ready") return form;
    if (answered) return { kind: "settled" };
    if (failure?.key !== key) return { kind: "checking" };
    // The API understood the request but needs something changed first, so trying again would not help.
    return { kind: failure.rejected ? "incomplete" : "failed", message: failure.message };
  })();
  const slow = useSlow(progress.kind === "checking" || progress.kind === "waiting");

  const retry = () => {
    setFailure(null);
    setAttempt((n) => n + 1);
  };
  return { done: emptied ? null : done, progress, slow, retry };
}

function useSlow(busy: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setSlow(true), SLOW_DELAY);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [busy]);
  return busy && slow;
}
