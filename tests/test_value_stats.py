"""Honest stat names, small-sample handling, and the rankings they produce."""

from pathlib import Path

import pandas as pd
import pytest

import fetch_nba_league_stats as fetch
from tests.minimal_pool_data import MINIMAL_PLAYER_ROWS
from trade_logic import enrich_player_pool, load_player_pool, radar_dimensions
from value_stats import (
    PIE_PRIOR_MINUTES,
    REPLACEMENT_PIE,
    adjusted_net_rating,
    adjusted_pie,
)

DATA = Path(__file__).resolve().parents[1] / "data" / "players.csv"
STAND_IN_NAMES = {"bpm", "vorp", "obpm", "dbpm", "ws", "per"}


def test_adjustment_is_halfway_at_prior_minutes():
    out = adjusted_pie(pd.Series([0.2]), pd.Series([PIE_PRIOR_MINUTES]))
    assert out.iloc[0] == pytest.approx((0.2 + REPLACEMENT_PIE) / 2)


def test_adjustment_fades_with_minutes():
    out = adjusted_net_rating(pd.Series([80.0, 80.0, 80.0]), pd.Series([0.0, 7.0, 2500.0]))
    assert out.iloc[0] == pytest.approx(-4.1)
    assert out.iloc[1] < 0
    assert out.iloc[2] > 65


def test_missing_rate_becomes_replacement_level():
    out = adjusted_pie(pd.Series([None, 0.1]), pd.Series([1000.0, 1000.0]))
    assert out.iloc[0] == pytest.approx(REPLACEMENT_PIE)


def _fake_measure(measure: str, season: str) -> pd.DataFrame:
    ids = {"PLAYER_ID": [1, 2], "PLAYER_NAME": ["A", "B"], "TEAM_ABBREVIATION": ["BKN", "OKC"], "GP": [70, 60]}
    if measure == "Base":
        return pd.DataFrame(
            {**ids, "AGE": [25, 26], "MIN": [30.0, 20.0], "PTS": [20.0, 10.0], "AST": [5, 2],
             "REB": [6, 3], "STL": [1, 1], "BLK": [0.5, 0.2]}
        )
    return pd.DataFrame(
        {**ids, "TS_PCT": [0.6, 0.5], "PIE": [0.15, 0.08], "NET_RATING": [7.5, -2.0],
         "OFF_RATING": [118.0, 110.0], "DEF_RATING": [110.5, 112.0]}
    )


def test_fetch_keeps_nba_values_under_their_own_names(monkeypatch):
    monkeypatch.setattr(fetch, "_fetch_measure", _fake_measure)
    out = fetch.build_player_table("2025-26").set_index("player_id")
    assert not STAND_IN_NAMES & set(out.columns)
    a = out.loc[1]
    assert (a["net_rating"], a["pie"], a["off_rating"], a["def_rating"]) == (7.5, 0.15, 118.0, 110.5)


def test_old_column_names_are_rejected():
    old = pd.DataFrame(MINIMAL_PLAYER_ROWS).rename(columns={"net_rating": "bpm", "pie": "vorp"})
    with pytest.raises(ValueError, match="net_rating, pie"):
        enrich_player_pool(old)


def _pool_with(**overrides) -> pd.DataFrame:
    extra = {**MINIMAL_PLAYER_ROWS[0], "player_id": 999, "player_name": "Extra", **overrides}
    return enrich_player_pool(pd.DataFrame([*MINIMAL_PLAYER_ROWS, extra])).set_index("player_id")


def test_one_game_outlier_does_not_lead_talent():
    pool = _pool_with(net_rating=80.0, pie=0.256, games_played=1.0, min_per_game=6.8, pts=4.0)
    assert pool.loc[999, "talent_score"] < pool.loc[505, "talent_score"]


def test_part_season_salary_is_priced_as_a_minimum_deal():
    tiny = _pool_with(salary_2023_24=100_000.0).loc[999, "contract_surplus_mm"]
    minimum = _pool_with(salary_2023_24=2_300_000.0).loc[999, "contract_surplus_mm"]
    assert tiny == pytest.approx(minimum)


def test_radar_defense_rewards_a_lower_defensive_rating():
    pool = _pool_with(def_rating=100.0)
    assert radar_dimensions(pool.loc[999], pool)[2] > radar_dimensions(pool.loc[101], pool)[2]


def test_bundled_data_uses_real_names_and_sane_rankings():
    assert not STAND_IN_NAMES & set(pd.read_csv(DATA, nrows=1).columns)
    pool = load_player_pool(DATA)
    pool["m"] = pool["games_played"] * pool["min_per_game"]
    # Talent also counts past seasons, so test_player_impact.py checks short hot streaks there.
    for col in ("ml_value_score",):
        top = pool.nlargest(20, col)
        assert top["m"].min() >= 250, f"{col}: {top.loc[top['m'].idxmin(), 'player_name']}"
