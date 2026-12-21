# NBA Trade Emulator

A hypothetical NBA trade explorer. Pick two teams, choose each team's apron tier, add
players and draft picks, and get back a salary-legality check, a heuristic trade value,
an optional offline ML value, and charts comparing the two packages.

Educational only. The salary rules are a simplified version of the CBA, and the ML model
is a within-season regression, not a forecasting system. See [Limitations](#limitations).

- **Backend:** FastAPI + Pydantic, pandas, 10 routes, CSV player pool with an mtime-keyed cache.
- **Frontend:** React 18, TypeScript, Vite, Tailwind, Chart.js.
- **ML:** scikit-learn, trained offline; the API does no inference per request.

## Project layout

```
webapp.py                    FastAPI app: 10 routes, pool caching, dependency injection
trade_logic.py               Pool enrichment, player resolution, analyze_trade()
cba_rules.py                 Salary matching by apron tier
picks.py                     Draft picks: who holds which first, expiry, future-year discount
season_utils.py              Calendar to NBA season id / league year
fetch_nba_league_stats.py    Build data/players.csv from the NBA Stats API
merge_bref_salaries.py       Merge contract dollars into that CSV
salary_data.py               Basketball-Reference contract parsing used by the above
ml/train_predict_vorp.py     Offline training; writes scores CSV, metrics JSON, joblib
tests/                       123 pytest cases across 10 files
frontend/                    React + Vite UI (built to frontend/dist)
data/                        players.csv, ml_player_scores.csv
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
| `cba_rules.py` | Limit on incoming salary for each apron tier. Not a CBA simulator. |
| `picks.py` | Generic pick presets, a table of which team holds which first, date-based expiry, a future-year discount, and the picks the balancing tips may suggest. |
| `season_utils.py` | Calendar-derived NBA season id and league year. |
| `scripts/experimental/` | Archived notebook exports. Not imported by the app, not in the Docker image, not run by CI. See that directory's README. |

### How trade analysis works

1. Resolve each player: `player_id` if given, otherwise a name substring with optional
   team disambiguation, falling back to a Unicode-normalized match.
2. Salary for matching: `aggregation_salary_mm`, which defaults to the cap hit but can be
   overridden per player with `match_salary_mm` for BYC / poison-pill cases.
3. Legality, per side: incoming salary must be within the limit set by outgoing salary
   (see [Salary matching](#salary-matching)).
4. Heuristic trade value: sum of `trade_value_score` (62% talent, 38% contract) plus pick values.
5. ML trade value, when `data/ml_player_scores.csv` exists: sum of per-player
   `ml_value_score`; picks still use the catalog. The API returns both verdicts.

### Salary matching

A team's outgoing salary limits what it can take back. The tier is the team's position
**after** the trade, and you choose it; the app does not have team payrolls.

| Tier | Most it can take back |
|---|---|
| Below first apron | The larger of (a) 125% + $0.25M and (b) the smaller of 200% + $0.25M and outgoing + the seasonal allowance |
| Over first apron | 100% of outgoing |
| Over second apron | 100% of outgoing, and outgoing salaries cannot be combined: each incoming player must fit under one outgoing player's salary |

| Season | `league_year` | Allowance | First apron | Second apron |
|---|---|---|---|---|
| 2025-26 | 2026 | $8.527M | $195.945M | $207.824M |
| 2026-27 | 2027 | $9.096M | $209.015M | $221.686M |

Other league years use the nearest season's allowance.

Sources: [NBA/NBPA CBA key points](https://s3.documentcloud.org/documents/23796130/nba-cba-keypoints.pdf),
[The CBA Guide on traded player exceptions](https://cbaguide.com/transactions/trades/tpe/),
[NBA.com 2026-27 cap figures](https://www.nba.com/news/2026-27-salary-cap), and Hoops Rumors for
[2025-26](https://www.hoopsrumors.com/2025/06/salary-cap-tax-line-set-for-2025-26-nba-season.html) and
[2026-27](https://www.hoopsrumors.com/2026/06/salary-cap-tax-line-set-for-2026-27-nba-season.html).

### Heuristic vs offline ML

| | Heuristic `trade_value_score` | Offline ML `ml_value_score` |
|---|---|---|
| Where computed | Every `enrich_player_pool` call | Precomputed by `python -m ml.train_predict_vorp` |
| What it is | Talent and contract blend, rule-based | Ridge regression on VORP, box/minutes/salary features |
| Live inference | Not a model | No — scores are merged from CSV |

`trade_value_hybrid` is 50% heuristic and 50% ML when an ML row exists.

## Draft picks

`GET /api/picks?league_year=2027&team=DEN` lists the firsts Denver actually holds, plus
generic second-round and swap presets. Without `team` it lists generic presets only.

- **Expiry is by date.** Once a draft is over its picks disappear from the list and
  `/api/analyze` returns 400 for them, whatever league year is requested. Draft dates live in
  `DRAFT_LAST_DAY` in `season_utils.py`; the 2027 date was not found when this was written,
  so June 26 is used as an estimate.
- **Ownership** of firsts for 2027 to 2033 is a hand-checked snapshot dated 2026-12-21, from
  RealGM, ESPN and MassiveBall (links in `picks.py`). It does not update itself: refresh
  `OW10IRSTS`, `ACQUIRED_FIRSTS` and `OWNERSHIP_AS_OF` after trades, and add a year after
  each draft.
- **Uncertain picks are marked.** Picks with protections or swap rights, or on which sources
  conflict, are labelled "conditional" and valued at 70% of a clean first. That 70% is a
  judgment call. Some acquired conditional picks are not itemised. Frozen picks are not
  offered at all.
- **Balancing tips** name only clean firsts that the sending team holds and that are not
  already in the deal, and never leave the team without a sure first in two drafts in a row
  (the Stepien rule). If nothing fits, the tip says so.

Not modeled: who owns second-round picks and swap rights, how good a pick is likely to be
(every clean first in the same year has the same value), and Stepien checks on picks you
select yourself. How the league treats years in which the Clippers and Bucks forfeited their
firsts was not confirmed; the tips treat those years as having no first.

## ML training

```bash
python -m ml.train_predict_vorp
python -m ml.train_predict_vorp --input data/players.csv --seed 42
```

Reads `data/players.csv`, drops rows without `vorp`, and uses 11 features: age, pts, ast,
reb, stl, blk, ts_pct, games_played, min_per_game, salary_mm, contract_years_remaining.

**BPM, VORP, WS, PER, OBPM, and DBPM are deliberately excluded from the feature set.** The
target is VORP, and those columns would make the problem trivial.

Split is 60/20/20 (343/115/115 on the bundled data). Ridge and Random Forest are both fit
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

573 players. Ridge chosen. Test **MAE 0.51 VORP**, **R² 0.61**.

| Model | Test MAE |
|---|---|
| Mean baseline | 1.13 |
| `min_per_game` only | 0.94 |
| **Ridge (selected)** | **0.51** |

That is a **54.8% MAE reduction over the mean baseline**. Five-fold CV on the training
split gives **0.52 ± 0.08**, so the test figure is not a lucky split.

Top features by permutation importance (MAE increase when shuffled): `min_per_game` 1.00,
`pts` 0.88, `ts_pct` 0.46, `reb` 0.45, `ast` 0.31.

**Reading the coefficients.** `min_per_game` has the largest standardized Ridge
coefficient, but it is **negative** (−1.40) even though minutes correlate *positively*
with VORP on their own (+0.81 standardized, r = +0.47). This is a units artifact, not a
finding that minutes hurt: VORP is built from a per-possession rate, while `pts`/`ast`/`reb`
are per-game counting stats, which are roughly rate × minutes. A linear model recovers the
rate by pairing positive counting-stat coefficients with a negative minutes term. The
correct reading is that at fixed per-game production, needing more minutes to get there
means lower per-minute efficiency.

Note also that `min_per_game` correlates 0.88 with `pts` and 0.70–0.72 with `reb`/`ast`.
Under collinearity that strong, individual coefficients are not stable attributions, which
is why permutation importance is reported alongside them.

Two other results worth stating: `salary_mm` contributes essentially nothing once box
stats are present (coefficient −0.05, despite r = +0.45 on its own), and defensive box
stats barely register (`stl` +0.15, `blk` +0.06), so the model is close to blind on defense.

## Limitations

- Salary matching covers the three apron tiers only. It does not model cap room, minimum or
  mid-level exceptions, previously generated trade exceptions, hard caps, BYC, sign-and-trade
  restrictions, real team cap sheets, or multi-team steps.
- The API does not use live NBA data. `data/players.csv` is a static snapshot.
- The ML model is a single-season cross-section with a random split, so it measures
  within-season fit, not forecasting. There is no walk-forward validation in the repo.
- VORP derives from BPM, which is itself fit on box-score stats. Excluding BPM/VORP/WS
  removes the trivial path, but the remaining box features still partly reconstruct the
  target's own construction. Treat R² 0.61 as "box-score signal explains most of VORP,"
  not as predictive power.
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

123 tests across 10 files. They cover salary-matching limits for each apron tier, pick ownership, expiry and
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
| `picks.py` | 100% |
| `trade_logic.py` | 87% |
| `ml/train_predict_vorp.py` | 79% |
| `webapp.py` | 52% |
| **Application total** | **80%** |
| `fetch_nba_league_stats.py`, `merge_bref_salaries.py`, `salary_data.py` | 0% |
| **Repo total including those** | **61%** |

The offline data-refresh scripts have no tests; they hit the network and are run by hand.

Known gaps, stated rather than papered over:

- `webapp.py` is lowest because API tests override `get_player_pool`, which is what makes
  them fast and data-free — but it means the real `get_pool()` path, including the
  mtime-keyed cache, is never exercised. `api_players()` is also untested.
- Draft-pick valuation is covered end-to-end by `tests/test_pick_valuation.py`, including
  the expiry boundary: `draft_year == league_year` is valid at full value, anything earlier
  (or any draft that is over by today's date) raises `ValueError` and surfaces as a 400.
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

At runtime, `POST /api/reload-pool` (or the UI's "Reload data") clears the cache so the
next request re-reads the CSV. The cache is also keyed on file mtime, so an edited CSV is
picked up without a restart.

## Disclaimer

Illustrative and educational only. Not legal, cap, or financial advice.
