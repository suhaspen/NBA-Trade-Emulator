"""A missing salary is reported as unknown, never counted as $0."""

import json

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from tests.minimal_pool_data import MINIMAL_PLAYER_ROWS
from trade_logic import analyze_trade, enrich_player_pool, load_player_pool
from webapp import app, get_player_pool


@pytest.fixture(params=[None, 0.0], ids=["blank", "zero"])
def pool(request) -> pd.DataFrame:
    """Alice Ace (101) has no salary on file."""
    rows = [dict(r) for r in MINIMAL_PLAYER_ROWS]
    rows[0]["salary_2023_24"] = request.param
    return enrich_player_pool(pd.DataFrame(rows))


def _side(label: str, *players: dict) -> dict:
    return {"label": label, "salary_bracket": "below_first_apron", "players": list(players), "picks": []}


ALICE = {"player_id": 101, "query": ""}
BOB = {"player_id": 202, "query": ""}
CARL = {"player_id": 303, "query": ""}


def test_pool_keeps_unknown_salary_as_nan(pool):
    assert pool["salary_mm"].isna().tolist() == [True, False, False, False, False, False]
    assert pool["trade_value_score"].notna().all()


@pytest.mark.parametrize("unknown_on_a", [True, False])
def test_trade_is_undecided_not_passed_or_failed(pool, unknown_on_a):
    with_alice, other = _side("AAA", ALICE, CARL), _side("BBB", BOB)
    sides = (with_alice, other) if unknown_on_a else (other, with_alice)
    out = analyze_trade(pool, *sides, league_year=2026)
    sal = out["salary"]
    assert sal["trade_legal"] is None
    assert sal["team_a_ok"] is None and sal["team_b_ok"] is None
    side, foe = ("a", "b") if unknown_on_a else ("b", "a")
    assert sal[f"team_{side}_unknown_salaries"] == ["Alice Ace"]
    assert sal[f"team_{foe}_unknown_salaries"] == []
    assert sal[f"team_{side}_outgoing_mm"] == 8.0  # Carl only
    assert sal[f"team_{side}_max_incoming_mm"] is None
    assert sal[f"team_{foe}_max_incoming_mm"] is not None
    assert "Alice Ace" in out["verdict"]["salary_cap_note"]
    assert sal["team_a_rules"] == sal["team_b_rules"] == []  # no rule was passed or broken
    assert out["balance_suggestions"][0]["title"] == "Salary check not possible"
    assert not any("too much salary" in s["title"] for s in out["balance_suggestions"])


def test_match_salary_override_decides_the_check(pool):
    a = _side("AAA", {**ALICE, "match_salary_mm": 36.0})
    out = analyze_trade(pool, a, _side("BBB", BOB), league_year=2026)
    assert out["salary"]["trade_legal"] is True
    assert out["salary"]["team_a_unknown_salaries"] == []
    assert out["profiles"][0]["salary_known"] is False


def test_api_sends_null_for_unknown_salary(pool):
    app.dependency_overrides[get_player_pool] = lambda: pool
    try:
        client = TestClient(app)
        listed = client.get("/api/players", params={"team": "AAA", "roster": True}).json()["players"]
        r = client.post(
            "/api/analyze",
            json={"league_year": 2026, "team_a": _side("AAA", ALICE), "team_b": _side("BBB", BOB)},
        )
    finally:
        app.dependency_overrides.clear()
    assert {p["player_name"]: p["salary_mm"] for p in listed}["Alice Ace"] is None
    assert r.status_code == 200, r.text
    alice = r.json()["profiles"][0]
    assert alice["salary_mm"] is None and alice["aggregation_salary_mm"] is None
    assert alice["salary_known"] is False
    assert alice["contract_years_remaining"] is None
    assert r.json()["charts"]["bar"]["metrics"]["Salary ($M)"] == [None, 35.0]


def test_season_config_reports_the_data_season(tmp_path, monkeypatch):
    monkeypatch.setenv("TRADE_EMULATOR_DATA", str(tmp_path / "players.csv"))
    client = TestClient(app)
    assert client.get("/api/season-config").json()["stats_season"] is None
    (tmp_path / "season.json").write_text(json.dumps({"stats_season": "2025-26", "salary_season": "2024-25"}))
    body = client.get("/api/season-config").json()
    assert (body["stats_season"], body["salary_season"]) == ("2025-26", "2024-25")


def test_two_way_player_needs_no_matching_salary(tmp_path):
    rows = [dict(r) for r in MINIMAL_PLAYER_ROWS]
    rows[0]["salary_2023_24"] = None
    pd.DataFrame(rows).to_csv(tmp_path / "players.csv", index=False)
    note = pd.DataFrame([{"player_name": "Alice Ace", "team": "AAA", "reason": "two-way contract, no salary listed"}])
    note.to_csv(tmp_path / "unknown_salaries.csv", index=False)
    pool = load_player_pool(tmp_path / "players.csv")
    assert pool["two_way"].tolist() == [True] + [False] * (len(rows) - 1)

    out = analyze_trade(pool, _side("AAA", ALICE, CARL), _side("BBB", BOB), league_year=2026)
    without = analyze_trade(pool, _side("AAA", CARL), _side("BBB", BOB), league_year=2026)
    assert out["salary"]["team_a_unknown_salaries"] == []
    assert out["salary"]["trade_legal"] == without["salary"]["trade_legal"] is not None
    assert out["salary"]["team_a_outgoing_mm"] == without["salary"]["team_a_outgoing_mm"]
    assert out["profiles"][0]["two_way"] is True and out["profiles"][0]["salary_mm"] is None


def test_bundled_pool_has_only_tradable_players_with_known_pay():
    pool = load_player_pool()
    assert not pool["player_name"].isin(["Mason Plumlee", "Tony Bradley", "Lawson Lovering"]).any()
    assert pool["player_id"].is_unique and list(pool.index) == list(range(len(pool)))
    paid = pool["salary_mm"].notna()
    assert (paid | pool["two_way"]).all()
    pay = pool.set_index("player_name")["salary_mm"]
    assert (pay["Quenton Jackson"], pay["Dylan Cardwell"], pay["Blake Wesley"]) == (2.58, 2.15, 1.6)


def test_unknown_salary_leaves_no_note_on_the_tier_after_the_trade(pool):
    exceptions = [{"id": "old", "kind": "trade_exception", "amount_mm": 5.0, "prior_season": True}]
    over = {"salary_bracket": "auto", "first_apron_room_mm": -5.0, "exceptions": exceptions}
    out = analyze_trade(pool, _side("AAA", ALICE) | over, _side("BBB", BOB) | over, league_year=2027)
    assert out["salary"]["team_a_notes"] == out["salary"]["team_b_notes"] == []
    known = analyze_trade(pool, _side("AAA", CARL) | over, _side("BBB", BOB) | over, league_year=2027)
    assert "Tier: about" in known["salary"]["team_a_notes"][0]
