"""Trades with three or more teams, and players sent by the wrong team or twice."""

from datetime import date

import pytest
from fastapi.testclient import TestClient

from picks import counts_as_contact
from trade_logic import MAX_TEAMS, analyze_trade, load_player_pool
from webapp import app, get_player_pool

DAY = date(2026, 12, 26)
CONTACT = "Dealing with two other teams"


@pytest.fixture(scope="module")
def pool():
    return load_player_pool()


def side(label, *players, picks=(), **extra):
    """Players as (player_id, matching salary in $M, receiving team)."""
    specs = [{"player_id": pid, "match_salary_mm": mm, "to": to} for pid, mm, to in players]
    return {"label": label, "players": specs, "picks": [{"id": p, "to": to} for p, to in picks], **extra}


def run(pool, *sides, day=DAY):
    return analyze_trade(pool, *sides[:2], league_year=2027, trade_date=day, more_teams=sides[2:])


def ring(a_mm=20.0, b_mm=20.0, c_mm=20.0):
    """OKC sends to DET, DET to CHI, CHI to OKC."""
    return side("OKC", (101, a_mm, "DET")), side("DET", (202, b_mm, "CHI")), side("CHI", (606, c_mm, "OKC"))


def contact(out, key):
    return [c["status"] for c in out["trade_rules"][key] if c["rule"] == CONTACT]


def test_each_team_is_matched_on_what_it_sends_and_gets(minimal_pool_df):
    out = run(minimal_pool_df, *ring(20.0, 25.0, 40.0))
    sal = out["salary"]
    assert [t["label"] for t in out["teams"]] == ["OKC", "DET", "CHI"]
    assert [sal[f"team_{k}_incoming_mm"] for k in "abc"] == [40.0, 20.0, 25.0]
    # OKC sends 20 and may take back 29.096; the other two take back little enough.
    assert [sal[f"team_{k}_ok"] for k in "abc"] == [False, True, True]
    assert sal["trade_legal"] is False
    assert sal["team_a_rules"][0]["players"] == [p["player_name"] for p in out["profiles"] if p["to"] == "OKC"]
    assert run(minimal_pool_df, *ring())["salary"]["trade_legal"] is True


def test_a_team_can_combine_salary_from_two_others(minimal_pool_df):
    a = side("OKC", (101, 15.0, "DET"), (303, 15.0, "CHI"))
    out = run(minimal_pool_df, a, side("DET", (202, 20.0, "OKC")), side("CHI", (606, 18.0, "OKC")))
    assert out["salary"]["team_a_incoming_mm"] == 38.0
    assert out["salary"]["team_a_ok"] is True  # 30 out allows 39.096
    assert out["salary"]["team_a_rules"][0]["id"] == "expanded_tpe"


def test_unknown_salary_leaves_only_the_teams_it_touches_undecided(minimal_pool_df):
    pool = minimal_pool_df.copy()
    pool.loc[pool["player_id"] == 101, "salary_mm"] = float("nan")
    okc, det, chi = ring()
    okc["players"][0]["match_salary_mm"] = None
    sal = run(pool, okc, det, chi)["salary"]
    assert [sal[f"team_{k}_ok"] for k in "abc"] == [None, None, True]
    assert sal["trade_legal"] is None
    # Chicago fails whatever the unknown salary is, so the trade does too.
    det["players"][0]["match_salary_mm"] = 60.0
    assert run(pool, okc, det, chi)["salary"]["trade_legal"] is False


def test_value_received_minus_sent_adds_up_to_zero(minimal_pool_df):
    out = run(minimal_pool_df, *ring())
    tv = out["trade_value"]
    assert tv["team_a_net"] == pytest.approx(tv["team_c_total"] - tv["team_a_total"], abs=0.02)
    assert sum(tv[f"team_{k}_net"] for k in "abc") == pytest.approx(0, abs=0.03)
    best = max("abc", key=lambda k: tv[f"team_{k}_net"])
    assert out["verdict"]["verdict_team"] == out[f"team_{best}_label"]
    assert all(t["label"] in out["verdict"]["reason"] for t in out["teams"])


def test_two_team_tip_names_the_team_that_gains(minimal_pool_df):
    out = analyze_trade(minimal_pool_df, side("OKC", (101, 20, None)), side("DET", (606, 20, None)), league_year=2027)
    gains = "OKC" if out["trade_value"]["team_a_net"] > 0 else "DET"
    tip = next(s for s in out["balance_suggestions"] if s["category"] == "value")
    assert tip["title"].startswith(f"{gains} comes out ahead") and out["verdict"]["verdict_team"] == gains


def test_each_team_must_deal_with_two_others(minimal_pool_df):
    assert all(contact(run(minimal_pool_df, *ring()), f"team_{k}") == [] for k in "abc")
    okc, det = side("OKC", (101, 20.0, "DET")), side("DET", (202, 20.0, "OKC"))
    out = run(minimal_pool_df, okc, det, side("CHI", (606, 5.0, "DET")))
    assert [contact(out, f"team_{k}") for k in "abc"] == [["condition"], [], ["condition"]]
    # A firm first from Chicago to Oklahoma City links the two teams that were short.
    fixed = run(minimal_pool_df, okc, det, side("CHI", (606, 5.0, "DET"), picks=[("CHI_2028_1st", "OKC")]))
    assert all(contact(fixed, f"team_{k}") == [] for k in "abc")


