/** Read-only page for a trade carried in the address. Published by .github/workflows/pages.yml. */
import { readViewHash } from "../src/report";
import "../src/tradePage.css";
import { tradeHtml, tradeTitle } from "../src/tradePage";

const NOTE = `<p>This page shows what its link says. Anyone can edit a link, so check a surprising verdict in the
<a href="https://github.com/suhaspen/NBA-Trade-Emulator">emulator</a>.</p>`;

const page = document.getElementById("page")!;

async function show() {
  try {
    const report = await readViewHash(window.location.hash);
    if (!report) return message("There is no trade in this address. Open the full link you were sent.");
    document.title = tradeTitle(report);
    page.innerHTML = tradeHtml(report, NOTE);
  } catch (e) {
    message((e as Error).message);
  }
}

function message(text: string) {
  const p = document.createElement("p");
  p.textContent = text;
  page.replaceChildren(p);
}

window.addEventListener("hashchange", () => void show());
void show();
