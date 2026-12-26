"""Players who count for a different salary on each side of a trade."""

from datetime import date

import pandas as pd
import pytest

import trade_salary as ts
from cap_sheet import DATA
from picks import normalize_team
from trade_logic import analyze_trade, load_player_pool, normalize_name

DAY = date(2026, 12, 26)


@pytest.fixture(scope="module")
def pool():
    return load_player_pool()


def _trade(pool, a, sends_a, b, sends_b, **b_extra):
    side = lambda label, names: {"label": label, "players": [{"query": n} for n in names]}  # noqa: E731
    return analyze_trade(pool, side(a, sends_a), {**side(b, sends_b), **b_extra}, league_year=2027, trade_date=DAY)


def test_every_listed_player_is_in_the_app_on_the_listed_team(pool):
    teams = {normalize_name(n): normalize_team(t) for n, t in zip(pool["player_name"], pool["team"])}
    for (_, name), row in ts.load_terms().items():
        assert teams.get(name) == normalize_team(row["team"]), row["player"]


def test_listed_seasons_start_from_the_salary_the_app_uses(pool):
    salary = {normalize_name(n): s for n, s in zip(pool["player_name"], pool["salary_mm"])}
    for (_, name), row in ts.load_terms().items():
        if row["kind"] == "trade_bonus":
            assert float(row["seasons_mm"].split(";")[0]) == pytest.approx(salary[name], abs=0.01), name
        else:
            assert float(row["incoming_mm"]) > salary[name] + 5


@pytest.mark.parametrize(
    "percent,seasons,paid",
    [("3", "31.987037;34.536280", 32.818618), ("5", "10.476190", 10.83)],
    ids=["Aaron Gordon", "Derrick Jones Jr."],
)
def test_formula_matches_two_bonuses_paid_on_17_december(percent, seasons, paid):
    row = {"season_end": "2027", "percent": percent, "seasons_mm": seasons, "max_share": "0.35"}
    assert float(seasons.split(";")[0]) + ts.trade_bonus_mm(row, date(2026, 12, 17)) == pytest.approx(paid, abs=0.02)


def test_a_bonus_cannot_pass_the_maximum_salary():
    row = {"season_end": "2027", "percent": "15", "seasons_mm": "49.0;52.0", "max_share": "0.30"}
    assert ts.trade_bonus_mm(row, DAY) == pytest.approx(0.30 * 164.961 - 49.0)
    assert ts.trade_bonus_mm({**row, "seasons_mm": "50.0;52.0"}, DAY) == 0.0


def test_bonus_shrinks_as_the_season_is_paid():
    assert ts.season_left(2027, date(2026, 8, 1)) == 1.0
    assert ts.season_left(2027, date(2027, 6, 1)) == 0.0
    assert 0.6 < ts.season_left(2027, DAY) < 0.65


def test_new_extension_counts_differently_for_each_team(pool):
    out = _trade(pool, "SAS", ["Victor Wembanyama"], "BOS", ["Payton Pritchard"], salary_bracket="first_apron")
    assert out["salary"]["team_a_outgoing_mm"] == pytest.approx(16.87, abs=0.01)
    assert out["salary"]["team_b_incoming_mm"] == pytest.approx(44.86, abs=0.01)
    assert out["salary"]["team_b_ok"] is False
    note = next(c for c in out["trade_rules"]["team_a"] if c["rule"] == "Poison pill")
    assert "$16.9M for SAS and about $44.9M for BOS" in note["detail"]


def test_a_salary_typed_in_is_used_as_it_is(pool):
    a = {"label": "SAS", "players": [{"query": "Wembanyama", "match_salary_mm": 20.0}]}
    out = analyze_trade(pool, a, {"label": "BOS"}, league_year=2027, trade_date=DAY)
    assert out["salary"]["team_b_incoming_mm"] == 20.0


def test_trade_that_only_fits_without_the_bonus_depends_on_the_player(pool):
    # Over the first apron, $37.7M out allows $37.7M back: Brunson fits, but not with his bonus.
    irving = _trade(pool, "NYK", ["Jalen Brunson"], "DAL", ["Kyrie Irving"], salary_bracket="first_apron")
    assert irving["trade_rules"]["status"] != "not_allowed" and irving["salary"]["team_b_ok"]
    checks = [c for c in irving["trade_rules"]["team_b"] if c["rule"] == "Trade bonus"]
    assert len(checks) == 1 and checks[0]["status"] == "condition" and "Jalen Brunson" in checks[0]["detail"]


def test_no_condition_when_the_bonus_fits(pool):
    out = _trade(pool, "NYK", ["Jalen Brunson"], "DAL", ["Kyrie Irving"])
    assert not [c for c in out["trade_rules"]["team_b"] if c["rule"] == "Trade bonus"]


def test_one_year_minimum_deals_are_recognised(pool):
    assert ts.is_one_year_minimum(2.449421, 1.0, 2027)
    assert not ts.is_one_year_minimum(2.449421, 2.0, 2027)
    assert not ts.is_one_year_minimum(None, None, 2027)
    out = analyze_trade(
        pool, {"label": "DEN", "players": [{"query": "DeMar DeRozan"}]}, {"label": "BOS"}, league_year=2027, trade_date=DAY
    )
    assert [r["id"] for r in out["salary"]["team_b_rules"]] == ["minimum"]


def test_salary_corrections_are_in_the_player_data():
    players = pd.read_csv(DATA / "players.csv").set_index("player_name")
    for row in pd.read_csv(DATA / "salary_corrections.csv").itertuples():
        assert players.loc[row.player_name, "salary_2023_24"] == pytest.approx(row.salary_mm * 1e6, abs=1), row.player_name
