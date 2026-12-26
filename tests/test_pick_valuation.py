"""
End-to-end draft-pick valuation through analyze_trade.

Covers the pick-row construction and pick totals that the rest of the suite only
reached via the unknown-pick error path.
"""

from datetime import date

import pandas as pd
import pytest

import picks as picks_mod
from picks import PICK_CATALOG, PICK_FUTURE_DECAY, resolve_pick
from trade_logic import analyze_trade


def _side(label: str, player_ids: list[int], pick_ids: list[str], bracket: str = "below_first_apron") -> dict:
    return {
        "label": label,
        "salary_bracket": bracket,
        "players": [{"player_id": pid, "query": ""} for pid in player_ids],
        "picks": pick_ids,
    }


def test_picks_only_trade_totals(minimal_pool_df: pd.DataFrame, set_today):
    """Picks on both sides, no players: totals come entirely from the pick catalog."""
    set_today(date(2025, 1, 15))
    a_picks = ["2026_1st_unprotected", "2026_2nd"]
    b_picks = ["2027_1st_unprotected"]
    out = analyze_trade(
        minimal_pool_df, _side("AAA", [], a_picks), _side("BBB", [], b_picks), league_year=2026
    )

    exp_a = sum(resolve_pick(p, league_year=2026)["trade_value"] for p in a_picks)
    exp_b = sum(resolve_pick(p, league_year=2026)["trade_value"] for p in b_picks)

    tv = out["trade_value"]
    assert tv["team_a_from_picks"] == pytest.approx(exp_a, abs=0.01)
    assert tv["team_b_from_picks"] == pytest.approx(exp_b, abs=0.01)
    assert tv["team_a_from_players"] == 0.0
    assert tv["team_b_from_players"] == 0.0
    assert tv["team_a_total"] == pytest.approx(exp_a, abs=0.01)
    assert tv["surplus_for_team_a"] == pytest.approx(exp_a - exp_b, abs=0.01)

    # Picks carry no salary, so a pick-for-pick deal always clears the band.
    assert out["salary"]["team_a_outgoing_mm"] == 0.0
    assert out["salary"]["team_b_outgoing_mm"] == 0.0
    assert out["salary"]["trade_legal"] is True

    profiles = out["profiles"]
    assert len(profiles) == 3
    assert all(p["asset_type"] == "pick" for p in profiles)
    assert all(p["salary_mm"] == 0.0 for p in profiles)
    # Picks have no player stats to report.
    assert all(p["talent_score"] is None and p["contract_value_score"] is None for p in profiles)


def test_future_discount_applied_across_years(minimal_pool_df: pd.DataFrame):
    """The same pick is worth progressively less the further out the draft year is."""
    pick = "2028_1st_unprotected"
    totals = {}
    for ly in (2026, 2027, 2028):
        out = analyze_trade(
            minimal_pool_df, _side("AAA", [], [pick]), _side("BBB", [101], []), league_year=ly
        )
        totals[ly] = out["trade_value"]["team_a_from_picks"]

    base = float(PICK_CATALOG[pick]["trade_value"])
    assert totals[2028] == pytest.approx(base, abs=0.01)
    assert totals[2027] == pytest.approx(base * PICK_FUTURE_DECAY, abs=0.01)
    assert totals[2026] == pytest.approx(base * PICK_FUTURE_DECAY**2, abs=0.01)
    assert totals[2026] < totals[2027] < totals[2028]


