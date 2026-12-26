"""Date-based expiry, team pick ownership, and which picks the balancing tips suggest."""

from datetime import date

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from picks import (
    CLEAR,
    OWN_FIRSTS,
    OWNERSHIP_YEARS,
    PICK_CATALOG,
    TEAM_PICKS,
    list_pick_options,
    resolve_pick,
    suggest_picks,
)
from season_utils import next_draft_year
from trade_logic import analyze_trade
from webapp import app, get_player_pool


def _ids(**kwargs) -> set[str]:
    return {r["id"] for r in list_pick_options(**kwargs)}


def _suggested(team: str, gap: float, **kwargs) -> list[str]:
    kwargs.setdefault("league_year", 2027)
    return [p["id"] for p in suggest_picks(team, gap, **kwargs)]


@pytest.mark.parametrize(
    ("day", "expected"),
    [
        (date(2026, 6, 24), 2026),  # last day of the 2026 draft
        (date(2026, 6, 25), 2027),
        (date(2026, 12, 21), 2027),
        (date(2027, 6, 1), 2027),
        (date(2027, 7, 1), 2028),  # date not announced: estimated
    ],
)
def test_next_draft_year(day, expected):
    assert next_draft_year(day) == expected


def test_picks_expire_by_date_even_for_an_old_league_year():
    before, after = date(2027, 6, 1), date(2027, 7, 1)
    assert "2027_2nd" in _ids(league_year=2027, today=before)
    assert "CHI_2027_1st" in _ids(league_year=2027, team="CHI", today=before)
    for team in (None, "CHI"):
        left = _ids(league_year=2027, team=team, today=after)
        assert left and not any("2027" in i for i in left)
    with pytest.raises(ValueError, match="already happened"):
        resolve_pick("CHI_2027_1st", league_year=2027, today=after)


def test_catalog_covers_every_tradable_draft():
    ids = _ids(league_year=2027)
    for y in range(2027, 2034):
        assert {f"{y}_1st_unprotected", f"{y}_2nd"} <= ids
    assert not any(i.startswith(("2025", "2026")) for i in ids)


def test_ownership_table_is_complete():
    assert len(OWN_FIRSTS) == 30
    assert all(len(row) == len(OWNERSHIP_YEARS) for row in OWN_FIRSTS.values())
    # No original pick can be held outright by two teams.
    clear = [
        (k.split("_via_")[-1] if "_via_" in k else p["holder"], p["draft_year"])
        for k, p in TEAM_PICKS.items()
        if p["status"] == CLEAR
    ]
    assert len(clear) == len(set(clear))


def test_team_list_uses_real_ownership_and_marks_conditional_picks():
    options = {r["id"]: r for r in list_pick_options(league_year=2027, team="DEN")}
    assert "DEN_2032_1st" not in options  # belongs to Brooklyn
    assert "2031_1st_unprotected" not in options  # generic firsts are hidden
    assert "2031_2nd" in options
    assert options["DEN_2031_1st"]["label"] == "DEN 2031 1st"
    assert "conditional" in options["DEN_2027_1st"]["label"]
    assert options["DEN_2027_1st"]["trade_value"] < 24
    assert "BKN_2032_1st_via_DEN" in _ids(league_year=2027, team="BRK")  # CSV spelling


def test_frozen_picks_are_not_offered_or_accepted():
    assert "BOS_2032_1st" not in _ids(league_year=2027, team="BOS")
    with pytest.raises(ValueError, match="frozen"):
        resolve_pick("BOS_2032_1st", league_year=2027)


@pytest.mark.parametrize("team", ["CLE", "DEN", "LAL", "MIA", "MIN"])
def test_no_suggestion_for_teams_espn_lists_with_no_tradable_first(team):
    for gap in (10, 25, 60):
        assert _suggested(team, gap) == []


def test_suggestions_match_teams_espn_lists_with_one_option():
    assert _suggested("NYK", 60) == ["NYK_2033_1st"]
    assert _suggested("PHI", 60) == ["PHI_2033_1st"]


@pytest.mark.parametrize("team", sorted(OWN_FIRSTS))
def test_suggestions_are_clear_picks_the_team_holds(team):
    for gap in (6, 15, 30, 60):
        for pick_id in _suggested(team, gap):
            assert TEAM_PICKS[pick_id]["holder"] == team
            assert TEAM_PICKS[pick_id]["status"] == CLEAR


def test_suggestions_never_empty_two_drafts_in_a_row():
    """Detroit owns only its own firsts, so no two suggested years may be adjacent."""
    years = sorted(TEAM_PICKS[i]["draft_year"] for i in _suggested("DET", 80))
    assert len(years) == 4
    assert all(b - a >= 2 for a, b in zip(years, years[1:], strict=False))


@pytest.mark.parametrize("sent", ["DET_2032_1st", "2032_1st_unprotected"])
def test_suggestions_account_for_picks_already_in_the_deal(sent):
    years = {TEAM_PICKS[i]["draft_year"] for i in _suggested("DET", 60, already_sent=[sent])}
    assert years and not years & {2031, 2032, 2033}


def test_suggestions_drop_expired_picks():
    gap = TEAM_PICKS["DET_2027_1st"]["trade_value"]
    assert "DET_2027_1st" in _suggested("DET", gap)
    late = _suggested("DET", gap, today=date(2027, 7, 1))
    assert late and "DET_2027_1st" not in late


def test_unknown_team_or_tiny_gap_gets_no_named_pick():
    assert _suggested("Team A", 30) == []
    assert _suggested("DET", 1) == []


def _value_tip(pool: pd.DataFrame, label_a: str, label_b: str) -> str:
    """Alice and Evo for Chip: side A is far ahead, so side B is the one to add picks."""
    side = {"salary_bracket": "below_first_apron", "picks": []}
    out = analyze_trade(
        pool,
        {**side, "label": label_a, "players": [{"player_id": 101}, {"player_id": 505}]},
        {**side, "label": label_b, "players": [{"player_id": 606}]},
        league_year=2027,
    )
    return next(t["detail"] for t in out["balance_suggestions"] if t["category"] == "value")


def test_tip_text_names_only_the_sending_teams_picks(minimal_pool_df):
    tip = _value_tip(minimal_pool_df, "OKC", "DET")
    assert "DET could add: DET 20" in tip
    assert "2025" not in tip and "2026 1st" not in tip


def test_tip_text_when_no_pick_can_be_named(minimal_pool_df):
    assert "No first-round pick DEN can clearly trade" in _value_tip(minimal_pool_df, "OKC", "DEN")
    generic = _value_tip(minimal_pool_df, "Team A", "Team B")
    assert "NBA team code" in generic
    assert not any(p["label"] in generic for p in PICK_CATALOG.values())


def test_api_lists_by_team_and_rejects_a_pick_the_team_does_not_hold(minimal_pool_df):
    app.dependency_overrides[get_player_pool] = lambda: minimal_pool_df
    try:
        client = TestClient(app)
        r = client.get("/api/picks", params={"league_year": 2027, "team": "PHO"})
        assert "PHX_2027_1st" in {p["id"] for p in r.json()["picks"]}
        side = {"label": "DET", "players": [{"player_id": 101}]}
        body = {
            "league_year": 2027,
            "team_a": {**side, "picks": ["CHI_2028_1st"]},
            "team_b": {**side, "label": "CHI", "players": [{"player_id": 202}]},
        }
        r = client.post("/api/analyze", json=body)
        assert r.status_code == 400
        assert "does not hold" in r.json()["detail"]
    finally:
        app.dependency_overrides.clear()
