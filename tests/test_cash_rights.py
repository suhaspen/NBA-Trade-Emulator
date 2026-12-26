"""Cash and draft rights in trades."""

from datetime import date

import pytest
from fastapi.testclient import TestClient

import cash_rights
from cash_rights import CASH_LIMIT_MM, cash_used, is_sure_prospect, load_rights, rights_held
from picks import OWN_FIRSTS, normalize_team
from salary_data import normalize_name
from trade_logic import analyze_trade, load_player_pool
from webapp import app, get_player_pool

DAY = date(2026, 12, 26)
NEW_RIGHTS, OLD_RIGHTS = "rights_2024_2_6", "rights_2011_2_29"  # both San Antonio's


def side(label, pid=None, to=None, *, cash=(), rights=(), **extra):
    return {
        "label": label,
        "players": [{"query": "", "player_id": pid, "match_salary_mm": 10.0, "to": to}] if pid else [],
        "cash": [{"amount_mm": mm, "to": t} for mm, t in cash],
        "draft_rights": [{"id": r, "to": t} for r, t in rights],
        **extra,
    }


def run(pool, *sides, day=DAY):
    return analyze_trade(pool, *sides[:2], league_year=2027, trade_date=day, more_teams=sides[2:])


def checks(out, key):
    return [(c["rule"], c["status"]) for c in out["trade_rules"][key]]


def test_cash_sheet_covers_every_team_and_balances():
    used = {t: cash_used(t, 2027) for t in OWN_FIRSTS}
    assert all(used.values())
    assert sum(u["sent_mm"] for u in used.values()) == pytest.approx(sum(u["received_mm"] for u in used.values()))
    assert all(0 <= u[k] <= CASH_LIMIT_MM[2027] for u in used.values() for k in ("sent_mm", "received_mm"))
    assert cash_used("BRK", 2027) == cash_used("BKN", 2027)
    assert cash_used("BOS", 2026) is None


def test_rights_belong_to_real_teams_and_to_no_one_on_a_roster():
    rights = load_rights()
    assert len(rights) == len(cash_rights._rows(cash_rights.DATA / "draft_rights.csv"))
    assert {normalize_team(r["holder"]) for r in rights.values()} <= set(OWN_FIRSTS)
    roster = set(load_player_pool()["player_name"].map(normalize_name))
    assert not roster & {normalize_name(r["label"].split(" (")[0]) for r in rights.values()}
    assert rights_held("Team A") == []


def test_they_change_neither_salary_nor_value(minimal_pool_df):
    plain = run(minimal_pool_df, side("OKC", 101), side("SAS", 202))
    both = run(minimal_pool_df, side("OKC", 101, cash=[(1.5, None)]), side("SAS", 202, rights=[(NEW_RIGHTS, None)]))
    # Only the hard cap that comes with sending cash is new.
    assert both["salary"] == {**plain["salary"], "team_a_hard_cap_after": "second"}
    assert both["trade_value"] == plain["trade_value"]
    assert both["charts"] == plain["charts"]
    assert "not given a trade value" in both["verdict"]["reason"]
    assert [(p["player_name"], p["asset_type"], p["to"]) for p in both["profiles"] if p["asset_type"] != "player"] == [
        ("$1.5M in cash", "cash", "SAS"),
        ("Juan Nunez (draft rights, 2024 2nd round)", "rights", "OKC"),
    ]


def test_season_limits_count_cash_already_moved(minimal_pool_df):
    # Cleveland has sent $7.35M of $8.495M, and Charlotte has received $4.5M.
    def out(cle, bos):
        return run(minimal_pool_df, side("CLE", 101, cash=[(cle, None)]), side("CHA", 202, cash=[(bos, None)] if bos else []))

    assert ("Cash limit", "fail") not in checks(out(1.145, 0), "team_a")
    over = out(1.2, 0)
    assert ("Cash limit", "fail") in checks(over, "team_a")
    assert over["trade_rules"]["status"] == "not_allowed"
    assert "can send $1.145M more" in over["trade_rules"]["team_a"][0]["detail"]
    got = run(minimal_pool_df, side("BOS", 101, cash=[(4.0, None)]), side("CHA", 202))
    assert checks(got, "team_a") == [("Hard cap from sending cash", "note")]
    assert checks(got, "team_b") == [("Cash limit", "fail")]
    assert ("Cash limit", "unchecked") in checks(
        run(minimal_pool_df, side("BOS", 101, cash=[(1.0, None)]), side("CHA", 202), day=date(2027, 7, 2)), "team_a"
    )


