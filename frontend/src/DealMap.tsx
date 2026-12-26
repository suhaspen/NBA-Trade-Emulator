import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { DealAsset } from "./dealAssets";
import { idAfter, mapAssets, mapLines, sendElsewhere, type AssetKind, type MapAsset, type MapLine } from "./mapAssets";
import { arrow, nodeCenters, NODE, placeTags, tagWidth, type Point } from "./mapLayout";
import { animate } from "./motion";
import type { ChangeTeam, TeamDraft } from "./teamDraft";

const KIND: Record<AssetKind, { word: string; legend: string; stroke: { strokeDasharray?: string; strokeLinecap?: "round"; strokeWidth: number } }> = {
  player: { word: "Player", legend: "Players", stroke: { strokeWidth: 2.5 } },
  pick: { word: "Pick or rights", legend: "Picks and draft rights", stroke: { strokeWidth: 2.5, strokeDasharray: "9 6" } },
  cash: { word: "Cash", legend: "Cash", stroke: { strokeWidth: 4, strokeDasharray: "0 8", strokeLinecap: "round" } },
};

type Send = (to: string, pointer: boolean) => void;

/** Who sends what to whom, for three or more teams: a diagram on a wide screen and a list on every one. */
export function DealMap({
  drafts,
  sent,
  colors,
  selected,
  onSelect,
  change,
  heading,
}: {
  drafts: TeamDraft[];
  /** What each team sends, named, by draft id. */
  sent: Record<number, DealAsset[]>;
  colors: Record<string, string>;
  /** Id of the asset whose path is highlighted. */
  selected: string | null;
  onSelect: (id: string | null) => void;
  change: (id: number, change: Parameters<ChangeTeam>[0]) => void;
  heading: RefObject<HTMLHeadingElement>;
}) {
  const teams = drafts.map((d) => d.label);
  const assets = mapAssets(drafts, sent);
  const chosen = assets.find((a) => a.id === selected);
  /** An asset that moves gets a new place in the list, and focus goes along. */
  const follow = useRef<{ pointer: boolean } | null>(null);
  /** Set for the one render after a move by pointer, which is shown moving. */
  const slides = useRef(false);

  useLayoutEffect(() => {
    if (!follow.current || !chosen) return;
    document.getElementById(mapItemId(chosen.id))?.focus({ preventScroll: follow.current.pointer });
    follow.current = null;
  }, [chosen?.id, chosen?.to]);

  // After the effects of the tag inside, which reads it.
  useLayoutEffect(() => {
    slides.current = false;
  });

  // Otherwise a selection would come back with an asset that is taken out and put in again.
  const gone = selected !== null && !chosen;
  useEffect(() => {
    if (gone) onSelect(null);
  }, [gone]);
  useEffect(() => () => onSelect(null), []);

  const send: Send = (to, pointer) => {
    if (!chosen) return;
    follow.current = { pointer };
    slides.current = pointer;
    change(chosen.draftId, (t) => sendElsewhere(t, chosen, to));
    onSelect(idAfter(chosen, to));
  };

  return (
    <section
      className="mt-12"
      aria-labelledby="deal-map"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !chosen) return;
        // The buttons that had focus go away with the selection.
        document.getElementById(mapItemId(chosen.id))?.focus();
        onSelect(null);
      }}
    >
      <h2 id="deal-map" ref={heading} tabIndex={-1} className="heading">
        Deal map
      </h2>
      <p className="mt-2 text-base text-muted">
        {assets.length > 0
          ? "Select anything in the trade to see its path and send it to another team."
          : "Send a player, a pick or cash, and its path shows here."}
      </p>
      <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-base text-ink2" aria-label="Line styles">
        {(Object.keys(KIND) as AssetKind[]).map((kind) => (
          <li key={kind} className="flex items-center gap-2">
            <Sample kind={kind} />
            {KIND[kind].legend}
          </li>
        ))}
      </ul>
      <div className="mt-4 grid gap-8 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <Diagram teams={teams} colors={colors} lines={mapLines(assets)} chosen={chosen} slides={slides} onSelect={onSelect} onSend={send} />
        <div className="grid content-start gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-1">
          {teams.map((team) => (
            <Gets
              key={team}
              team={team}
              color={colors[team]!}
              assets={assets.filter((a) => a.to === team)}
              chosen={chosen}
              onSelect={onSelect}
              onSend={send}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

/** The list's button for an asset. */
export const mapItemId = (id: string) => `deal-map ${id}`;

/** A short piece of the line an asset is drawn with. */
function Sample({ kind }: { kind: AssetKind }) {
  return (
    <svg width="36" height="8" className="shrink-0" fill="none" stroke="currentColor" aria-hidden>
      <path d="M2 4h32" {...KIND[kind].stroke} />
    </svg>
  );
}

function Gets({
  team,
  color,
  assets,
  chosen,
  onSelect,
  onSend,
}: {
  team: string;
  color: string;
  assets: MapAsset[];
  chosen?: MapAsset;
  onSelect: (id: string | null) => void;
  onSend: Send;
}) {
  return (
    <section aria-label={`${team} gets`}>
      <h3 className="flex items-center gap-2 pb-1 text-base font-semibold">
        <span className="h-4 w-2 shrink-0 ring-1 ring-inset ring-ink/20" style={{ backgroundColor: color }} aria-hidden />
        {team} gets
      </h3>
      {assets.length === 0 && <p className="border-t border-line py-2 text-base text-muted">Nothing yet</p>}
      <ul>
        {assets.map((a) => {
          const open = a.id === chosen?.id;
          return (
            <li key={a.id} className={`border-t border-line ${open ? "bg-panel" : ""}`}>
              <button
                id={mapItemId(a.id)}
                type="button"
                aria-expanded={open}
                onClick={() => onSelect(open ? null : a.id)}
                className="flex min-h-11 w-full items-center gap-3 px-2 py-1 text-left text-base hover:bg-panel focus-visible:-outline-offset-2"
              >
                <Sample kind={a.kind} />
                <span className="sr-only">{KIND[a.kind].word}: </span>
                <span className="min-w-0 flex-1 break-words font-semibold">{a.name}</span>
                <span className="shrink-0 text-sm text-ink2">from {a.from}</span>
              </button>
              {open && (
                <div className="flex flex-wrap gap-2 px-2 pb-2">
                  {a.others.map((to) => (
                    <button
                      key={to}
                      type="button"
                      onClick={(e) => onSend(to, e.detail > 0)}
                      className="min-h-11 rounded-md border border-line bg-canvas px-3 text-base font-semibold text-accent transition-transform duration-[--motion-press] active:scale-95 motion-reduce:transform-none"
                    >
                      Send to {to}
                    </button>
                  ))}
                  {a.others.length === 0 && (
                    <p className="text-base text-ink2">{a.from} already sends cash to every other team.</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Only for the eye and the pointer. The list beside it says and does the same. */
function Diagram({
  teams,
  colors,
  lines,
  chosen,
  slides,
  onSelect,
  onSend,
}: {
  teams: string[];
  colors: Record<string, string>;
  lines: MapLine[];
  chosen?: MapAsset;
  slides: MutableRefObject<boolean>;
  onSelect: (id: string | null) => void;
  onSend: Send;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(() => setWidth(el.current?.clientWidth ?? 0));
    observer.observe(el.current!);
    return () => observer.disconnect();
  }, []);

  const height = teams.length > 4 ? 560 : 480;
  const nodes = nodeCenters(teams.length, width, height);
  const center = (team: string) => nodes[teams.indexOf(team)]!;
  const drawn = lines.map((line) => {
    const more = line.assets.length - 1;
    return {
      line,
      arrow: arrow(center(line.from), center(line.to), teams.length),
      name: line.assets[0]!.name + (more > 0 ? ` +${more}` : ""),
      active: chosen !== undefined && line.from === chosen.from && line.to === chosen.to,
    };
  });
  const tags = placeTags(drawn, nodes, width, height);
  const at = drawn.findIndex((l) => l.active);

  /** A line that carries several things goes through them, one a click. */
  const pick = (line: MapLine) => {
    const now = line.assets.findIndex((a) => a.id === chosen?.id);
    const next = line.assets[now + 1];
    onSelect(next?.id ?? null);
    // The keyboard goes on from the same asset in the list.
    if (next) document.getElementById(mapItemId(next.id))?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={el}
      className="relative self-start max-lg:hidden lg:sticky"
      // Stays in view beside a long list, but only if all of it fits above the deal bar. If not, `top` is far off the screen.
      style={{ height, top: `min(1rem, (100dvh - var(--deal-bar, 0px) - ${height}px - 1rem) * 1000)` }}
      aria-hidden
    >
      {width > 0 && (
        <>
          <svg width={width} height={height} className="absolute inset-0" fill="none">
            {/* The highlighted line goes on top of the others, drawn as what is selected on it. */}
            {[...drawn].sort((a, b) => Number(a.active) - Number(b.active)).map(({ line, arrow: { d, head }, active }) => (
              <g
                key={`${line.from} ${line.to}`}
                data-line={`${line.from} ${line.to}`}
                onClick={() => pick(line)}
                className={`cursor-pointer ${active ? "text-ink" : "text-muted"}`}
              >
                <path d={d} stroke="transparent" strokeWidth="20" />
                <path d={d} stroke="currentColor" {...KIND[active ? chosen!.kind : line.kind].stroke} {...(active && { strokeWidth: 5 })} />
                <path d={head} fill="currentColor" />
              </g>
            ))}
          </svg>
          {teams.map((team, i) => {
            const offered = chosen?.others.includes(team);
            return (
              <div
                key={team}
                data-node={team}
                onClick={offered ? () => onSend(team, true) : undefined}
                className={`absolute flex flex-col items-center justify-center text-white ring-1 ring-inset ring-white/25 ${offered ? "cursor-pointer outline outline-[3px] outline-offset-2 outline-accent" : ""}`}
                style={{ ...NODE, left: nodes[i]!.x - NODE.width / 2, top: nodes[i]!.y - NODE.height / 2, backgroundColor: colors[team] }}
              >
                <span className="font-display text-3xl font-extrabold leading-none">{team}</span>
                {offered && <span className="text-sm font-semibold leading-tight">Send here</span>}
              </div>
            );
          })}
          {drawn.map(({ line, name, active }, i) => {
            const tag = tags[i];
            if (!tag || active) return null;
            return (
              <div
                key={`${line.from} ${line.to}`}
                data-tag
                onClick={() => pick(line)}
                className="absolute cursor-pointer truncate border border-line bg-canvas px-2 text-center text-sm font-semibold leading-[1.625rem] text-ink"
                style={tag.box}
              >
                {tag.short ? line.assets.length : name}
              </div>
            );
          })}
          {chosen && at >= 0 && (
            <ChosenTag
              key={`${chosen.draftId} ${chosen.name}`}
              name={chosen.name}
              center={tags[at] && !tags[at]!.short ? tags[at]!.center : drawn[at]!.arrow.at(0.5)}
              area={width}
              slides={slides}
            />
          )}
        </>
      )}
    </div>
  );
}

/** The name of the selected asset, on its line. It slides over when the asset is sent somewhere else. */
function ChosenTag({ name, center, area, slides }: { name: string; center: Point; area: number; slides: MutableRefObject<boolean> }) {
  const el = useRef<HTMLDivElement>(null);
  const width = tagWidth(name);
  const x = Math.min(Math.max(center.x - width / 2, 0), area - width);
  const transform = `translate(${x}px, ${center.y - 14}px)`;
  const last = useRef({ transform, area });

  useLayoutEffect(() => {
    const { transform: from, area: before } = last.current;
    last.current = { transform, area };
    // A resized window moves it too, but nothing happened in the deal.
    if (from === transform || !slides.current || before !== area) return;
    const running = el.current!.getAnimations().length > 0;
    animate(el.current!, "move", { from: running ? {} : { transform: from }, to: { transform } });
  }, [transform, area]);

  return (
    <div
      ref={el}
      data-chosen
      className="pointer-events-none absolute left-0 top-0 truncate bg-ink px-2 text-center text-sm font-semibold leading-7 text-canvas"
      style={{ width, transform }}
    >
      {name}
    </div>
  );
}
