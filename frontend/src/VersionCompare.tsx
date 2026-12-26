import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MiniLadder } from "./ApronLadder";
import { animate } from "./motion";
import { teamColors } from "./teamColors";
import { StatusIcon } from "./VerdictLine";
import {
  ABSENT,
  compare,
  differ,
  MAX_VERSIONS,
  versionName,
  versionScale,
  type Answer,
  type Row,
  type Version,
  type VersionState,
} from "./versions";

const BUTTON = "min-h-11 rounded-md border border-line bg-field px-4 text-base font-semibold text-accent hover:bg-panel";
const STATUS_TEXT: Record<Answer["status"], string> = {
  allowed: "text-good",
  conditional: "text-wait",
  undecided: "text-wait",
  not_allowed: "text-bad",
};

/** Saved versions of a trade side by side, each with the answer it had when it was saved. */
export function VersionCompare({
  versions,
  blocked,
  damaged,
  inForm,
  now,
  state,
  onSave,
  onOpen,
  onRemove,
  onRestore,
}: VersionState & {
  /** The version that holds the same trade as the form. */
  inForm?: number;
  /** The answer to the trade in the form; null until it is in. */
  now: Answer | null;
  /** Where the check of the trade in the form stands. */
  state: "ready" | "checking" | "empty" | "unanswered";
  /** `replaces` is the version to update. Resolves to null when there is no room. */
  onSave: (replaces?: number) => Promise<Version | null>;
  onOpen: (version: Version) => void;
  onRemove: (number: number) => void;
  onRestore: (version: Version) => void;
}) {
  const [message, setMessage] = useState("");
  const [removed, setRemoved] = useState<Version | null>(null);
  const undo = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // The button that had focus went with the version.
    if (removed) undo.current?.focus();
  }, [removed]);

  if (versions.length === 0 && !removed && state === "empty" && damaged === 0) return null;

  const match = versions.find((v) => v.number === inForm);
  const unchanged = match !== undefined && now !== null && sameAnswer(match.answer, now);
  const full = versions.length >= MAX_VERSIONS && !match;
  const canSave = state === "ready" && !unchanged && !full;

  const save = async () => {
    if (full) return;
    if (state === "checking") return setMessage("Still checking. Save it once the answer is in.");
    if (!canSave) return;
    const version = await onSave(match?.number);
    setRemoved(null);
    setMessage(version ? `${match ? "Updated" : "Saved"} ${versionName(version)}.` : "");
  };

  const hint =
    state === "unanswered"
      ? "The trade in the form has no answer yet, so it can't be saved."
      : full && state !== "empty"
        ? "Four versions are saved. Remove one to save this trade."
        : versions.length === 0 && state !== "empty"
          ? "Save this trade, change it, then save again to compare the two."
          : versions.length === 1 && match
            ? "Change the trade and save it again to compare the two."
            : "";

  return (
    <section aria-labelledby="saved-versions">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <h2 id="saved-versions" ref={heading} tabIndex={-1} className="heading">
          Saved versions
        </h2>
        {state !== "empty" && (
          <button
            type="button"
            onClick={() => void save()}
            aria-disabled={full || (!canSave && state !== "checking")}
            className={`${BUTTON} aria-disabled:cursor-default aria-disabled:border-transparent aria-disabled:bg-transparent aria-disabled:px-0 aria-disabled:text-muted`}
          >
            {!match ? "Save this version" : unchanged ? `Saved as ${versionName(match)}` : `Update ${versionName(match)}`}
          </button>
        )}
        <div className="flex min-h-11 items-center gap-x-4 text-base text-ink2">
          <p role="status">{message}</p>
          {removed && (
            <button
              ref={undo}
              type="button"
              className={BUTTON}
              onClick={() => {
                onRestore(removed);
                setRemoved(null);
                setMessage(`${versionName(removed)} is back.`);
                heading.current!.focus();
              }}
            >
              Undo
            </button>
          )}
        </div>
      </div>
      {hint && <p className="mt-1 text-base text-ink2">{hint}</p>}
      {blocked && (
        <p className="mt-1 text-base text-wait">
          This browser is blocking storage, so versions last only until you close or reload this page.
        </p>
      )}
      {damaged > 0 && (
        <p className="mt-1 text-base text-wait">
          {damaged === 1 ? "One saved version" : `${damaged} saved versions`} could not be read. Saving again clears what is left of it.
        </p>
      )}
      {versions.length > 0 && (
        <>
          <p className="mt-1 text-base text-ink2">Each answer is from the day it was saved. Open a version to check it again.</p>
          <Table
            versions={versions}
            header={(v) => (
              <>
                {v.number === inForm && (
                  <p className="mt-1 text-base font-semibold text-ink">
                    In the form now
                    {now && (unchanged ? ". Same answer today." : <span className="block text-wait">{changeNote(v.answer, now)}</span>)}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {v.number !== inForm && (
                    <button type="button" onClick={() => onOpen(v)} className={BUTTON}>
                      Open<span className="sr-only"> {versionName(v)}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() => {
                      onRemove(v.number);
                      setRemoved(v);
                      setMessage(`Removed ${versionName(v)}.`);
                    }}
                  >
                    Remove<span className="sr-only"> {versionName(v)}</span>
                  </button>
                </div>
              </>
            )}
          />
        </>
      )}
    </section>
  );
}

const sameAnswer = (a: Answer, b: Answer) => JSON.stringify(a) === JSON.stringify(b);

function changeNote(then: Answer, now: Answer): string {
  return then.text === now.text ? "Some figures have changed since." : `Today's answer: ${now.text}`;
}

/** A table on a wide screen. On a narrow one each line is a small grid, two versions across. */
function Table({ versions, header }: { versions: Version[]; header: (v: Version) => ReactNode }) {
  const answers = versions.map((v) => v.answer);
  const groups = compare(answers);
  const colors = teamColors(groups.map((g) => g.team));
  const several = versions.length > 1;
  const seasons = differ(versions.map((v) => String(v.trade.league_year)));

  const table = useRef<HTMLTableElement>(null);
  const shown = useRef(versions);
  useLayoutEffect(() => {
    if (shown.current === versions) return;
    shown.current = versions;
    animate(table.current!, "swap", { from: { opacity: 0 }, to: { opacity: 1 } });
  }, [versions]);

  const verdicts = answers.map((a) => [a.text, ...a.assumed].join("|"));
  const line = (name: string, differs: boolean, cell: (v: Version, i: number) => ReactNode) => (
    <tr role="row" className={`${ROW} gap-y-2 border-t border-line py-3 lg:py-0`}>
      <th role="rowheader" scope="row" className={`${NAME} text-base font-semibold text-ink2`}>
        {name}
        {several && !differs && <span className="font-normal text-muted max-lg:before:content-['_·_'] lg:block"> Same in all</span>}
      </th>
      {versions.map((v, i) => (
        <td key={v.number} role="cell" className={CELL}>
          <span className="block text-sm text-muted lg:hidden" aria-hidden>
            {versionName(v)}
          </span>
          {cell(v, i)}
        </td>
      ))}
    </tr>
  );

  return (
    <table
      ref={table}
      role="table"
      aria-label="Saved versions"
      className="mt-5 block w-full border-b border-line text-left lg:table lg:table-fixed"
      style={{ maxWidth: `${12 + 22 * versions.length}rem` }}
    >
      <thead role="rowgroup" className="block lg:table-header-group">
        <tr role="row" className={`${ROW} gap-y-6 pb-4`}>
          <td role="cell" className="hidden w-48 lg:table-cell" />
          {versions.map((v) => (
            <th key={v.number} role="columnheader" scope="col" className={`${CELL} font-normal`}>
              <span className="font-display text-3xl font-extrabold leading-none">{versionName(v)}</span>
              <span className="mt-1 block text-sm text-muted">
                Saved {v.seen.on}
                <span className="block">
                  Trade on {v.trade.trade_date}
                  {seasons && `, ${v.trade.league_year - 1}-${String(v.trade.league_year % 100).padStart(2, "0")} season`}
                </span>
              </span>
              {header(v)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block lg:table-row-group">
        {line("Verdict when saved", differ(verdicts), (v) => (
          <>
            <span className={`flex gap-2 font-display text-2xl font-extrabold leading-tight ${STATUS_TEXT[v.answer.status]}`}>
              <StatusIcon status={v.answer.status} />
              <span className="min-w-0">{v.answer.text}</span>
            </span>
            {v.answer.assumed.length > 0 && (
              <span className="mt-1 block text-base text-ink2">
                Assumed below the first apron: {v.answer.assumed.join(", ")}
              </span>
            )}
          </>
        ))}
      </tbody>
      {groups.map(({ team, rows }) => (
        <tbody key={team} role="rowgroup" className="block lg:table-row-group">
          <tr role="row" className="block border-t-2 border-ink lg:table-row">
            <th role="rowheader" scope="rowgroup" colSpan={versions.length + 1} className="block pt-3 lg:table-cell">
              <span className="flex items-center gap-2 font-display text-2xl font-extrabold leading-none">
                <span className="size-4 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: colors[team] }} aria-hidden />
                {team}
              </span>
            </th>
          </tr>
          {rows.map((r) => (
            <Fragment key={r.name}>
              {line(r.name, r.differs, (v, i) => (
                <Value row={r} text={r.cells[i]!} strong={r.differs} answers={answers} answer={v.answer} team={team} color={colors[team]!} />
              ))}
            </Fragment>
          ))}
        </tbody>
      ))}
    </table>
  );
}

const ROW = "grid grid-cols-2 gap-x-4 lg:table-row";
const NAME = "col-span-2 lg:w-48 lg:py-3 lg:pr-4 lg:align-top";
const CELL = "min-w-0 align-top lg:py-3 lg:pr-6";

/** Differences are large and heavy; a value that is the same in every version steps back. */
function Value({
  row,
  text,
  strong,
  answers,
  answer,
  team,
  color,
}: {
  row: Row;
  text: string;
  strong: boolean;
  answers: Answer[];
  answer: Answer;
  team: string;
  color: string;
}) {
  const number = text !== ABSENT && (row.name === "Trade value" || row.name === "Salary change");
  const look = strong
    ? number
      ? "font-display text-2xl font-extrabold leading-tight text-ink"
      : "text-base font-semibold text-ink"
    : "text-base text-ink2";
  const words = <span className={`block min-w-0 break-words tabular-nums ${look}`}>{text}</span>;
  const apron = row.name === "Apron position" && answer.teams.find((t) => t.label === team)?.apron;
  const scale = apron && versionScale(answers, answer);
  if (!scale) return words;
  return (
    <span className="flex items-start gap-3">
      <span className="shrink-0 px-1.5 py-1" style={{ backgroundColor: color }}>
        <MiniLadder apron={apron} scale={scale} height={4.25} />
      </span>
      {words}
    </span>
  );
}
