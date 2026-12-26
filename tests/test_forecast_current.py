"""Forecasts for current players, on made-up ratings."""

import json

import numpy as np
import pandas as pd

from history.sources import ROOT
from ml import forecast_current as fc


def _ratings(last: int, players: int = 80) -> pd.DataFrame:
    rng = np.random.default_rng(0)
    rows = [
        {"player_id": f"p{i}", "season": s, "raptor_total": t + rng.normal(0, 0.5), "mp": 1500.0,
         "age": 20.0 + i % 12 + s - 2000, "seasons_played": s - 1999}
        for i, t in enumerate(rng.normal(0, 3, players))
        for s in range(2000, last + 1)
    ]
    df = pd.DataFrame(rows)
    return df.assign(raptor_offense=df["raptor_total"] / 2, raptor_defense=df["raptor_total"] / 2)


def test_one_model_is_chosen_for_all_horizons():
    trials = {
        1: [{"model": "ridge", "prior_minutes": 500, "val_mae": 1.0}, {"model": "boosting", "prior_minutes": 500, "val_mae": 1.2}],
        2: [{"model": "ridge", "prior_minutes": 500, "val_mae": 1.1}, {"model": "boosting", "prior_minutes": 500, "val_mae": 1.0}],
    }
    assert fc.choose_model(trials) == {"model": "ridge", "prior_minutes": 500}


def test_forecast_covers_seasons_without_real_ratings():
    inputs = _ratings(2010)
    history = inputs[inputs["season"] <= 2006]
    prior = fc.low_minutes_average(inputs.assign(mp=100.0))
    chosen = {"model": "ridge", "prior_minutes": 500}
    rows = fc.forecast(history, inputs, 1, prior, chosen)
    last = rows[rows["season"] == 2010]
    assert len(last) == 80 and last["forecast"].notna().all()
    assert np.corrcoef(last["forecast"], last["raptor_total"])[0, 1] > 0.9

    # Changing a season after the real ratings end must not change the fitted model.
    changed = inputs.assign(raptor_total=inputs["raptor_total"].where(inputs["season"] < 2010, 9.0))
    again = fc.forecast(history, changed, 1, prior, chosen)
    before, after = (r[r["season"] == 2009]["forecast"].to_numpy() for r in (rows, again))
    np.testing.assert_allclose(before, after)

    check = fc.recent_check(rows, inputs, last_real=2006)
    assert [c["season"] for c in check] == [2007, 2008, 2009, 2010]


def test_published_forecasts_match_the_player_list():
    table = pd.read_csv(fc.FORECASTS_CSV)
    listed = [pd.read_csv(ROOT / "data" / f) for f in ("players.csv", "absent_players.csv")]
    pool = pd.concat(listed)
    check = json.loads(fc.CHECK_JSON.read_text())
    assert table["nba_id"].is_unique and set(table["nba_id"]) == set(pool["player_id"])
    columns = [c for c in table if c.startswith("forecast_")]
    assert len(columns) == 2
    chances = table[[c for c in table if c.startswith("plays_")]].stack().dropna()
    assert chances.between(0, 1).all()
    assert table[columns[0]].notna().sum() == check["with_forecast"]
    assert table[columns].abs().max().max() < 15
