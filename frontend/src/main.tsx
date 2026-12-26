import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { readShareHash } from "./share";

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
  if (turn !== opened) return;
  root.render(
    <React.StrictMode>
      <App key={turn} shared={shared} linkError={linkError} />
    </React.StrictMode>,
  );
}

// Pasting another trade link into an open tab changes only the hash, so the page does not reload.
window.addEventListener("hashchange", () => void open());
void open();
