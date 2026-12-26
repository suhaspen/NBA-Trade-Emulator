"""What every route answers for every team, checked against what the frontend relies on."""

import json
from datetime import date
from itertools import combinations

import pytest
from fastapi.testclient import TestClient

import webapp
from season_utils import nba_season_end_calendar_year
from webapp import app, get_player_pool

from tests.trade_builder import LEAGUE_YEAR, real_pool, ring, roster, side, simple_trade, teams, trade

TEAMS = teams()


@pytest.fixture(scope="module")
def client():
    app.dependency_overrides[get_player_pool] = real_pool
    yield TestClient(app)
    app.dependency_overrides.clear()


def get(client, path, **params):
    r = client.get(path, params=params)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/json"
    return r.json()


def test_all_thirty_teams_are_listed_in_order(client):
    listed = get(client, "/api/teams")["teams"]
    assert len(listed) == 30 and listed == sorted(listed)


@pytest.mark.parametrize("team", TEAMS)
def test_roster(client, team):
    players = get(client, "/api/players", team=team, roster="true")["players"]
    assert len(players) >= 10
    names = [p["player_name"] for p in players]
    assert names == sorted(names)
    assert len({p["player_id"] for p in players}) == len(players)
    for p in players:
        assert p["team"] == team
        assert 0 <= p["trade_value_score"] <= 100
        assert p["salary_mm"] is None or p["salary_mm"] > 0
        assert p["age"] is None or 18 <= p["age"] <= 45
        years = p["contract_years_remaining"]
        assert years is None or 1 <= years <= 6
        if p["salary_mm"] is None:
            assert years is None and p["two_way"]
        if "no_trade_before" in p:
            date.fromisoformat(p["no_trade_before"])


@pytest.mark.parametrize("team", TEAMS)
def test_cap_figures(client, team):
    cap = get(client, "/api/team-cap", team=team, league_year=LEAGUE_YEAR)
    assert cap["available"]
    assert cap["first_apron_mm"] < cap["second_apron_mm"]
    assert abs(cap["first_apron_room_mm"]) < 100
    assert cap["hard_cap"] in (None, "first", "second")
    assert 1 <= cap["standard_players"] <= 15
    assert len(cap["exceptions"]) <= 8
    assert cap["credit"]["name"] and cap["credit"]["url"].startswith("https://")
    date.fromisoformat(cap["as_of"])


@pytest.mark.parametrize("team", TEAMS)
def test_picks(client, team):
    answer = get(client, "/api/picks", team=team, league_year=LEAGUE_YEAR)
    ids = [p["id"] for p in answer["picks"] + answer["frozen"]]
    assert len(set(ids)) == len(ids)
    for p in answer["picks"]:
        assert p["trade_value"] >= 0 and p["year"] >= LEAGUE_YEAR
        assert p["status"] in ("clear", "swap", "uncertain", "generic") and p["status_reason"]
        if p["status"] != "generic":
            assert p["round"] == 1 and p["original_teams"] and p["holder"]
        elif p["round"] == 2:
            assert p["holder"] is None  # who owns the seconds is not in the data
    date.fromisoformat(answer["as_of"])


@pytest.mark.parametrize("team", TEAMS)
def test_every_offered_pick_right_and_exception_is_accepted_in_a_trade(client, team):
    other = "OKC" if team != "OKC" else "DEN"
    picks = get(client, "/api/picks", team=team, league_year=LEAGUE_YEAR)
    extras = get(client, "/api/cash-and-rights", team=team, league_year=LEAGUE_YEAR)
    cap = get(client, "/api/team-cap", team=team, league_year=LEAGUE_YEAR)
    fields = ("kind", "amount_mm", "prior_season", "id", "expires")
    mine = side(
        team,
        roster(team)[:1],
        salary_bracket="auto",
        first_apron_room_mm=cap["first_apron_room_mm"],
        picks=[{"id": p["id"], "to": other} for p in picks["picks"]],
        draft_rights=[{"id": r["id"], "to": other} for r in extras["draft_rights"]],
        exceptions=[{k: e[k] for k in fields} for e in cap["exceptions"]],
    )
    r = client.post("/api/analyze", json=trade(mine, side(other, roster(other)[:1])))
    assert r.status_code == 200, r.text
    states = r.json()["salary"]["team_a_exceptions"]
    assert [s["id"] for s in states] == [e["id"] for e in cap["exceptions"]]
    for p in picks["frozen"]:
        body = trade(side(team, picks=[p["id"]]), side(other, roster(other)[:1]))
        assert client.post("/api/analyze", json=body).status_code == 400


