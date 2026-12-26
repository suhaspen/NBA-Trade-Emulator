"""Rules other than salary: consent, recent signings, roster size, back-to-back firsts, deadline."""

from datetime import date

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from cap_sheet import DATA, team_cap_inputs
from picks import OWN_FIRSTS, stepien_problem
from trade_logic import analyze_trade, load_player_pool
from trade_rules import CONSENT, active_restrictions, check_trade_rules, load_restrictions
from webapp import app

DAY = date(2026, 12, 26)


@pytest.fixture(scope="module")
def pool():
    return load_player_pool()


def run(pool, a, b, day=DAY, **extra):
    """``a`` and ``b`` are (team, players, picks)."""

    def side(team, players=(), picks=()):
        specs = [p if isinstance(p, dict) else {"query": p} for p in players]
        return {"label": team, "players": specs, "picks": list(picks), **extra.get(team, {})}

    return analyze_trade(pool, side(*a), side(*b), league_year=2027, trade_date=day)["trade_rules"]


def found(result, side):
    return [(c["rule"], c["status"]) for c in result[side]]


def test_restriction_sheet_is_well_formed():
    sheet = pd.read_csv(DATA / "trade_restrictions.csv", dtype=str, keep_default_na=False)
    assert not sheet.duplicated(["player", "kind"]).any()
    assert set(sheet["team"]) <= set(OWN_FIRSTS)
    assert set(sheet["kind"]) == {*CONSENT, "signed", "recently_traded", "poison_pill"}
    dated = sheet["kind"].isin(["signed", "recently_traded"])
    assert (sheet["ends"] != "").eq(dated).all()
    assert all(date.fromisoformat(d) for d in [*sheet["as_of"], *sheet.loc[dated, "ends"]])
    assert sheet["source"].str.startswith("https://").all()
    assert (sheet["barred_team"] != "").eq(sheet["kind"] == "matched_offer").all()


def test_players_reported_eligible_on_15_december_are_not_blocked():
    # https://www.hoopsrumors.com/2026/12/88-nba-players-newly-eligible-to-be-traded.html
    sheet = load_restrictions()
    for name in ["LeBron James", "Walker Kessler", "Bennedict Mathurin", "Norman Powell", "Draymond Green"]:
        assert active_restrictions(name, DAY, sheet) == []


def test_recent_signing_blocks_until_the_day_it_ends(pool):
    trade = ("LAL", ["Austin Reaves"]), ("DEN", ["Jamal Murray"])
    blocked = run(pool, *trade)
    assert blocked["status"] == "not_allowed"
    assert found(blocked, "team_a") == [("Recently signed player", "fail")]
    assert "15 January 2027" in blocked["team_a"][0]["detail"]
    assert found(run(pool, *trade, day=date(2027, 1, 14)), "team_a")
    assert found(run(pool, *trade, day=date(2027, 1, 15)), "team_a") == []


def test_veto_needs_the_players_agreement(pool):
    def trade(**spec):
        return run(pool, ("POR", [{"query": "Damian Lillard", **spec}]), ("ATL", ["Onyeka Okongwu"]))

    assert found(trade(), "team_a") == [("Player's consent", "condition")]
    assert found(trade(agrees_to_trade=True), "team_a") == []


def test_matched_offer_sheet_bars_the_other_team_even_with_consent(pool):
    jones = {"query": "Spencer Jones", "agrees_to_trade": True}
    day = date(2027, 1, 20)
    assert found(run(pool, ("DEN", [jones]), ("OKC", ["Ajay Mitchell"]), day), "team_a") == [
        ("Matched offer sheet", "fail")
    ]
    assert found(run(pool, ("DEN", [jones]), ("BRK", ["Jordan Poole"]), day), "team_a") == []


def test_roster_limits(pool):
    two_for_one = ("ATL", ["Onyeka Okongwu"]), ("CHI", ["Isaac Okoro", "Leonard Miller"])
    out = run(pool, *two_for_one)
    # Atlanta has 15 and gains one; Chicago has 14 and loses one.
    assert found(out, "team_a") == found(out, "team_b") == [("Roster size", "condition")]
    assert "16 players" in out["team_a"][0]["detail"] and "13 players" in out["team_b"][0]["detail"]
    room = run(pool, *two_for_one, ATL={"standard_players": 14}, CHI={"standard_players": 15})
    assert found(room, "team_a") == found(room, "team_b") == []
    assert "at once" in run(pool, *two_for_one, CHI={"standard_players": 12})["team_b"][0]["detail"]


