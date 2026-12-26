import { animate } from "./motion";

/** Room around the travelling name, in px. */
const PAD = 6;

const travelling = (key: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-travelling]")].find((el) => el.dataset.travelling === key);

/** Sends a copy of a player's name from his row to his new team in the deal bar. It never takes input. */
export function travelToBar(key: string, row: HTMLElement, name: string, team: string, color: string) {
  // With reduced motion the bar still fades the name in, but nothing moves.
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const copy = reduced ? null : travelling(key) ?? place(key, row, name);
  if (copy) copy.style.backgroundColor = color;

  // The bar gets the name in a render after this one.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      // Undone in the meantime.
      if (copy && (!copy.isConnected || copy.dataset.back)) return;
      const target = landing(team, name);
      if (!target) return copy?.remove();
      animate(target, "move", { from: { opacity: 0 }, to: { opacity: 1 } });
      if (copy) move(copy, transformTo(copy, target));
    }),
  );
  if (copy) delete copy.dataset.back;
}

/** Turns a name that is still on its way around. */
export function travelBack(key: string) {
  const copy = travelling(key);
  if (!copy) return;
  copy.dataset.back = "true";
  move(copy, "none");
}

function place(key: string, row: HTMLElement, name: string): HTMLElement {
  const from = row.getBoundingClientRect();
  const copy = document.createElement("div");
  copy.dataset.travelling = key;
  copy.ariaHidden = "true";
  copy.textContent = name;
  copy.className =
    "pointer-events-none fixed z-30 origin-top-left whitespace-nowrap font-display text-xl font-extrabold leading-tight text-white ring-1 ring-white/25";
  copy.style.padding = `0 ${PAD}px`;
  document.body.append(copy);
  copy.style.left = `${from.left - PAD}px`;
  copy.style.top = `${from.top + (from.height - copy.offsetHeight) / 2}px`;
  return copy;
}

/** The name in the bar on screen, or the count that stands for it there. */
function landing(team: string, name: string): HTMLElement | undefined {
  const lists = [...document.querySelectorAll<HTMLElement>("[data-deal-gets]")];
  const list = lists.find((el) => el.dataset.dealGets === team && el.getClientRects().length > 0);
  const parts = [...(list?.children ?? [])] as HTMLElement[];
  return parts.find((el) => el.textContent === name) ?? parts.at(-1);
}

function transformTo(copy: HTMLElement, target: HTMLElement): string {
  const to = target.getBoundingClientRect();
  const size = (el: HTMLElement) => parseFloat(getComputedStyle(el).fontSize);
  const scale = size(target) / size(copy);
  const x = to.left - PAD * scale - parseFloat(copy.style.left);
  const y = to.top + (to.height - copy.offsetHeight * scale) / 2 - parseFloat(copy.style.top);
  return `translate(${x}px, ${y}px) scale(${scale})`;
}

function move(copy: HTMLElement, transform: string) {
  const moving = animate(copy, "move", { to: { transform } });
  if (moving) moving.onfinish = () => copy.remove();
  else copy.remove();
}
