"""Integration-style tests for trade resolution and analysis (deterministic fixture pool)."""

import pandas as pd
import pytest

from picks import PICK_FUTURE_DECAY, resolve_pick
from trade_logic import analyze_trade, find_player_row


def test_find_player_by_player_id(minimal_pool_df: pd.DataFrame):
    row = find_player_row(minimal_pool_df, "", None, 202)
    assert row["player_name"] == "Bob Ball"
    assert row["team"] == "BBB"


def test_find_player_unknown_raises(minimal_pool_df: pd.DataFrame):
    with pytest.raises(ValueError, match="not found"):
        find_player_row(minimal_pool_df, "Nobody Here", None, None)


def test_find_player_duplicate_name_prefers_team_hint(minimal_pool_df: pd.DataFrame):
    row = find_player_row(minimal_pool_df, "Carl Clone", "BBB", None)
    assert int(row["player_id"]) == 404
    row_a = find_player_row(minimal_pool_df, "Carl Clone", "AAA", None)
    assert int(row_a["player_id"]) == 303


def test_find_player_duplicate_name_first_match_without_team(minimal_pool_df: pd.DataFrame):
    """Documented behavior: ambiguous name resolves to first dataframe match."""
    row = find_player_row(minimal_pool_df, "Carl Clone", None, None)
    assert int(row["player_id"]) == 303


def test_unknown_pick_raises(minimal_pool_df: pd.DataFrame):
    body = {
        "label": "A",
        "salary_bracket": "below_first_apron",
        "players": [{"player_id": 101, "query": ""}],
        "picks": ["not_a_real_pick"],
    }
    with pytest.raises(ValueError, match="Unknown pick"):
        analyze_trade(
            minimal_pool_df,
            body,
            {
                "label": "B",
                "salary_bracket": "below_first_apron",
                "players": [{"player_id": 202, "query": ""}],
                "picks": [],
            },
            league_year=2026,
        )


def test_resolve_pick_future_discount():
    r_same = resolve_pick("2027_1st_unprotected", league_year=2027)
    r_ahead = resolve_pick("2027_1st_unprotected", league_year=2026)
    assert r_ahead["trade_value"] == pytest.approx(r_same["trade_value"] * PICK_FUTURE_DECAY)


def test_analyze_trade_balanced_salary_legal(minimal_pool_df: pd.DataFrame, minimal_trade_request_balanced: dict):
    out = analyze_trade(
        minimal_pool_df,
        minimal_trade_request_balanced["team_a"],
        minimal_trade_request_balanced["team_b"],
        league_year=minimal_trade_request_balanced["league_year"],
    )
    assert out["salary"]["trade_legal"] is True
    assert out["salary"]["team_a_ok"] is True
    assert out["salary"]["team_b_ok"] is True
    assert out["team_a_label"] == "AAA"
    assert "profiles" in out and len(out["profiles"]) == 2
    assert "trade_value" in out and "team_a_total" in out["trade_value"]
    assert "charts" in out and "bar" in out["charts"] and "radar" in out["charts"]
    assert "verdict" in out
    assert "balance_suggestions" in out


def test_analyze_trade_second_apron_fails(minimal_pool_df: pd.DataFrame, minimal_trade_request_salary_fail: dict):
    out = analyze_trade(
        minimal_pool_df,
        minimal_trade_request_salary_fail["team_a"],
        minimal_trade_request_salary_fail["team_b"],
        league_year=minimal_trade_request_salary_fail["league_year"],
    )
    assert out["salary"]["trade_legal"] is False
    assert out["verdict"]["salary_cap_note"]  # non-empty failure note


def _side(label: str, bracket: str, *players: tuple[int, float]) -> dict:
    """Players given as (player_id, matching salary in $M)."""
    return {
        "label": label,
        "salary_bracket": bracket,
        "players": [{"player_id": pid, "query": "", "match_salary_mm": mm} for pid, mm in players],
        "picks": [],
    }


def _salary_tips(out: dict) -> list[dict]:
    return [s for s in out["balance_suggestions"] if s["category"] == "salary"]


def test_second_apron_okc_cannot_send_sga_for_mitchell(minimal_pool_df: pd.DataFrame):
    out = analyze_trade(
        minimal_pool_df,
        _side("OKC", "second_apron", (101, 38.33305)),
        _side("CLE", "second_apron", (202, 46.3941)),
        league_year=2026,
    )
    sal = out["salary"]
    assert sal["trade_legal"] is False
    assert sal["team_a_ok"] is False
    assert sal["team_b_ok"] is True
    assert sal["team_a_max_incoming_mm"] == pytest.approx(38.33)
    tips = _salary_tips(out)
    assert len(tips) == 1
    assert tips[0]["title"].startswith("OKC takes back too much salary")
    assert "Take back ~$8.1M less or send ~$8.1M more" in tips[0]["detail"]


def test_tip_amounts_below_first_apron(minimal_pool_df: pd.DataFrame):
    # 30M out allows 38.527M in. Taking back 60M needs (60 - 0.25) / 1.25 = 47.8M out.
    out = analyze_trade(
        minimal_pool_df,
        _side("AAA", "below_first_apron", (101, 30.0)),
        _side("BBB", "below_first_apron", (202, 60.0)),
        league_year=2026,
    )
    assert "Take back ~$21.5M less or send ~$17.8M more" in _salary_tips(out)[0]["detail"]


def test_second_apron_tip_explains_combining_salaries(minimal_pool_df: pd.DataFrame):
    out = analyze_trade(
        minimal_pool_df,
        _side("AAA", "second_apron", (101, 20.0), (303, 20.0)),
        _side("BBB", "below_first_apron", (202, 35.0)),
        league_year=2026,
    )
    assert out["salary"]["team_a_ok"] is False
    assert out["salary"]["team_b_ok"] is True
    assert "can't combine salaries" in _salary_tips(out)[0]["title"]


def test_match_salary_override_for_aggregation(minimal_pool_df: pd.DataFrame):
    """Optional match_salary_mm replaces cap hit for aggregation only."""
    team_a = {
        "label": "A",
        "salary_bracket": "below_first_apron",
        "players": [{"player_id": 101, "query": "", "match_salary_mm": 60.0}],
        "picks": [],
    }
    team_b = {
        "label": "B",
        "salary_bracket": "below_first_apron",
        "players": [{"player_id": 202, "query": ""}],
        "picks": [],
    }
    out = analyze_trade(minimal_pool_df, team_a, team_b, league_year=2026)
    prof = {p["player_name"]: p for p in out["profiles"]}
    assert prof["Alice Ace"]["salary_mm"] == pytest.approx(40.0)
    assert prof["Alice Ace"]["aggregation_salary_mm"] == pytest.approx(60.0)
    # B sends 35M, so taking back 60M is too much; A sheds salary, which is fine.
    assert out["salary"]["team_a_ok"] is True
    assert out["salary"]["team_b_ok"] is False
