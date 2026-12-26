"""The experimental forecast is shown beside a trade and never changes its result."""

import pandas as pd
import pytest

from tests.minimal_pool_data import MINIMAL_PLAYER_ROWS
from trade_logic import analyze_trade, enrich_player_pool


@pytest.fixture
def trade(tmp_path, monkeypatch):
    path = tmp_path / "forecasts.csv"
    monkeypatch.setenv("TRADE_EMULATOR_FORECASTS", str(path))
    pool = enrich_player_pool(pd.DataFrame(MINIMAL_PLAYER_ROWS))
    a, b = ({"label": t, "players": [{"player_id": i}], "picks": []} for t, i in (("AAA", 101), ("BBB", 202)))
    return path, lambda: analyze_trade(pool, a, b, league_year=2026)


def test_forecast_is_shown_and_changes_nothing_else(trade):
    path, run = trade
    plain = run()
    assert [p["forecast"] for p in plain["profiles"]] == [None, None]

    row = {"nba_id": 101, "forecast_2027": 9.0, "plays_2027": None, "forecast_2028": 8.0, "plays_2028": 0.9, "starts_from": 2026}
    pd.DataFrame([row]).to_csv(path, index=False)
    shown = run()
    alice, bob = (p.pop("forecast") for p in shown["profiles"])
    assert alice == {
        "starts_from": "2025-26",
        "seasons": [
            {"season": "2026-27", "rating": 9.0, "chance_of_regular_role": None},
            {"season": "2027-28", "rating": 8.0, "chance_of_regular_role": 0.9},
        ],
    }
    assert bob is None
    for p in plain["profiles"]:
        p.pop("forecast")
    assert shown == plain


def test_blank_forecast_counts_as_none(trade):
    path, run = trade
    pd.DataFrame([{"nba_id": 101, "forecast_2027": None, "starts_from": None}]).to_csv(path, index=False)
    assert run()["profiles"][0]["forecast"] is None
