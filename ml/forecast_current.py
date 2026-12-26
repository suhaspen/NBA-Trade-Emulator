"""
Forecast current players' RAPTOR for the next two seasons.

Steps: estimate every season from 1996-97 with ml/pie_bridge.py, fit the aging model of
ml/aging_model.py on real RAPTOR to 2021-22, then forecast. The starting point is this
season so far, or last season for players with too few minutes yet. Few minutes are
pulled toward a low-minutes average, so a part-season moves the forecast less.

Needs data/nba_com/ (python -m history.nba_pie). Writes data/player_forecasts.csv, which the
app shows as an experimental forecast. It does not change any trade value or verdict.

  python -m ml.forecast_current
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

from history.nba_defense import load as load_defense
from history.nba_pie import load
from history.sources import IDS_CSV, RAPTOR_CSV, ROOT
from ml.aging_model import (
    AGE_FEATURES,
    BASE_FEATURES,
    HORIZONS,
    MIN_MINUTES,
    PLACE_PRIOR_MINUTES,
    add_target,
    build_features,
    fit,
    fit_place,
    load_history,
    low_minutes_average,
    place_rows,
    run_horizon,
    score,
)
from ml.pie_bridge import METRICS_JSON, estimated_history
from value_stats import absent_players

FORECASTS_CSV = ROOT / "data" / "player_forecasts.csv"
CHECK_JSON = ROOT / "artifacts" / "current_forecast_check.json"
COLS = BASE_FEATURES + AGE_FEATURES
MIN_INPUT_MINUTES = 250  # About as accurate as 500 for the players it adds


def with_snapshot(pie: pd.DataFrame, pool: pd.DataFrame, season: int) -> pd.DataFrame:
    """Add the app's current-season snapshot as one more season."""
    now = pool.rename(columns={"player_id": "nba_id"}).assign(season=season)
    return pd.concat([pie, now[pie.columns]], ignore_index=True)


def choose_model(trials: dict[int, list[dict]]) -> dict:
    """The model and smoothing with the lowest validation error averaged over all horizons.

    Choosing per horizon let near ties mix two kinds of model, which made one player's
    forecasts jump up and down from year to year.
    """
    table = pd.concat([pd.DataFrame(t) for t in trials.values()])
    mean = table.groupby(["model", "prior_minutes"])["val_mae"].mean()
    model, prior_minutes = mean.idxmin()
    return {"model": model, "prior_minutes": int(prior_minutes)}


def forecast(history: pd.DataFrame, inputs: pd.DataFrame, horizon: int, prior: dict, chosen: dict) -> pd.DataFrame:
    """Predictions ``horizon`` seasons ahead for every input row, fitted on real RAPTOR."""
    rows = add_target(build_features(inputs, prior, chosen["prior_minutes"], MIN_INPUT_MINUTES), history, horizon)
    rows = rows[rows["age"].notna()].copy()
    known = rows[rows["target_mp"] >= MIN_MINUTES]
    rows["forecast"] = fit(chosen["model"], known, COLS).predict(rows[COLS])
    return rows


def keep_place(history: pd.DataFrame, inputs: pd.DataFrame, horizon: int, prior: dict) -> pd.DataFrame:
    """Chance of MIN_MINUTES or more ``horizon`` seasons ahead. Complete seasons only: a
    part-season's minutes would look like a small role."""
    features = build_features(inputs, prior, PLACE_PRIOR_MINUTES, MIN_INPUT_MINUTES)
    model = fit_place(place_rows(features, history, horizon))
    rows = features[features["age"].notna()].copy()
    rows["chance"] = model.predict_proba(rows[COLS])[:, 1]
    return rows


