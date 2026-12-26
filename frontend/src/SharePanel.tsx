import { useEffect, useRef, useState } from "react";
import type { AnalysisResult } from "./api";
import { reportFrom, viewLink } from "./report";
import { shareHash, type LinkedTrade, type Seen, type TradeRequest } from "./share";
import { tradePage } from "./tradePage";
import { assumedTeams } from "./tradeState";
import { netText, netValues, VERDICTS } from "./verdict";

const BUTTON =
  "min-h-11 rounded-md border border-line bg-field px-4 text-sm font-medium text-ink2 hover:border-muted hover:bg-panel";

/** On this address the app runs on the reader's own computer, so its links open nowhere else. */
const LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);

export function SharePanel({ request, result }: { request: TradeRequest | LinkedTrade; result: AnalysisResult }) {
  const [message, setMessage] = useState("");
  const [uncopied, setUncopied] = useState("");
  // Both are about the trade before.
  useEffect(() => {
    setMessage("");
    setUncopied("");
  }, [result]);

  const appUrl = async () =>
    `${window.location.origin}${window.location.pathname}${await shareHash(request, result)}`;

  const copy = async (text: string, copied: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setUncopied("");
      setMessage(copied);
    } catch {
      setUncopied(text);
      setMessage("The browser did not allow copying. Copy the link from the box.");
    }
  };

  const copyViewLink = async () =>
    copy(await viewLink(result, assumedTeams(request)), "Link copied. Anyone can open it to read this verdict and the reasons for it.");

  const copyAppLink = async () =>
    copy(
      await appUrl(),
      LOCAL
        ? "Editable link copied. It opens only on this computer, while the app is running."
        : "Editable link copied. It opens the trade in this app.",
    );

  const savePage = async () => {
    const name = `${[...result.teams.map((t) => t.label), "trade", result.trade_rules.trade_date].join("-")}.html`;
    download(name, tradePage(reportFrom(result, assumedTeams(request)), LOCAL ? null : await appUrl()), "text/html");
    setUncopied("");
    setMessage(`Saved ${name}. Anyone can open it in a browser, without this app.`);
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void copyViewLink()} className={BUTTON}>
          Copy link
        </button>
        <button type="button" onClick={() => void copyAppLink()} className={BUTTON}>
          Copy editable link
        </button>
        <button type="button" onClick={() => void savePage()} className={BUTTON}>
          Save as page
        </button>
        <button
          type="button"
          onClick={() => download("trade_analysis.json", JSON.stringify(result, null, 2), "application/json")}
          className={BUTTON}
        >
          Download JSON
        </button>
      </div>
      <p className="mt-3 text-sm text-muted" role="status">
        {message}
      </p>
      {uncopied && (
        <input
          readOnly
          aria-label="Trade link"
          value={uncopied}
          onFocus={(e) => e.target.select()}
          className="mt-2 min-h-11 w-full rounded-md border border-control bg-field px-3 text-sm text-ink"
        />
      )}
    </div>
  );
}

export function sameAnswer(seen: Seen, now: AnalysisResult): boolean {
  return now.trade_rules.status === seen.status && netText(netValues(now)) === netText(seen.nets);
}

/** What a link or a saved version said when it was made, and whether the answer is still the same. */
export function SeenThen({
  seen,
  now,
  same,
  error,
  changed,
  version,
  focus = false,
}: {
  seen: Seen;
  /** Today's answer to the trade in the link; null until it is in. */
  now: AnalysisResult | null;
  /** Today's answer is the one in the link. */
  same: boolean;
  /** Why the trade in the link got no answer today. */
  error: string;
  /** The form no longer holds the trade in the link. */
  changed: boolean;
  /** The saved version it was opened from, by name. Absent for a link. */
  version?: string;
  /** Take focus, when opening a version replaced the page that had it. */
  focus?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current!.focus();
  }, []);
  const source = version ? "version" : "link";
  return (
    <section className="mb-6 border-b border-line pb-6 text-base">
      <h2 ref={heading} tabIndex={-1} className="font-semibold text-ink">
        {version ? `This is ${version}, saved on ${seen.on}.` : `This trade came from a link made on ${seen.on}.`}
      </h2>
      <p className="mt-1 text-ink2">
        {version ? "Answer when saved" : "Answer in the link"}: {VERDICTS[seen.status]}. Value, received minus sent: {netText(seen.nets)}.
      </p>
      {now && (
        <p className={`mt-1 ${same ? "text-ink2" : "text-wait"}`}>
          {same
            ? "The answer is the same with the data loaded now."
            : `The answer is now: ${VERDICTS[now.trade_rules.status]}. Value: ${netText(netValues(now))}. The player data, values or rules have changed since${version ? "" : ", or the link was edited"}.`}
        </p>
      )}
      {error && (
        <p className="mt-1 text-bad" role="alert">
          This {version ? "saved" : "shared"} trade cannot be checked any more. {error}
        </p>
      )}
      {changed && (
        <p className="mt-1 text-wait">
          The form now holds a different trade. It was edited, or part of the trade in the {source} is no longer in the data.
        </p>
      )}
    </section>
  );
}

function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
