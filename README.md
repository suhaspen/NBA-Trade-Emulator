# NBA Trade Emulator

A hypothetical NBA trade explorer. Pick two teams, choose a salary-matching preset, add
players and draft picks, and get back a salary-legality check, a heuristic trade value,
an optional offline ML value, and charts comparing the two packages.

Educational only. The salary rules are simplified presets, not the CBA, and the ML model
is a within-season regression, not a forecasting system. See [Limitations](#limitations).

- **Backend:** FastAPI + Pydantic, pandas, 10 routes, CSV player pool with an mtime-keyed cache.
- **Frontend:** React 18, TypeScript, Vite, Tailwind, Chart.js.
- **ML:** scikit-learn, trained offline; the API does no inference per request.

## Project layout

```
webapp.py                    FastAPI app: 10 routes, pool caching, dependency injection
trade_logic.py               Pool enrichment, player resolution, analyze_trade()
cba_rules.py                 Three aggregation-band presets
picks.py                     Draft-pick catalog with a future-year discount
season_utils.py              Calendar to NBA season id / league year
fetch_nba_league_stats.py    Build data/players.csv from the NBA Stats API
merge_bref_salaries.py       Merge contract dollars into that CSV
salary_data.py               Basketball-Reference contract parsing used by the above
ml/train_predict_vorp.py     Offline training; writes scores CSV, metrics JSON, joblib
tests/                       72 pytest cases across 9 files
frontend/                    React + Vite UI (built to frontend/dist)
data/                        players.csv, unknown_salaries.csv, season.json, ml_player_scores.csv
artifacts/                   ml_metrics.json, ml_vorp_model.joblib
scripts/experimental/        Archived notebook exports; nothing imports them
.github/workflows/ci.yml     Three CI jobs: backend, frontend, docker
```

## Architecture

| Layer | Role |
|---|---|
| `webapp.py` | Routes under `/api/*`; serves the built React app at `GET /` and mounts `frontend/dist/assets`. `get_player_pool()` is a FastAPI dependency so tests can inject a synthetic pool. |
| `trade_logic.py` | Load CSV → `enrich_player_pool` (heuristic scores + merge `data/ml_player_scores.csv`) → `analyze_trade` (heuristic and ML package totals). |
| `ml/train_predict_vorp.py` | Offline only: 60/20/20 split, Ridge vs Random Forest, two baselines, cross-validation, coefficients, permutation importance. |
| `cba_rules.py` | Three preset aggregation bands. Not a CBA simulator. |
| `picks.py` | Static pick catalog plus a future-year discount. |
| `season_utils.py` | Calendar-derived NBA season id and league year. |
| `scripts/experimental/` | Archived notebook exports. Not imported by the app, not in the Docker image, not run by CI. See that directory's README. |

### How trade analysis works

1. Resolve each player: `player_id` if given, otherwise a name substring with optional
   team disambiguation, falling back to a Unicode-normalized match.
2. Salary for matching: `aggregation_salary_mm`, which defaults to the cap hit but can be
   overridden per player with `match_salary_mm` for BYC / poison-pill cases.
3. Legality, per side: `outgoing <= incoming * multiplier + cushion`.
   A salary that is not on file is unknown, not $0. The API returns `salary_mm: null`, and
   `trade_legal` is `null` (neither passed nor failed) with the players named in
   `team_a_unknown_salaries` / `team_b_unknown_salaries`. `match_salary_mm` settles it.
4. Heuristic trade value: sum of `trade_value_score` (62% talent, 38% contract) plus pick values.
5. ML trade value, when `data/ml_player_scores.csv` exists: sum of per-player
   `ml_value_score`; picks still use the catalog. The API returns both verdicts.

### Heuristic vs offline ML

| | Heuristic `trade_value_score` | Offline ML `ml_value_score` |
|---|---|---|
| Where computed | Every `enrich_player_pool` call | Precomputed by `python -m ml.train_predict_vorp` |
| What it is | Talent and contract blend, rule-based | Ridge or Random Forest regression on VORP, box/minutes/salary features |
| Live inference | Not a model | No — scores are merged from CSV |

`trade_value_hybrid` is 50% heuristic and 50% ML when an ML row exists.

## ML training

```bash
python -m ml.train_predict_vorp
python -m ml.train_predict_vorp --input data/players.csv --seed 42
```

Reads `data/players.csv`, drops rows without `vorp`, and uses 11 features: age, pts, ast,
reb, stl, blk, ts_pct, games_played, min_per_game, salary_mm, contract_years_remaining.

**BPM, VORP, WS, PER, OBPM, and DBPM are deliberately excluded from the feature set.** The
target is VORP, and those columns would make the problem trivial.

Split is 60/20/20 (300/100/100 on the bundled data). Ridge and Random Forest are both fit
on train only; the model is chosen on **validation** MAE; test metrics are locked from the
train-only fits. The winner is then refit on train+val to generate the deployed scores.

### Outputs

- `data/ml_player_scores.csv` — `player_id`, `ml_vorp_predicted`, `ml_value_score`
  (0–100 min–max over the full prediction set, for display).
- `artifacts/ml_vorp_model.joblib` — the fitted pipeline.
- `artifacts/ml_metrics.json` — see below.

### What is in `ml_metrics.json`

| Key | Contents |
|---|---|
| `n_rows_used`, `n_train`, `n_val`, `n_test` | Split sizes. |
| `ridge_validation`, `ridge_test`, `random_forest_validation`, `random_forest_test` | MAE, RMSE, R² for each model on each split. |
| `chosen_model` | Which model won on validation MAE. |
| `baseline_mean_test` | `DummyRegressor(strategy="mean")`, fit on train, scored on the same test set. |
| `baseline_single_feature_test` | Ridge on `min_per_game` alone, same protocol. Includes the `feature` used. |
| `selected_vs_mean_baseline_mae_reduction_pct` | How much the selected model beats the mean baseline. |
| `cross_validation` | 5-fold `cross_val_score` on the training split for the selected model: per-fold MAE, mean, std. |
| `ridge_coefficients` | Standardized Ridge coefficients with feature names, sorted by absolute magnitude. |
| `permutation_importance` | Per-feature MAE increase when that column is shuffled, measured on the test split over 10 repeats, with standard deviations. |

### Results on the bundled data

500 players, stats through 21 December 2026. Random Forest chosen. Test **MAE 1.11 VORP**,
**R² 0.10**.

| Model | Test MAE |
|---|---|
| Mean baseline | 1.55 |
| `min_per_game` only | 1.61 |
| Ridge | 1.15 |
| **Random Forest (selected)** | **1.11** |

That is a **28% MAE reduction over the mean baseline**, but five-fold CV on the training
split gives **1.56 ± 0.72**, so the model is unstable on this snapshot. The cause is small
samples: players with one or two short appearances have extreme per-possession values (the
`vorp` column runs from -120 to 14). The same script on the full 2025-26 snapshot gave MAE
0.51 and R² 0.61. Expect ratings to settle as the season goes on.

Top features by permutation importance (MAE increase when shuffled): `ts_pct` 0.39,
`reb` 0.18, `pts` 0.13, `min_per_game` 0.13, `ast` 0.11.

`pts` correlates 0.89 with `min_per_game`, so individual Ridge coefficients are not stable
attributions, which is why permutation importance is reported alongside them.

## Limitations

- Salary matching uses three preset bands. It does not model exceptions, BYC, sign-and-trade
  restrictions, real team cap sheets, or multi-team steps.
- The API does not use live NBA data. `data/players.csv` is a static snapshot.
  `data/season.json` records which season it covers, and the UI says so when that is not the
  current one. The bundled snapshot is 2026-27, taken on 21 December 2026.
- Only players who have appeared in a game this season are in it, so injured players such as
  Jimmy Butler are missing until they play.
- 85 of the 500 bundled players have no salary on file, most of them on two-way deals. They
  are listed with the reason in `data/unknown_salaries.csv`. The app flags them as unknown,
  but ML training still fills those blanks with 0.
- The ML model is a single-season cross-section with a random split, so it measures
  within-season fit, not forecasting. There is no walk-forward validation in the repo.
- VORP derives from BPM, which is itself fit on box-score stats. Excluding BPM/VORP/WS
  removes the trivial path, but the remaining box features still partly reconstruct the
  target's own construction. Do not read R² as predictive power.
- Trade fairness is a linear sum of scores, not market pricing.

## Prerequisites

- Python 3.11+ — CI and the Docker image use 3.12.
- Node.js 18+ and npm — CI and the Docker image use 20.

## Local setup

### Backend

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn webapp:app --reload --host 127.0.0.1 --port 8000
```

This serves `/api/*` immediately.

**`GET /` returns 503 until you build the frontend.** The app serves `frontend/dist/index.html`
and there is no server-rendered fallback, so a fresh clone has nothing to serve at `/` until
`npm run build` has run at least once. The 503 body is plain text explaining how to build;
the `/api/*` routes are unaffected. Use the Vite dev server during development, or build
once for single-port mode.

### Frontend (dev server, proxies `/api` to :8000)

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

### Single-port mode

```bash
cd frontend && npm install && npm run build && cd ..
uvicorn webapp:app --host 127.0.0.1 --port 8000   # http://127.0.0.1:8000
```

### Environment variables

| Variable | Used by | Effect |
|---|---|---|
| `TRADE_EMULATOR_DATA` | `webapp.py` | Path to the player CSV. Defaults to `data/players.csv`. |
| `TRADE_EMULATOR_ML_SCORES` | `trade_logic.py` | Path to the ML scores CSV. Defaults to `data/ml_player_scores.csv`. |
| `PICK_FUTURE_DECAY` | `picks.py` | Per-year pick discount factor. Defaults to `0.94`. |
| `NBA_STATS_SEASON` | `fetch_nba_league_stats.py` | Season id, e.g. `2025-26`. Defaults to the current season. |
| `NBA_STATS_OUT` | `fetch_nba_league_stats.py` | Output CSV path. Defaults to `data/players.csv`. |

## Tests

```bash
pytest tests/ -q
```

72 tests across 9 files. They cover aggregation-band boundaries, pick catalog filtering and
decay, season rollover, player resolution including duplicate names and Unicode fallback,
HTTP 400 paths, the ML CSV merge, and a full offline training run against
`tests/fixtures/ml_training_tiny.csv` with schema assertions on the baselines, the
cross-validation block, the coefficients, and permutation importance.

API tests inject a synthetic pool through `app.dependency_overrides[get_player_pool]`, so
they need no real data and touch no disk.

### Coverage

```bash
pytest tests/ -q --cov=. --cov-report=term-missing --cov-config=.coveragerc
```

`.coveragerc` omits `.venv/`, `tests/`, and `scripts/experimental/`. Current numbers:

| Module | Coverage |
|---|---|
| `cba_rules.py` | 100% |
| `season_utils.py` | 100% |
| `picks.py` | 97% |
| `trade_logic.py` | 88% |
| `ml/train_predict_vorp.py` | 79% |
| `salary_data.py` | 85% |
| `webapp.py` | 72% |
| `fetch_nba_league_stats.py`, `merge_bref_salaries.py` | 0% |
| **Repo total** | **79%** |

Contract parsing and name matching are tested on synthetic tables. The two refresh commands
themselves have no tests; they hit the network and are run by hand.

Known gaps, stated rather than papered over:

- `webapp.py` is lowest because API tests override `get_player_pool`, which is what makes
  them fast and data-free — but it means the real `get_pool()` path, including the
  mtime-keyed cache, is never exercised. `api_players()` is also untested.
- Draft-pick valuation is covered end-to-end by `tests/test_pick_valuation.py`, including
  the expiry boundary: `draft_year == league_year` is valid at full value, anything earlier
  raises `ValueError` and surfaces as a 400.
- `build_balance_suggestions` is **not** league-year aware. `_greedy_pick_labels` reads
  `PICK_CATALOG` directly at undiscounted values, so at a late league year it can suggest
  adding a pick that `/api/analyze` would now reject. The suggestion text is advisory prose,
  not selectable ids, so it cannot produce a failed request on its own — but the advice is
  wrong. Fixing it means threading `league_year` into the suggestion builder.
- The uncovered part of `ml/train_predict_vorp.py` is almost entirely `main()`, the CLI
  entry point; `train_and_export()` itself is covered.

## CI

`.github/workflows/ci.yml` runs three independent jobs on every push to `main`/`master`
and on every pull request. They are separate jobs so a Docker failure is distinguishable
from a test failure.

| Job | What it does |
|---|---|
| `backend` | Python 3.12, pip cache, `pytest tests/ -q`. |
| `frontend` | Node 20, npm cache, `npm ci` and `npm run build`. |
| `docker` | Builds the image via `docker/build-push-action` with buildx and GitHub Actions layer cache, starts the container, polls `/api/health` for up to 30s, then asserts `GET /` and `POST /api/analyze` both return 200 and that the analyze body is well formed. Container logs are printed on both success and failure. |

The Docker smoke test reads two teams and two player IDs from the running API rather than
hardcoding names, so refreshing `data/players.csv` cannot break it.

## Docker

```bash
docker build -t nba-trade-emulator .
docker run --rm -p 8000:8000 nba-trade-emulator
```

Multi-stage: `node:20-alpine` builds the React bundle, then `python:3.12-slim` runs
uvicorn and serves that bundle, so the whole app is on port 8000 with no Node at runtime.
The image contains `webapp.py` and its four local modules, `ml/`, `artifacts/`, `data/`,
and `frontend/dist`.

## Refreshing player data

```bash
python fetch_nba_league_stats.py     # stats -> data/players.csv (salaries blank)
python merge_bref_salaries.py        # merge contract dollars into that CSV
python -m ml.train_predict_vorp      # regenerate ML scores so columns stay aligned
```

The merge reads one contract page per team, about 3.5 minutes at the site's rate limit. It
writes every player left without a salary, and why, to `data/unknown_salaries.csv`. Names
match exactly first, then ignoring a generational suffix that only one side has ("Jimmy
Butler III" and "Jimmy Butler"). Money owed by a former team is ignored. Both commands need
the same season: the merge stops if the contract pages have no column for it.

Check the terms of [Basketball-Reference](https://www.sports-reference.com/data_use.html) and
[NBA.com](https://www.nba.com/termsofuse) before refreshing or republishing this data.

At runtime, `POST /api/reload-pool` (or the UI's "Reload data") clears the cache so the
next request re-reads the CSV. The cache is also keyed on file mtime, so an edited CSV is
picked up without a restart.

## Disclaimer

Illustrative and educational only. Not legal, cap, or financial advice.
