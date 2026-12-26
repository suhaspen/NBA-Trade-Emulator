import React from "react";
import ReactDOM from "react-dom/client";
import App, { type AddressState } from "./App";
import "./index.css";
import { readShareHash, type SharedTrade } from "./share";
import { KEY as VERSIONS_KEY, versionName, versions, type Version } from "./versions";

const root = ReactDOM.createRoot(document.getElementById("root")!);
let opened = 0;

/** Start the app on the trade in the address, if there is one. */
async function open() {
  const turn = ++opened;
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
  const again = window.location.hash === version.link;
  window.history[again ? "replaceState" : "pushState"](state, "", version.link);
  start(version, "", true);
}

function start(shared: SharedTrade | null, linkError: string, arriving = false) {
  root.render(
    <React.StrictMode>
      <App key={opened} shared={shared} linkError={linkError} onOpenVersion={openVersion} arriving={arriving} />
    </React.StrictMode>,
  );
}

// Pasting another trade link into an open tab, or going back, changes only the hash, so the page does not reload.
window.addEventListener("hashchange", () => void open());
// Another tab saved or removed a version.
window.addEventListener("storage", (e) => {
  // The key is null when everything was cleared.
  if (e.key === null || e.key === VERSIONS_KEY) void versions.load();
});
void versions.load();
void open();