def recent_check(one_ahead: pd.DataFrame, inputs: pd.DataFrame, last_real: int) -> list[dict]:
    """One-season forecasts for seasons after RAPTOR ended, scored on estimated ratings.

    These seasons were not used for fitting. The answers are estimates themselves, so this
    shows whether the model still works lately, not its true error.
    """
    answers = inputs.rename(columns={"raptor_total": "target", "mp": "target_mp"})
    answers = answers[["player_id", "season", "target", "target_mp"]].assign(season=lambda d: d["season"] - 1)
    rows = one_ahead.drop(columns=["target", "target_mp"]).merge(answers, on=["player_id", "season"])
    rows = rows[(rows["target_mp"] >= MIN_MINUTES) & (rows["target_season"] > last_real)]
    return [
        {
            "season": int(season),
            "n": len(g),
            "model": score(g, g["forecast"].to_numpy()),
            "same_as_last_season": score(g, g["raptor_total"].to_numpy()),
        }
        for season, g in rows.groupby("target_season")
    ]


def main() -> None:
    pool = pd.read_csv(ROOT / "data" / "players.csv")
    season = int(json.loads((ROOT / "data" / "season.json").read_text())["stats_season"][:4]) + 1
    raptor, ids = pd.read_csv(RAPTOR_CSV), pd.read_csv(IDS_CSV)
    chosen = json.loads(METRICS_JSON.read_text())["chosen"]
    last_real = int(raptor["season"].max())
    pie = with_snapshot(load(), pool, season)
    if season - 1 not in set(pie["season"]):
        raise SystemExit(f"The season before {season} is missing: run python -m history.nba_pie")

    inputs = estimated_history(pie, raptor, ids, chosen, fit_through=last_real, defense=load_defense())
    history = load_history()
    prior = low_minutes_average(inputs)
    since_pie = history[history["season"] >= inputs["season"].min()]
    trials = {h: run_horizon(since_pie, prior, h, inputs, MIN_INPUT_MINUTES)["validation_trials"] for h in HORIZONS}
    model = choose_model(trials)
    by_horizon = {h: forecast(history, inputs, h, prior, model) for h in HORIZONS}

    out = inputs[(inputs["season"] == season) & inputs["nba_id"].isin(pool["player_id"])]
    # Under contract but yet to play this season, so they start from last season.
    absent = absent_players(pool, ROOT / "data" / "players.csv")["player_id"]
    waiting = inputs[(inputs["season"] == season - 1) & inputs["nba_id"].isin(absent)]
    out = pd.concat([out, waiting.assign(age=waiting["age"] + 1, mp=0.0)], ignore_index=True)
    out = out[["nba_id", "player_id", "player_name", "age", "mp"]].rename(columns={"mp": "minutes_this_season"})
    this_season = (out["minutes_this_season"] >= MIN_INPUT_MINUTES) & out["age"].notna()

    def column(rows: pd.DataFrame, base: int, name: str) -> pd.Series:
        return out["player_id"].map(rows[rows["season"] == base].set_index("player_id")[name])

    def start_from(ahead: int, name: str) -> pd.Series:
        """``ahead`` seasons after this one, from this season if he has the minutes."""
        now, last = by_horizon[ahead], by_horizon[ahead + 1]
        return column(now, season, name).where(this_season, column(last, season - 1, name))

    for ahead in (1, 2):
        out[f"forecast_{season + ahead}"] = start_from(ahead, "forecast")
        chances = keep_place(since_pie, inputs, ahead + 1, prior)
        out[f"plays_{season + ahead}"] = column(chances, season - 1, "chance")
    out["starts_from"] = np.where(this_season, season, season - 1)
    out.loc[out[f"forecast_{season + 1}"].isna(), "starts_from"] = np.nan
    out["starts_from"] = out["starts_from"].astype("Int64")
    out = out.sort_values(f"forecast_{season + 1}", ascending=False, na_position="last").round(2)
    out.to_csv(FORECASTS_CSV, index=False)

    check = {
        "note": recent_check.__doc__.split("\n\n")[1].replace("\n    ", " ").replace("\n", " ").strip(),
        "chosen": model,
        "players": len(out),
        "with_forecast": int(out[f"forecast_{season + 1}"].notna().sum()),
        "seasons": recent_check(by_horizon[1], inputs, last_real),
    }
    CHECK_JSON.write_text(json.dumps(check, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(check, indent=2))
    print(out.head(25).to_string(index=False))


if __name__ == "__main__":
    main()