# Each team meets the next three in the list, so every team is on both sides.
@pytest.mark.parametrize("a, b", [(TEAMS[i], TEAMS[(i + n) % 30]) for i in range(30) for n in (1, 2, 3)])
def test_a_trade_between_any_two_teams_has_every_field(client, a, b):
    r = client.post("/api/analyze", json=trade(side(a, roster(a)[:2]), side(b, roster(b)[:1])))
    assert r.status_code == 200, r.text
    data = r.json()
    assert [t["label"] for t in data["teams"]] == [a, b]
    assert data["trade_rules"]["status"] in ("allowed", "conditional", "undecided", "not_allowed")
    assert len(data["profiles"]) == 3
    assert all(p["to"] == (b if p["side"] == a else a) for p in data["profiles"])
    lengths = {len(v) for v in data["charts"]["bar"]["metrics"].values()}
    assert lengths == {3} == {len(data["charts"]["bar"]["labels"])}
    for series in data["charts"]["radar"]["series"]:
        assert len(series["data"]) == len(data["charts"]["radar"]["labels"])
        assert all(-1e-6 <= v <= 100 + 1e-6 for v in series["data"])


@pytest.mark.parametrize("count", range(2, 9))
def test_two_to_eight_teams(client, count):
    data = client.post("/api/analyze", json=ring(count, 2)).json()
    keys = [t["key"] for t in data["teams"]]
    assert keys == [f"team_{c}" for c in "abcdefgh"[:count]]
    for key in keys:
        assert isinstance(data["salary"][f"{key}_ok"], bool)
        assert isinstance(data["trade_rules"][key], list)
        assert key in data["trade_rules"]["stepien"]


def test_nine_teams_are_refused(client):
    assert client.post("/api/analyze", json=ring(9, 1)).status_code == 422


def test_search_finds_part_of_a_name_in_any_case(client):
    names = lambda **q: {p["player_name"] for p in get(client, "/api/players", **q)["players"]}  # noqa: E731
    assert "Shai Gilgeous-Alexander" in names(q="gilgeous")
    assert names(q="GILGEOUS") == names(q="  gilgeous ") == names(q="gilgeous")
    assert names(q="gilgeous", team="DEN") == set()
    assert names(q="nobody by this name") == set()


def test_players_without_a_team_are_the_most_valuable_first(client):
    values = [p["trade_value_score"] for p in get(client, "/api/players")["players"]]
    assert len(values) == 120 and values == sorted(values, reverse=True)


def test_both_spellings_of_a_team_code_give_the_same_cap_sheet(client):
    for one, other in (("BRK", "BKN"), ("CHO", "CHA"), ("PHO", "PHX")):
        a, b = (get(client, "/api/team-cap", team=t, league_year=LEAGUE_YEAR) for t in (one, other))
        assert a == b and a["available"]


@pytest.mark.parametrize("path", ["/api/picks", "/api/team-cap", "/api/cash-and-rights"])
def test_without_a_season_the_current_one_is_used(client, path):
    now = nba_season_end_calendar_year()
    assert get(client, path, team="OKC") == get(client, path, team="OKC", league_year=now)


@pytest.mark.parametrize("path", ["/api/team-cap", "/api/cash-and-rights"])
def test_an_unknown_team_is_not_covered_rather_than_empty_handed(client, path):
    answer = get(client, path, team="XYZ", league_year=LEAGUE_YEAR)
    assert answer in ({"available": False}, {"draft_rights": [], "cash": None})


def test_model_summary_is_there_or_says_how_to_make_it(client, monkeypatch, tmp_path):
    assert get(client, "/api/ml-metrics")["available"] is True
    monkeypatch.setattr(webapp, "ML_METRICS_PATH", tmp_path / "none.json")
    assert get(client, "/api/ml-metrics") == {
        "available": False,
        "detail": "Run training to create artifacts/ml_metrics.json (see README).",
    }


def test_brackets_and_exceptions_describe_every_rule_a_trade_can_send(client):
    answer = get(client, "/api/cba-brackets")
    assert [b["id"] for b in answer["brackets"]] == ["below_first_apron", "first_apron", "second_apron"]
    kinds = set(json.loads(json.dumps(webapp.ExceptionInput.model_json_schema()))["properties"]["kind"]["enum"])
    assert {e["id"] for e in answer["exceptions"]} == kinds


@pytest.mark.parametrize("a, b", list(combinations(["okc", " OKC ", "OKC"], 2)))
def test_team_codes_ignore_case_and_spaces(client, a, b):
    answers = [client.post("/api/analyze", json=trade(side(t, roster("OKC")[:1]), side("DEN", roster("DEN")[:1]))) for t in (a, b)]
    statuses = [r.json()["trade_rules"]["status"] for r in answers]
    assert statuses[0] == statuses[1]


def test_no_trade_date_means_today(client):
    body = simple_trade()
    del body["trade_date"]
    assert client.post("/api/analyze", json=body).json()["trade_rules"]["trade_date"] == date.today().isoformat()
