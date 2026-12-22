"""The real-trade backtest: its data is well formed, and undecided salaries stay undecided."""

import json

import pytest

from backtest.run import HERE, side_verdict

DATA = json.loads((HERE / "trades.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("trade", DATA["trades"], ids=lambda t: t["id"])
def test_trade_is_well_formed(trade):
    assert trade["moves"]
    assert len(set(trade["teams"])) == len(trade["teams"]) >= 2
    for move in trade["moves"]:
        assert move["from"] != move["to"]
        assert {move["from"], move["to"]} <= set(trade["teams"])
    for team, inputs in trade.get("team_inputs", {}).items():
        assert team in trade["teams"]
        assert inputs["source"]
        assert inputs.keys() <= {"source", "cap_room_mm", "exceptions", "minimum"}


def test_side_verdict(minimal_pool_df):
    def verdict(sent, got, fixes):
        moves = [{"player": p, "from": "AAA", "to": "BBB"} for p in sent]
        moves += [{"player": p, "from": "BBB", "to": "AAA"} for p in got]
        return side_verdict({"moves": moves}, "AAA", minimal_pool_df, fixes, 2026, "below_first_apron")

    fixes = {"Ten": {"mm": 10.0}, "Eighteen": {"mm": 18.0}, "Twenty": {"mm": 20.0}}
    assert verdict(["Ten"], ["Eighteen"], fixes) is True
    assert verdict(["Ten"], ["Twenty"], fixes) is False
    assert verdict([], ["Nobody Known"], fixes) is False  # rejected whatever the salary is
    assert verdict(["Nobody Known"], ["Ten"], fixes) is None  # hinges on the unknown salary