def test_no_cash_from_a_team_over_the_second_apron(minimal_pool_df):
    def nyk(room, **extra):
        sender = side("NYK", 101, cash=[(1.0, None)], salary_bracket="auto", first_apron_room_mm=room, **extra)
        return checks(run(minimal_pool_df, sender, side("BOS", 202)), "team_a")

    assert nyk(-20.0) == [("Cash over the second apron", "fail")]
    assert nyk(-5.0) == [("Hard cap from sending cash", "note")]
    assert nyk(-5.0, hard_cap="second") == []


def test_two_teams_must_each_send_something_that_counts(minimal_pool_df):
    def other(**kw):
        out = run(minimal_pool_df, side("OKC", 101), side("SAS", **kw))
        return [status for rule, status in checks(out, "team_b") if rule == "Sending something back"]

    assert other() == ["condition"]
    assert other(cash=[(0.1, None)]) == ["condition"]
    assert other(cash=[(0.11, None)]) == []
    assert other(rights=[(NEW_RIGHTS, None)]) == []
    assert other(rights=[(OLD_RIGHTS, None)]) == ["undecided"]
    assert other(picks=["swap_2027_favorable"]) == []


def test_cash_or_rights_link_a_third_team(minimal_pool_df):
    def third(**kw):
        out = run(minimal_pool_df, side("OKC", 101, "DET"), side("DET", 202, "OKC"), side("SAS", 606, "DET", **kw))
        return [[s for r, s in checks(out, f"team_{k}") if r == "Dealing with two other teams"] for k in "abc"]

    assert third() == [["condition"], [], ["condition"]]
    assert third(cash=[(1.1, "OKC")]) == [[], [], []]
    assert third(cash=[(1.0, "OKC")]) == [["condition"], [], ["condition"]]
    assert third(rights=[(NEW_RIGHTS, "OKC")]) == [[], [], []]
    assert third(rights=[(OLD_RIGHTS, "OKC")]) == [["undecided"], [], ["undecided"]]


def test_sure_prospects_are_from_the_last_three_drafts():
    assert is_sure_prospect(2024, DAY) and not is_sure_prospect(2023, DAY)
    assert not is_sure_prospect(2024, date(2027, 7, 1))


@pytest.mark.parametrize(
    "sent, message",
    [
        ({"rights": [("rights_2022_2_16", None)]}, "SAS does not hold Ismael Kamagate"),
        ({"rights": [("nope", None)]}, "Unknown draft rights"),
        ({"rights": [(NEW_RIGHTS, None)] * 2}, "twice"),
        ({"cash": [(1.0, "MIA")]}, "cannot go from SAS to MIA"),
        ({"cash": [(float("nan"), None)]}, "above zero"),
    ],
)
def test_impossible_items_are_refused(minimal_pool_df, sent, message):
    with pytest.raises(ValueError, match=message):
        run(minimal_pool_df, side("OKC", 101), side("SAS", 202, **sent))


def test_api(minimal_pool_df):
    app.dependency_overrides[get_player_pool] = lambda: minimal_pool_df
    try:
        client = TestClient(app)
        got = client.get("/api/cash-and-rights", params={"team": "CLE", "league_year": 2027}).json()
        assert got["cash"]["can_send_mm"] == 1.145
        assert "rights_2022_2_16" in [r["id"] for r in got["draft_rights"]]
        assert client.get("/api/cash-and-rights", params={"team": "CLE", "league_year": 2026}).json()["cash"] is None
        body = {"league_year": 2027, "team_a": side("OKC", 101), "team_b": side("CLE", cash=[(1.0, None)])}
        out = client.post("/api/analyze", json=body)
        assert out.status_code == 200, out.text
        body["team_b"]["cash"][0]["amount_mm"] = 0
        assert client.post("/api/analyze", json=body).status_code == 422
    finally:
        app.dependency_overrides.clear()
