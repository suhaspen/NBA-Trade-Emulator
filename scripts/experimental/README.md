# Experimental / archived scripts

**Nothing in this directory is part of the running application.** These are archived
exploration scripts kept for provenance — early data-scraping attempts and one-off
analysis charts from before the app settled on its current shape.

No module in `webapp.py`, `trade_logic.py`, `ml/`, or `tests/` imports any of them, and
none are copied into the Docker image or exercised by CI. They are safe to ignore, and
safe to delete if you ever want them gone.

## Why they're archived rather than maintained

All of these began as cells in a Zerve notebook and were exported to `.py` as-is. Most
still expect a DataFrame that existed in the notebook session (`merged_df`, `viz_df`,
`trade_players_df`) but is never assigned at module scope, so they raise `NameError` if
run directly. Two of them also `pip install` into `/tmp/site-packages` via `subprocess`
at import time, which is not something you want in a directory anything else imports.

Filenames preserve their original spelling, typos included (`trave_`, `enrcich_`).

## What each file was for

| File | Purpose | State |
|---|---|---|
| `fetch_NBA_api.py` | First data pipeline: scraped per-team stats and contracts for all 30 franchises from Basketball-Reference (`BREF_SEASON = 2024`) and wrote a players CSV. | Superseded by `fetch_nba_league_stats.py` (official NBA Stats API) + `merge_bref_salaries.py`. Also depends on a notebook-scope `merged_df`. |
| `fetch_NBA_Stats.py` | Environment bootstrap — `pip install`s `nba_api` and `basketball_reference_web_scraper` into `/tmp/site-packages` and verifies the imports. | Obsolete; both are pinned in `requirements.txt` now. Contains no project logic. |
| `enrcich_salary_plusminus.py` | Backfilled missing `plus_minus` from `bpm` and merged salary columns during the original data cleanup. | Replaced by `salary_data.py` plus `enrich_player_pool()` in `trade_logic.py`. Depends on notebook-scope `merged_df`. |
| `trave_val_analysis.py` | Exploratory analysis of the heuristic trade-value score — correlation with salary, age curves, feature importance. Wrote `top30_trade_value.png`, `trade_value_vs_salary.png`, `age_vs_trade_value.png`, `feature_importance.png`. | Informed the 62/38 talent/contract blend now in `trade_logic.py`. Depends on notebook-scope `viz_df`. |
| `trade_ex.py` | Prototype matplotlib rendering of a two-team trade comparison (per-player bars, package totals, OKC/DEN styling). | Direct ancestor of the live Chart.js views in `frontend/src/ChartsBlock.tsx`. Depends on notebook-scope `trade_players_df`. |

## Where the supported workflows live

- **Player data:** `fetch_nba_league_stats.py`, then `merge_bref_salaries.py` for contracts.
- **ML training:** `python -m ml.train_predict_vorp` — see the main README.
- **Serving:** the app never trains per request; it merges the `data/ml_player_scores.csv`
  that training produces.
