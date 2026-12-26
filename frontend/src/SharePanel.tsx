import { useEffect, useRef, useState } from "react";
import type { AnalysisResult } from "./api";
import { reportFrom, viewLink } from "./report";
import { shareHash, type LinkedTrade, type Seen, type TradeRequest } from "./share";
import { tradePage } from "./tradePage";
import { assumedTeams } from "./tradeState";
import { netText, netValues, VERDICTS } from "./verdict";

const BUTTON =
  "rounded-md border border-line bg-field px-4 py-2.5 text-sm font-medium text-ink2 transition hover:border-muted hover:bg-panel";

/** On this address the app runs on the reader's own computer, so its links open nowhere else. */
const LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);

export function SharePanel({ request, result }: { request: TradeRequest | LinkedTrade; result: AnalysisResult }) {
  const [message, setMessage] = useState("");
  const [uncopied, setUncopied] = useState("");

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
          className="mt-2 w-full rounded-md border border-line bg-field px-3 py-2 text-xs text-ink"
        />
      )}
    </div>
  );
}

/** What a link said when it was made, and whether the answer is still the same. */
export function SeenThen({ seen, result }: { seen: Seen; result: AnalysisResult | null }) {
  // Someone opening a link wants the answer, which sits below a long form.
  const panel = useRef<HTMLElement>(null);
  const answered = result !== null;
  useEffect(() => {
    if (answered) panel.current?.scrollIntoView();
  }, [answered]);

  const same =
    result &&
    result.trade_rules.status === seen.status &&
    netText(netValues(result)) === netText(seen.nets);
  return (
    <section
      ref={panel}
      className="mt-8 rounded-md border border-line bg-canvas p-5 text-sm"
      role="status"
    >
      <p className="font-medium text-ink">This trade came from a link made on {seen.on}.</p>
      <p className="mt-1 text-ink2">
        Answer in the link: {VERDICTS[seen.status]}. Value, received minus sent: {netText(seen.nets)}.
      </p>
      {result && (
        <p className={`mt-1 ${same ? "text-muted" : "text-wait"}`}>
          {same
            ? "The answer is the same with the data loaded now."
            : "The answer below is different, because the player data, values or rules have changed since, or the link was edited."}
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