def test_picks_that_may_not_convey_or_only_swap_do_not_settle_it(minimal_pool_df):
    def third(pick):
        okc, det = side("OKC", (101, 20.0, "DET")), side("DET", (202, 20.0, "OKC"))
        return contact(run(minimal_pool_df, okc, det, side("MIA", (606, 5.0, "DET"), picks=[(pick, "OKC")])), "team_c")

    assert third("MIA_2028_1st") == ["undecided"]
    assert third("swap_2027_favorable") == ["condition"]
    assert third("2028_2nd") == []
    assert counts_as_contact("2027_1st_lottery_prot") is None


def test_picks_and_rosters_follow_the_destination(pool):
    def third_team(to):
        return run(
            pool,
            {"label": "ATL", "players": [{"query": "Onyeka Okongwu", "to": "CHI"}]},
            {"label": "CHI", "players": [{"query": "Isaac Okoro", "to": "DET"}], "picks": [{"id": "CHI_2028_1st", "to": to}]},
            {
                "label": "DET",
                "players": [{"query": "Cade Cunningham", "to": "ATL"}],
                "picks": [{"id": "DET_2027_1st", "to": "ATL"}, {"id": "DET_2028_1st", "to": "CHI"}],
            },
        )["trade_rules"]

    # Chicago's first only fills Detroit's 2028 gap if Detroit is the team that gets it.
    assert "Back-to-back first-round picks" in [c["rule"] for c in third_team("ATL")["team_c"]]
    assert "Back-to-back first-round picks" not in [c["rule"] for c in third_team("DET")["team_c"]]
    # Everyone sends one player and gets one, so no roster changes size.
    assert not any(c["rule"] == "Roster size" for k in "abc" for c in third_team("DET")[f"team_{k}"])


def test_matched_offer_sheet_only_bars_its_own_team(pool):
    def jones_to(team):
        out = run(
            pool,
            {"label": "DEN", "players": [{"query": "Spencer Jones", "agrees_to_trade": True, "to": team}]},
            {"label": "OKC", "players": [{"query": "Ajay Mitchell", "to": "BRK"}]},
            {"label": "BRK", "players": [{"query": "Jordan Poole", "to": "DEN"}]},
            day=date(2027, 1, 20),
        )
        return [c["rule"] for c in out["trade_rules"]["team_a"] if c["status"] == "fail"]

    assert jones_to("OKC") == ["Matched offer sheet"]
    assert jones_to("BKN") == []  # Brooklyn's other code names the same team


def test_player_on_another_team_fails(pool):
    trade = [{"label": "BOS", "players": [{"query": "Trae Young"}]}, {"label": "CLE", "players": [{"query": "James Harden"}]}]
    rules = run(pool, *trade)["trade_rules"]
    assert ("Player's team", "fail") in [(c["rule"], c["status"]) for c in rules["team_a"]]
    assert "is on WAS" in rules["team_a"][0]["detail"]
    assert not any(c["rule"] == "Player's team" for c in rules["team_b"])
    assert rules["status"] == "not_allowed"
    # The player data writes Brooklyn as BRK.
    nets = [{"label": "BKN", "players": [{"query": "Jordan Poole"}]}, trade[1]]
    assert not any(c["rule"] == "Player's team" for c in run(pool, *nets)["trade_rules"]["team_a"])


def test_shared_name_means_the_player_on_the_sending_team(minimal_pool_df):
    out = analyze_trade(
        minimal_pool_df,
        {"label": "BBB", "players": [{"query": "Carl Clone"}]},
        {"label": "AAA", "players": [{"query": "Carl Clone"}]},
        league_year=2027,
    )
    assert [p["team"] for p in out["profiles"]] == ["BBB", "AAA"]


@pytest.mark.parametrize(
    "sides, message",
    [
        ([side("OKC", (101, 1, None)), side("DET", (101, 1, None))], "cannot be sent by both OKC and DET"),
        ([side("OKC", (101, 1, None), (101, 1, None)), side("DET")], "listed twice by OKC"),
        ([side("BKN", (101, 1, None)), side("BRK", (202, 1, None))], "in this trade twice"),
        ([side("OKC", (101, 1, None)), side("DET", (202, 1, "OKC")), side("CHI", (606, 1, "OKC"))], "Choose which team"),
        ([side("OKC", (101, 1, "OKC")), side("DET", (202, 1, "OKC"))], "cannot go from OKC to OKC"),
        ([side("OKC", (101, 1, "MIA")), side("DET", (202, 1, "OKC"))], "cannot go from OKC to MIA"),
        ([side("OKC", (101, 1, "DET")), side("DET", (202, 1, "OKC")), side("CHI")], "CHI neither sends nor gets"),
        ([side("DET", picks=[("DET_2028_1st", None)] * 2), side("OKC", (101, 1, None))], "twice"),
        ([side(f"T{i}") for i in range(MAX_TEAMS + 1)], "at most 8 teams"),
    ],
)
def test_impossible_trades_are_refused(minimal_pool_df, sides, message):
    with pytest.raises(ValueError, match=message):
        run(minimal_pool_df, *sides)


def test_api_takes_more_teams(minimal_pool_df):
    app.dependency_overrides[get_player_pool] = lambda: minimal_pool_df
    try:
        a, b, c = ring()
        body = {"league_year": 2027, "team_a": a, "team_b": b, "more_teams": [c]}
        client = TestClient(app)
        out = client.post("/api/analyze", json=body)
        assert out.status_code == 200, out.text
        assert out.json()["team_c_label"] == "CHI"
        assert len(out.json()["charts"]["radar"]["series"]) == 6
        a["players"][0]["to"] = None
        bad = client.post("/api/analyze", json=body)
        assert bad.status_code == 400 and "Choose which team" in bad.json()["detail"]
    finally:
        app.dependency_overrides.clear()