def test_picks_and_players_in_the_same_trade(minimal_pool_df: pd.DataFrame):
    """Package total is players plus picks, and salary ignores the picks."""
    out = analyze_trade(
        minimal_pool_df,
        _side("AAA", [101], ["2027_1st_unprotected", "2027_2nd"]),
        _side("BBB", [202], []),
        league_year=2026,
    )

    tv = out["trade_value"]
    exp_picks = sum(
        resolve_pick(p, league_year=2026)["trade_value"]
        for p in ("2027_1st_unprotected", "2027_2nd")
    )
    assert tv["team_a_from_picks"] == pytest.approx(exp_picks, abs=0.01)
    assert tv["team_a_from_players"] > 0
    assert tv["team_a_total"] == pytest.approx(
        tv["team_a_from_players"] + tv["team_a_from_picks"], abs=0.01
    )

    # Alice is 40M, Bob 35M; the picks must not inflate outgoing salary.
    assert out["salary"]["team_a_outgoing_mm"] == pytest.approx(40.0, abs=0.01)
    assert out["salary"]["team_b_outgoing_mm"] == pytest.approx(35.0, abs=0.01)

    kinds = [p["asset_type"] for p in out["profiles"]]
    assert kinds.count("player") == 2
    assert kinds.count("pick") == 2
    # Only players appear in the comparison bar chart.
    assert len(out["charts"]["bar"]["labels"]) == 2


def test_picks_swing_the_verdict(minimal_pool_df: pd.DataFrame, set_today):
    """Adding picks to the lighter side moves the verdict, which is the feature's point."""
    set_today(date(2025, 1, 15))
    without = analyze_trade(
        minimal_pool_df, _side("AAA", [303], []), _side("BBB", [505], []), league_year=2026
    )
    with_picks = analyze_trade(
        minimal_pool_df,
        _side("AAA", [303], ["2026_1st_unprotected", "2027_1st_unprotected"]),
        _side("BBB", [505], []),
        league_year=2026,
    )
    assert with_picks["trade_value"]["surplus_for_team_a"] > without["trade_value"]["surplus_for_team_a"]


def test_pick_value_is_identical_on_either_side(minimal_pool_df: pd.DataFrame):
    """Valuation must not depend on which side sends the pick."""
    p = "2027_1st_unprotected"
    a_side = analyze_trade(
        minimal_pool_df, _side("AAA", [], [p]), _side("BBB", [], []), league_year=2026
    )
    b_side = analyze_trade(
        minimal_pool_df, _side("AAA", [], []), _side("BBB", [], [p]), league_year=2026
    )
    assert a_side["trade_value"]["team_a_from_picks"] == pytest.approx(
        b_side["trade_value"]["team_b_from_picks"]
    )


def test_decay_constant_is_read_at_import_time(monkeypatch, minimal_pool_df: pd.DataFrame):
    """
    PICK_FUTURE_DECAY is bound at import, so setting the env var later has no effect.
    Documenting this so nobody assumes the env var is live-configurable.
    """
    monkeypatch.setenv("PICK_FUTURE_DECAY", "0.10")
    unchanged = resolve_pick("2028_1st_unprotected", league_year=2026)["trade_value"]
    assert unchanged == pytest.approx(10.5 * PICK_FUTURE_DECAY**2, abs=0.01)

    # Patching the module attribute is the way that actually works.
    monkeypatch.setattr(picks_mod, "PICK_FUTURE_DECAY", 0.5)
    changed = resolve_pick("2028_1st_unprotected", league_year=2026)["trade_value"]
    assert changed == pytest.approx(10.5 * 0.25, abs=0.01)


