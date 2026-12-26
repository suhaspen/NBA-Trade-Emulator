"""Extra value for players who are still improving."""

import json

import pandas as pd

import trade_logic
from ml import growth_test


def test_future_production_skips_the_current_season_and_counts_absence_as_zero():
    rows = pd.DataFrame(
        {"nba_id": [1, 1, 2], "season": [2010, 2011, 2010], "raptor_total": [9.0, 0.64, 9.0], "mp": [1000.0] * 3, "games_played": [82] * 3}
    )
    out = growth_test.add_future_production(rows)["future"]
    assert round(out[0]) == 1000 and out[1] == out[2] == 0.0


def test_only_players_under_24_gain(monkeypatch):
    with_growth = trade_logic.load_player_pool()
    monkeypatch.setattr(trade_logic, "GROWTH_PER_YEAR", 0.0)
    without = trade_logic.load_player_pool()
    gain = with_growth["trade_value_score"].rank() - without["trade_value_score"].rank()
    young = with_growth["age"] < trade_logic.GROWTH_ENDS_AT
    assert gain[young].mean() > 0 and gain[~young].max() <= 0
    assert with_growth["talent_score"].equals(without["talent_score"])


def test_published_result_uses_the_current_settings_and_improves():
    result = json.loads(growth_test.OUT_JSON.read_text())
    used = result["used"]
    assert used == {"growth_per_year": trade_logic.GROWTH_PER_YEAR, "ends_at": trade_logic.GROWTH_ENDS_AT}
    for part in ("choosing", "checking"):
        for measure, before in result[part]["0.0"].items():
            assert result[part][str(used["growth_per_year"])][measure] > before
