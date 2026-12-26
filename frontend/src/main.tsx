import React from "react";
import ReactDOM from "react-dom/client";
import App, { type AddressState, type KeptForm } from "./App";
import "./index.css";
import { readShareHash, type SharedTrade } from "./share";
import { KEY as VERSIONS_KEY, versionName, versions, type Version } from "./versions";

const root = ReactDOM.createRoot(document.getElementById("root")!);
let opened = 0;

/** Start the app on the trade in the address, if there is one. */
async function open() {
  const turn = ++opened;
  const kept = (window.history.state as AddressState)?.form;
  if (kept) return start(null, "", { kept });
  let shared = null;
  let linkError = "";
  try {
    shared = await readShareHash(window.location.hash);
  } catch (e) {
    linkError = (e as Error).message;
  }
  if (turn === opened) start(shared, linkError);
}

/** Start the app on a saved version. Going back in the browser returns to the trade before it. */
function openVersion(version: Version) {
  opened++;
  const state: AddressState = { version: versionName(version) };
  // A form kept with the address must stay there to go back to.
  const again = window.location.hash === version.link && !(window.history.state as AddressState)?.form;
  window.history[again ? "replaceState" : "pushState"](state, "", version.link);
  start(version, "", { arriving: true });
}

function start(shared: SharedTrade | null, linkError: string, { arriving = false, kept }: { arriving?: boolean; kept?: KeptForm } = {}) {
  root.render(
    <React.StrictMode>
      <App key={opened} shared={shared} linkError={linkError} kept={kept} onOpenVersion={openVersion} arriving={arriving} />
    </React.StrictMode>,
  );
}

// Pasting another trade link into an open tab, or going back, changes only the hash, so the page does not reload.
window.addEventListener("hashchange", () => void open());
// Two entries can share an address and still hold different forms, which changes no hash.
window.addEventListener("popstate", () => void open());
// Another tab saved or removed a version.
window.addEventListener("storage", (e) => {
  // The key is null when everything was cleared.
  if (e.key === null || e.key === VERSIONS_KEY) void versions.load();
});
void versions.load();
void open();