def test_ml_totals_include_picks_at_heuristic_value(monkeypatch, tmp_path):
    """
    With ML scores loaded, players switch to ml_value_score but picks keep their catalog
    value in both totals. Documented in the README; asserted here because the ML branch
    computes package totals separately.
    """
    from tests.minimal_pool_data import MINIMAL_PLAYER_ROWS
    from trade_logic import enrich_player_pool

    scores = tmp_path / "ml.csv"
    scores.write_text(
        "player_id,ml_pie_predicted,ml_value_score\n101,3.0,95.0\n202,2.0,55.0\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("TRADE_EMULATOR_ML_SCORES", str(scores))
    pool = enrich_player_pool(pd.DataFrame(MINIMAL_PLAYER_ROWS))

    out = analyze_trade(
        pool, _side("AAA", [101], ["2027_1st_unprotected"]), _side("BBB", [202], []), league_year=2026
    )
    tv = out["trade_value"]
    pick_tv = resolve_pick("2027_1st_unprotected", league_year=2026)["trade_value"]

    assert out["meta"]["ml_scores_loaded"] is True
    assert tv["team_a_from_players_ml"] == pytest.approx(95.0)
    assert tv["team_a_total_ml"] == pytest.approx(95.0 + pick_tv, abs=0.01)
    assert tv["team_b_total_ml"] == pytest.approx(55.0)
    # The heuristic total uses the same pick value, not a rescaled one.
    assert tv["team_a_from_picks"] == pytest.approx(pick_tv, abs=0.01)


def test_expired_pick_is_rejected(minimal_pool_df: pd.DataFrame):
    """
    A pick whose draft has already happened is not a tradeable asset.

    Previously resolve_pick floored the discount with max(0, draft_year - league_year), so
    an expired pick kept full catalog value while list_pick_options hid it — at
    league_year=2027 an already-drafted 2025 first was worth 30.0, outranking the best
    genuinely available asset (2027 1st, 24.0). Both paths now enforce the same rule.
    """
    from picks import list_pick_options

    offered = {r["id"] for r in list_pick_options(league_year=2027)}
    assert "2025_1st_unprotected" not in offered, "a 2025 pick should not be offered in 2027"

    with pytest.raises(ValueError, match="already happened"):
        resolve_pick("2025_1st_unprotected", league_year=2027)

    with pytest.raises(ValueError, match="already happened"):
        analyze_trade(
            minimal_pool_df,
            _side("AAA", [], ["2025_1st_unprotected"]),
            _side("BBB", [], []),
            league_year=2027,
        )


def test_expired_pick_error_names_the_pick_and_year(minimal_pool_df: pd.DataFrame):
    """The message has to be actionable, not just a type."""
    with pytest.raises(ValueError) as exc:
        resolve_pick("2026_2nd", league_year=2028)
    msg = str(exc.value)
    assert "2026_2nd" in msg
    assert "2028" in msg
    assert "/api/picks?league_year=2028" in msg


def test_pick_for_current_league_year_is_valid(minimal_pool_df: pd.DataFrame, set_today):
    """
    Boundary: draft_year == league_year is NOT expired.

    years_ahead is 0, so the pick keeps full catalog value and must not be rejected. This
    is the case most likely to break when adding the expiry check.
    """
    set_today(date(2025, 1, 15))
    for ly, pid, expected in [
        (2025, "2025_1st_unprotected", 15.0),
        (2026, "2026_1st_unprotected", 13.5),
        (2027, "2027_1st_unprotected", 12.0),
        (2028, "2028_1st_unprotected", 10.5),
    ]:
        r = resolve_pick(pid, league_year=ly)
        assert r["trade_value"] == pytest.approx(expected, abs=0.01), f"{pid} at ly={ly}"
        assert pid in {o["id"] for o in picks_mod.list_pick_options(league_year=ly)}

        out = analyze_trade(
            minimal_pool_df, _side("AAA", [], [pid]), _side("BBB", [], []), league_year=ly
        )
        assert out["trade_value"]["team_a_from_picks"] == pytest.approx(expected, abs=0.01)


def test_expired_pick_returns_400_not_500(minimal_pool_df: pd.DataFrame):
    """ValueError must reach the HTTP layer as a 400, matching the unknown-pick path."""
    from fastapi.testclient import TestClient

    from webapp import app, get_player_pool

    app.dependency_overrides[get_player_pool] = lambda: minimal_pool_df
    try:
        client = TestClient(app)
        body = {
            "league_year": 2027,
            "team_a": {
                "label": "AAA",
                "salary_bracket": "below_first_apron",
                "players": [{"player_id": 101, "query": ""}],
                "picks": ["2025_1st_unprotected"],
            },
            "team_b": {
                "label": "BBB",
                "salary_bracket": "below_first_apron",
                "players": [{"player_id": 202, "query": ""}],
                "picks": [],
            },
        }
        r = client.post("/api/analyze", json=body)
        assert r.status_code == 400, r.text
        detail = r.json()["detail"]
        assert "2025_1st_unprotected" in detail
        assert "2027" in detail
    finally:
        app.dependency_overrides.clear()