def test_two_way_players_do_not_count_toward_the_limit(pool):
    out = run(pool, ("ATL", ["Onyeka Okongwu"]), ("BOS", ["Sam Hauser", "Dillon Mitchell"]))
    assert found(out, "team_a") == [("Two-way spots", "condition")]
    assert found(out, "team_b") == []


@pytest.mark.parametrize(
    "team, sent, received, expected",
    [
        ("DET", ["DET_2027_1st"], [], []),
        ("DET", ["DET_2027_1st", "DET_2028_1st"], [], [(True, 2027)]),
        ("DET", ["DET_2027_1st", "DET_2029_1st"], [], []),
        ("DET", ["2027_1st_unprotected", "2028_1st_unprotected"], [], [(True, 2027)]),
        # A first coming back for one of the years fixes it, unless it may not convey.
        ("DET", ["DET_2027_1st", "DET_2028_1st"], ["CHI_2028_1st"], []),
        ("DET", ["DET_2027_1st", "DET_2028_1st"], ["MIA_2028_1st"], [(False, 2027)]),
        # Boston's 2029 first is gone already, and its 2028 one may not convey.
        ("BOS", ["BOS_2027_1st"], [], [(False, 2027)]),
        # A gap that was there before is not blamed on a trade that leaves those years alone.
        ("BOS", ["BOS_2033_1st"], [], []),
        # Milwaukee's own 2032 first was forfeited.
        ("MIL", ["MIL_2033_1st", "MIL_2033_1st_via_MIA"], [], [(False, 2032)]),
        ("DET", ["2027_2nd", "2028_2nd"], [], []),
    ],
)
def test_back_to_back_firsts(team, sent, received, expected):
    assert stepien_problem(team, sent, received, league_year=2027, today=DAY) == expected


def test_past_draft_does_not_count_as_the_first_of_a_pair():
    after_draft = date(2027, 7, 1)
    assert stepien_problem("DET", ["DET_2028_1st"], league_year=2027, today=after_draft) == []
    assert stepien_problem("Team A", [], league_year=2027, today=DAY) is None


def test_pick_rule_fails_the_trade():
    detroit = {"label": "DET", "players": [], "standard_players": 15, "combines": False}
    boston = {**detroit, "label": "BOS", "picks": []}
    detroit["picks"] = [("DET_2027_1st", "BOS"), ("DET_2028_1st", "BOS")]
    out = check_trade_rules([detroit, boston], league_year=2027, trade_date=DAY, salary_ok=True)
    assert out["status"] == "not_allowed"
    assert found(out, "team_a") == [("Back-to-back first-round picks", "fail")]


def test_combining_a_recently_traded_player_is_undecided(pool):
    def clippers(*players):
        out = run(pool, ("LAC", list(players)), ("BOS", ["Jayson Tatum"]), LAC={"standard_players": 15})
        return [s for r, s in found(out, "team_a") if r == "Recently traded player"]

    assert clippers("Aaron Gordon", "John Collins") == ["undecided"]
    assert clippers("Aaron Gordon") == []


def test_deadline(pool):
    trade = ("ATL", ["Onyeka Okongwu"]), ("CHI", ["Isaac Okoro"])
    assert run(pool, *trade, day=date(2027, 2, 11))["general"] == []
    assert run(pool, *trade, day=date(2027, 2, 12))["status"] == "not_allowed"
    assert run(pool, *trade, day=date(2027, 4, 12))["general"] == []


def test_other_seasons_are_reported_as_unchecked(pool):
    out = run(pool, ("LAL", ["Austin Reaves"]), ("DEN", ["Jamal Murray"]), day=date(2027, 7, 1))
    assert found(out, "team_a") == [("Player restrictions", "unchecked")]


def test_every_team_has_a_roster_count():
    assert {team_cap_inputs(t, 2027, today=DAY)["standard_players"] for t in OWN_FIRSTS} == {14, 15}


def test_api_takes_a_date_and_marks_players():
    client = TestClient(app)
    roster = client.get("/api/players", params={"team": "POR", "roster": True}).json()["players"]
    lillard = next(p for p in roster if p["player_name"] == "Damian Lillard")
    body = {
        "league_year": 2027,
        "trade_date": "2026-12-26",
        "team_a": {"label": "POR", "players": [{"player_id": lillard["player_id"], "agrees_to_trade": True}]},
        "team_b": {"label": "ATL", "players": [{"query": "Onyeka Okongwu"}]},
    }
    rules = client.post("/api/analyze", json=body).json()["trade_rules"]
    assert rules["trade_date"] == "2026-12-26" and rules["team_a"] == []
