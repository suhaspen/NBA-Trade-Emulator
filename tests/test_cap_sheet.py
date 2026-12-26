"""The cap sheet, working out a team's tier, and hard caps."""

from datetime import date

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from cap_sheet import DATA, team_cap_inputs
from cba_rules import APRONS_MM, tier_after
from picks import OWN_FIRSTS
from tests.minimal_pool_data import MINIMAL_PLAYER_ROWS
from trade_logic import analyze_trade, enrich_player_pool
from webapp import app

DAY = date(2026, 12, 26)
FIRST, SECOND = APRONS_MM[2027]


def test_every_team_is_covered_once_and_fits_the_form():
    caps = pd.read_csv(DATA / "team_caps.csv")
    assert sorted(caps["team"]) == sorted(OWN_FIRSTS)
    tpe = pd.read_csv(DATA / "trade_exceptions.csv")
    assert set(tpe["team"]) <= set(OWN_FIRSTS) and not tpe.duplicated(["team", "player"]).any()
    assert (tpe["amount_mm"] > 0).all()
    assert caps["source"].notna().all() and tpe["source"].notna().all()
    limit = {"first": FIRST, "second": SECOND}
    for r in caps.itertuples():
        if isinstance(r.hard_cap, str):
            assert r.apron_salary_mm <= limit[r.hard_cap], f"{r.team} is over its own hard cap"
        assert len(team_cap_inputs(r.team, 2027, today=DAY)["exceptions"]) <= 8  # the form's limit


def test_expired_exceptions_go_and_earlier_seasons_are_marked():
    def players(today):
        rows = team_cap_inputs("BOS", 2027, today=today)["exceptions"]
        return {e["note"].split(",")[0]: e["prior_season"] for e in rows if e["note"]}

    assert players(DAY)["Anfernee Simons"] is True
    assert players(DAY)["Jaylen Brown"] is False
    assert list(players(date(2027, 2, 6))) == ["Jaylen Brown"]


def test_sheet_covers_only_its_own_season_and_accepts_other_team_codes():
    assert team_cap_inputs("BOS", 2026, today=DAY) is None
    assert team_cap_inputs("AAA", 2027, today=DAY) is None
    assert team_cap_inputs("BRK", 2027, today=DAY)["team"] == "BKN"


@pytest.mark.parametrize(
    "room, added, tier",
    [(5, 5, "below_first_apron"), (5, 5.1, "first_apron"), (-1, -1, "below_first_apron"),
     (0, SECOND - FIRST, "first_apron"), (0, SECOND - FIRST + 0.1, "second_apron")],
)
def test_tier_follows_the_salary_added(room, added, tier):
    assert tier_after(room, added, 2027) == tier


@pytest.fixture
def swap():
    """AAA sends Carl ($8M) for Bob ($35M), using a $30M trade exception."""
    pool = enrich_player_pool(pd.DataFrame(MINIMAL_PLAYER_ROWS))

    def run(**aaa):
        exceptions = [{"kind": "trade_exception", "amount_mm": 36.0, "prior_season": True}]
        a = {"label": "AAA", "salary_bracket": "auto", "players": [{"player_id": 303}], "exceptions": exceptions, **aaa}
        b = {"label": "BBB", "players": [{"player_id": 202}]}
        return analyze_trade(pool, a, b, league_year=2027)

    return run


def test_exception_does_not_beat_the_hard_cap(swap):
    ok = swap(first_apron_room_mm=27.0, hard_cap="first")
    assert ok["salary"]["team_a_ok"] is True
    out = swap(first_apron_room_mm=10.0, hard_cap="first")
    assert out["salary"]["team_a_ok"] is False and out["salary"]["trade_legal"] is False
    rule = out["salary"]["team_a_rules"][0]
    assert (rule["id"], rule["salary_mm"], rule["limit_mm"]) == ("hard_cap", 27.0, 10.0)
    assert any("over its hard cap" in s["title"] for s in out["balance_suggestions"])


def test_auto_tier_is_reported(swap):
    out = swap(first_apron_room_mm=20.0)["salary"]
    assert out["team_a_bracket"] == "first_apron"
    assert "$7.0M over the first apron" in out["team_a_notes"][0]
    assert "assumed" in swap()["salary"]["team_a_notes"][0]


def test_api():
    client = TestClient(app)
    body = client.get("/api/team-cap", params={"team": "CLE", "league_year": 2027}).json()
    assert body["available"] and body["hard_cap"] == "first" and body["credit"]["license"] == "CC BY 4.0"
    assert client.get("/api/team-cap", params={"team": "CLE", "league_year": 2025}).json() == {"available": False}
