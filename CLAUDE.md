# NBA Trade Emulator

This app checks a mock NBA trade against the salary rules and says which team it favors.
The FastAPI backend is at the repo root (`webapp.py`, `trade_logic.py`), and the React and Vite frontend is in `frontend/`.

## Checks

Run `pytest tests/ -q` at the root, then these in `frontend/`:

```bash
npm ci
npm run build
npm run build:viewer
npm test
```

## Run the app and take screenshots

After a build, `uvicorn webapp:app --port 8000` at the root serves the API and the frontend on one port.
With it running, `node scripts/screenshots.mjs` in `frontend/` saves each main state at two sizes and in both themes.
It fails if a state does not show what it should. Playwright is not a project dependency, and the script says how to get it.

## Rules

- `cba_rules.py` and `trade_rules.py` decide whether a trade is legal. The frontend shows their answer and never recalculates it.
- A salary that is not on file is "unknown". Never show it or count it as $0.
- Old `#trade=1.` and `#view=1.` links must keep opening, so any new field in them is optional.
- The read-only viewer never includes player statistics.
- Durations and easings come from the CSS variables in `frontend/src/index.css`, read through `frontend/src/motion.ts`.
