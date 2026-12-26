"""
Forecast current players' RAPTOR for this season and the next two.

Steps: estimate every season from 1996-97 with ml/pie_bridge.py, fit the aging model of
ml/aging_model.py on real RAPTOR to 2021-22, then forecast from the last complete season.
This season's partial stats are not used as an input, because the model was only ever tested
on complete seasons. They are used to check the forecast instead.

Needs data/nba_com/ (python -m history.nba_pie). Writes data/history/current_forecasts.csv.
Nothing in the web app reads it.

  python -m ml.forecast_current
"""

from __future__ import annotations

import json

import pandas as pd

from history.nba_pie import load
from history.sources import HISTORY_DIR, IDS_CSV, RAPTOR_CSV, ROOT
from ml.aging_model import (
    AGE_FEATURES,
    BASE_FEATURES,
    HORIZONS,
    MIN_MINUTES,
    add_target,
    build_features,
    fit,
    load_history,
    low_minutes_average,
    run_horizon,
    score,
)
from ml.pie_bridge import METRICS_JSON, estimated_history

FORECASTS_CSV = HISTORY_DIR / "current_forecasts.csv"
CHECK_JSON = ROOT / "artifacts" / "current_forecast_check.json"
COLS = BASE_FEATURES + AGE_FEATURES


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
    rows = add_target(build_features(inputs, prior, chosen["prior_minutes"]), history, horizon)
    rows = rows[rows["age"].notna()].copy()
    known = rows[rows["target_mp"] >= MIN_MINUTES]
    rows["forecast"] = fit(chosen["model"], known, COLS).predict(rows[COLS])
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

    inputs = estimated_history(pie, raptor, ids, chosen, fit_through=last_real)
    history = load_history()
    prior = low_minutes_average(inputs)
    since_pie = history[history["season"] >= inputs["season"].min()]
    trials = {h: run_horizon(since_pie, prior, h, inputs)["validation_trials"] for h in HORIZONS}
    model = choose_model(trials)
    by_horizon = {h: forecast(history, inputs, h, prior, model) for h in HORIZONS}

    out = inputs[(inputs["season"] == season) & inputs["nba_id"].isin(pool["player_id"])]
    out = out[["nba_id", "player_id", "player_name", "age", "mp", "raptor_total"]]
    out = out.rename(columns={"raptor_total": "estimate_this_season", "mp": "minutes_this_season"})
    out["estimate_this_season"] = out["estimate_this_season"].where(out["minutes_this_season"] >= MIN_MINUTES)
    for h, rows in by_horizon.items():
        last = rows[rows["season"] == season - 1].set_index("player_id")
        if h == 1:
            out["estimate_last_season"] = out["player_id"].map(last["raptor_total"])
        out[f"forecast_{season - 1 + h}"] = out["player_id"].map(last["forecast"])
    out = out.sort_values(f"forecast_{season}", ascending=False, na_position="last").round(2)
    out.to_csv(FORECASTS_CSV, index=False)

    check = {
        "note": recent_check.__doc__.split("\n\n")[1].replace("\n    ", " ").replace("\n", " ").strip(),
        "chosen": model,
        "players": len(out),
        "with_forecast": int(out[f"forecast_{season}"].notna().sum()),
        "seasons": recent_check(by_horizon[1], inputs, last_real),
    }
    CHECK_JSON.write_text(json.dumps(check, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(check, indent=2))
    print(out.head(25).to_string(index=False))


if __name__ == "__main__":
    main()
