"""
Offline experiment: estimate RAPTOR from the NBA.com stats the app already has.

RAPTOR ends in 2021-22, so today's players have none. This learns the relation between PIE
and RAPTOR in the seasons that have both (1996-97 to 2021-22), so that a current player's
stats can be put on the RAPTOR scale and passed to ml/aging_model.py.

The split is by season, as in the aging model: fit on seasons to 2012-13, choose on 2013-14
to 2016-17, test once on 2017-18 to 2021-22. A second test runs the aging model on estimated
ratings instead of real ones, which is the position today's players are in.

PIE and on-court ratings say little about one player's defense, so NBA.com's defensive stats
(history/nba_defense.py) are added. Some kinds only start in 2013-14 or 2017-18, so each season uses the
fullest model its stats and the training seasons allow. ``defense_test`` compares the kinds.

Needs data/nba_com/ (python -m history.nba_pie and history.nba_defense). Then:
  python -m ml.pie_bridge
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

from history.nba_defense import BOX, FIRST_SEASON, HUSTLE, SHOTS
from history.nba_defense import load as load_defense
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

# Every column here must exist in data/players.csv, or current players cannot be scored. The
# defensive stats are added on top, from data/nba_com/.
FEATURE_SETS = {
    "pie_only": ["pie"],
    "pie_and_ratings": ["pie", "off_rating", "def_rating", "ts_pct", "min_per_game"],
}
FEATURE_SETS["with_teammates"] = FEATURE_SETS["pie_and_ratings"] + ["team_off_rating", "team_def_rating"]
RATINGS = ["pie", "off_rating", "def_rating", "ts_pct"]
# (first season with the stats, the columns), each building on the one before.
DEFENSE_STEPS = [
    (FIRST_SEASON["defense"], [c.lower() for c in BOX]),
    (FIRST_SEASON["defend"], [c.lower() for c in BOX + SHOTS]),
    (FIRST_SEASON["hustle"], [c.lower() for c in BOX + SHOTS + HUSTLE]),
]
# RAPTOR rewards these far more than teams or fans do.
STEALS = ("stl", "deflections")
MIN_TRAINING_SEASONS = 3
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


def _with_defense(pie: pd.DataFrame, defense: pd.DataFrame) -> pd.DataFrame:
    """Players missing from the defensive stats count as average in them."""
    out = pie.merge(defense, on=["nba_id", "season"], how="left", validate="one_to_one")
    for first, cols in DEFENSE_STEPS:
        out[cols] = out[cols].mask(out[cols].isna() & (out["season"] >= first).to_numpy()[:, None], 0.0)
    return out


def training_rows(
    pie: pd.DataFrame, raptor: pd.DataFrame, ids: pd.DataFrame, defense: pd.DataFrame
) -> pd.DataFrame:
    rows = join_raptor(_with_defense(relative_to_season(pie), defense), raptor, ids)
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


def steps_for(fit_through: int) -> list[tuple[int, list[str]]]:
    """The defensive models with enough seasons to learn from, fullest last."""
    return [(first, cols) for first, cols in DEFENSE_STEPS if fit_through - first + 1 >= MIN_TRAINING_SEASONS]


def defense_test(rows: pd.DataFrame, chosen: dict) -> dict:
    """Error on each season since 2017-18, from models fitted on the other seasons.

    The usual split cannot test the newer stats, because they start inside its test seasons.
    """
    first_test, last = FIRST_SEASON["hustle"], int(rows["season"].max())
    models = {"without": (chosen["first_season"], [])}
    names = ("steals_blocks_rebounds", "and_shots_defended", "and_hustle")
    models |= {n: (max(first, chosen["first_season"]), cols) for n, (first, cols) in zip(names, DEFENSE_STEPS, strict=True)}
    out = {}
    for target in ("raptor_total", "raptor_defense"):
        rows = rows.assign(target=rows[target])
        out[target] = {}
        for name, (first, extra) in models.items():
            cols, parts = FEATURE_SETS[chosen["features"]] + extra, []
            for s in range(first_test, last + 1):
                known = rows[(rows["season"] >= first) & (rows["season"] != s)]
                now = rows[rows["season"] == s]
                parts.append(now.assign(estimate=fit(chosen["model"], known, cols).predict(now[cols])))
            every = pd.concat(parts)
            out[target][name] = score(every, every["estimate"].to_numpy())
    return out


def estimated_history(
    pie: pd.DataFrame,
    raptor: pd.DataFrame,
    ids: pd.DataFrame,
    chosen: dict,
    fit_through: int,
    defense: pd.DataFrame,
    defense_share: float = 1.0,
    steals_share: float = 1.0,
) -> pd.DataFrame:
    """The aging model's input table, built from NBA.com stats alone.

    Ratings are estimates fitted on seasons to ``fit_through``, so estimates for later
    seasons never saw the ratings they replace. Minutes are regular season only. Below 1.0,
    ``defense_share`` mixes in the estimate made without defensive stats, and ``steals_share``
    mixes in, within the defensive part, the estimate made without steals and deflections.
    """
    cols = FEATURE_SETS[chosen["features"]]
    known = training_rows(pie, raptor, ids, defense)
    known = known[known["season"].between(chosen["first_season"], fit_through)]
    out = _with_defense(relative_to_season(pie), defense).merge(ids, on="nba_id", validate="many_to_one")
    for rating in ("raptor_total", "raptor_offense", "raptor_defense"):
        out[rating] = np.nan
        for first, extra in steps_for(fit_through):
            rows, use = known[known["season"] >= first].assign(target=lambda d: d[rating]), cols + extra
            now = out["season"] >= first
            estimate = fit(chosen["model"], rows, use).predict(out.loc[now, use])
            if steals_share < 1:
                fewer = [c for c in use if c not in STEALS]
                without_steals = fit(chosen["model"], rows, fewer).predict(out.loc[now, fewer])
                estimate = steals_share * estimate + (1 - steals_share) * without_steals
            out.loc[now, rating] = estimate
        if defense_share < 1:
            without = fit(chosen["model"], known.assign(target=known[rating]), cols).predict(out[cols])
            out[rating] = defense_share * out[rating] + (1 - defense_share) * without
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
    defense = load_defense()
    rows = training_rows(pie, raptor, ids, defense)
    metrics = run(rows)
    metrics["defense_test"] = defense_test(rows, metrics["chosen"])
    history = load_history()
    inputs = estimated_history(pie, raptor, ids, metrics["chosen"], LAST_TRAIN_SEASON, defense)
    metrics["forecast_test"] = forecast_check(history, inputs)
    METRICS_JSON.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
