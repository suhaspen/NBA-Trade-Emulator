"""The real-trade check behind VALUE_CURVE and PICK_SCALE."""

import json

import numpy as np
import pytest

import picks
import trade_logic
from backtest import values


def test_unevenness_is_zero_for_even_trades_and_about_one_for_random_ones():
    amounts = np.arange(1.0, 401.0)
    assert values.unevenness(np.column_stack([amounts, amounts])) == 0.0
    shuffled = np.random.default_rng(0).permutation(amounts)
    assert values.unevenness(np.column_stack([amounts, shuffled])) == pytest.approx(1.0, abs=0.1)


def test_every_recorded_pick_belongs_to_a_two_team_trade():
    root = values.ROOT / "backtest"
    teams = {t["id"]: t["teams"] for t in json.loads((root / "trades.json").read_text())["trades"]}
    for trade, got in json.loads((root / "trade_picks.json").read_text())["picks"].items():
        assert len(teams[trade]) == 2 and set(got) <= set(teams[trade])


def test_published_result_uses_the_current_settings_and_improves():
    result = json.loads(values.OUT_JSON.read_text())
    assert result["chosen"] == {"value_curve": trade_logic.VALUE_CURVE, "pick_scale": picks.PICK_SCALE}
    for scale in ("plain", "square_root"):
        assert result["cross_validated"]["chosen"][scale] < result["cross_validated"]["straight_line_full_picks"][scale]


def test_bench_players_count_a_little_but_less_than_a_first_round_pick():
    values_now = trade_logic.load_player_pool()["trade_value_score"]
    first = picks.resolve_pick("2027_1st_unprotected", league_year=2027)["trade_value"]
    assert 0 < values_now.median() < first < values_now.nlargest(60).min()
    assert (values_now > 0).mean() > 0.95
