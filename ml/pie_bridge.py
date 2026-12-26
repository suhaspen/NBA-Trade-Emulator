"""
Offline experiment: estimate RAPTOR from the NBA.com stats the app already has.

RAPTOR ends in 2021-22, so today's players have none. This learns the relation between PIE
and RAPTOR in the seasons that have both (1996-97 to 2021-22), so that a current player's
stats can be put on the RAPTOR scale and passed to ml/aging_model.py.

The split is by season, as in the aging model: fit on seasons to 2012-13, choose on 2013-14
to 2016-17, test once on 2017-18 to 2021-22. A second test runs the aging model on estimated
ratings instead of real ones, which is the position today's players are in.

Needs data/nba_com/ (python -m history.nba_pie). Then:
  python -m ml.pie_bridge
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

from history.nba_pie import join_raptor, load
from history.sources import BIRTHS_CSV, IDS_CSV, RAPTOR_CSV, ROOT
from ml.aging_model import (
    HORIZONS,
    LAST_TRAIN_SEASON,
    LAST_VAL_SEASON,
    MIN_MINUTES,
    fit,
    load_history,
    low_minutes_average,
    run_horizon,
    score,
    season_age,
)

METRICS_JSON = ROOT / "artifacts" / "pie_bridge_metrics.json"

# Every column here must exist in data/players.csv, or current players cannot be scored.
FEATURE_SETS = {
    "pie_only": ["pie"],
    "pie_and_ratings": ["pie", "off_rating", "def_rating", "ts_pct", "min_per_game"],
}
FEATURE_SETS["with_teammates"] = FEATURE_SETS["pie_and_ratings"] + ["team_off_rating", "team_def_rating"]
RATINGS = ["pie", "off_rating", "def_rating", "ts_pct"]
# RAPTOR used box scores alone before 2000-01, so leaving those seasons out is worth trying.
FIRST_SEASONS = (1997, 2001)


def relative_to_season(df: pd.DataFrame) -> pd.DataFrame:
    """Subtract each season's minutes-weighted average, since league scoring drifts.

    Also adds ``team_off_rating`` and ``team_def_rating``, the average of his teammates'
    ratings: on-court ratings are shared, so without this good teams' role players look too good.
    """
    out = df.copy()
    minutes = out["games_played"] * out["min_per_game"]
    total = minutes.groupby(out["season"]).transform("sum")
    for c in RATINGS:
        out[c] = out[c] - (out[c] * minutes).groupby(out["season"]).transform("sum") / total
    team = [out["season"], out["team"].astype(str)]
    others = minutes.groupby(team).transform("sum") - minutes
    for c in ("off_rating", "def_rating"):
        share = out[c] * minutes
        out[f"team_{c}"] = ((share.groupby(team).transform("sum") - share) / others.where(others > 0)).fillna(0.0)
    return out


def training_rows(pie: pd.DataFrame, raptor: pd.DataFrame, ids: pd.DataFrame) -> pd.DataFrame:
    rows = join_raptor(relative_to_season(pie), raptor, ids)
    rows = rows[rows["mp_regular"] >= MIN_MINUTES].copy()
    rows["target"], rows["target_mp"] = rows["raptor_total"], rows["mp_regular"]
    return rows


def run(rows: pd.DataFrame) -> dict:
    s = rows["season"]
    train, val = rows[s <= LAST_TRAIN_SEASON], rows[(s > LAST_TRAIN_SEASON) & (s <= LAST_VAL_SEASON)]
    test = rows[s > LAST_VAL_SEASON]
    trials = [
        {
            "features": f,
            "model": m,
            "first_season": first,
            "val_mae": score(val, fit(m, train[train["season"] >= first], cols).predict(val[cols]))["mae"],
        }
        for f, cols in FEATURE_SETS.items()
        for m in ("ridge", "boosting")
        for first in FIRST_SEASONS
    ]
    best = min(trials, key=lambda t: t["val_mae"])
    cols, both = FEATURE_SETS[best["features"]], pd.concat([train, val])
    average = np.average(both["target"], weights=both["target_mp"])
    pie_line = fit("ridge", both, ["pie"]).predict(test[["pie"]])
    return {
        "target": "raptor_total, points per 100 possessions above average",
        "n_train": len(train),
        "n_val": len(val),
        "n_test": len(test),
        "chosen": best,
        "validation_trials": trials,
        "test": {
            "league_average": score(test, np.full(len(test), average)),
            "straight_line_on_pie": score(test, pie_line),
            "model": score(
                test, fit(best["model"], both[both["season"] >= best["first_season"]], cols).predict(test[cols])
            ),
        },
    }


def estimated_history(
    pie: pd.DataFrame, raptor: pd.DataFrame, ids: pd.DataFrame, chosen: dict, fit_through: int
) -> pd.DataFrame:
    """The aging model's input table, built from NBA.com stats alone.

    Ratings are estimates fitted on seasons to ``fit_through``, so estimates for later
    seasons never saw the ratings they replace. Minutes are regular season only.
    """
    cols = FEATURE_SETS[chosen["features"]]
    known = training_rows(pie, raptor, ids)
    known = known[known["season"].between(chosen["first_season"], fit_through)]
    out = relative_to_season(pie).merge(ids, on="nba_id", validate="many_to_one")
    for rating in ("raptor_total", "raptor_offense", "raptor_defense"):
        out[rating] = fit(chosen["model"], known.assign(target=known[rating]), cols).predict(out[cols])
    out["mp"] = out["games_played"] * out["min_per_game"]

    births = pd.read_csv(BIRTHS_CSV)[["player_id", "birth_date"]]
    out = out.drop(columns="age").merge(births, on="player_id", how="left", validate="many_to_one")
    out["age"] = season_age(out["birth_date"], out["season"])

    # RAPTOR reaches further back than PIE, so it is needed to count earlier seasons.
    seasons = pd.concat([raptor[["player_id", "season"]], out[["player_id", "season"]]])
    seasons = seasons.drop_duplicates().sort_values(["player_id", "season"])
    seasons["seasons_played"] = seasons.groupby("player_id").cumcount() + 1
    out = out.merge(seasons, on=["player_id", "season"], validate="one_to_one")
    columns = ["player_id", "nba_id", "player_name", "season", "mp", "age", "seasons_played"]
    return out[columns + ["raptor_total", "raptor_offense", "raptor_defense"]]


def forecast_check(history: pd.DataFrame, inputs: pd.DataFrame) -> list[dict]:
    """Aging-model test error on the same seasons with real and with estimated ratings."""
    since_pie = history[history["season"] >= inputs["season"].min()]
    out = []
    for h in HORIZONS:
        real = run_horizon(since_pie, low_minutes_average(since_pie), h)
        estimated = run_horizon(since_pie, low_minutes_average(inputs), h, inputs)
        out.append(
            {
                "horizon_seasons": h,
                "n_test": estimated["n_test"],
                "from_real_ratings": real["test"]["model"],
                "from_estimated_ratings": estimated["test"]["model"],
                "three_season_average_of_estimates": estimated["test"]["three_season_average"],
            }
        )
    return out


def main() -> None:
    pie, raptor, ids = load(), pd.read_csv(RAPTOR_CSV), pd.read_csv(IDS_CSV)
    metrics = run(training_rows(pie, raptor, ids))
    history = load_history()
    inputs = estimated_history(pie, raptor, ids, metrics["chosen"], LAST_TRAIN_SEASON)
    metrics["forecast_test"] = forecast_check(history, inputs)
    METRICS_JSON.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
