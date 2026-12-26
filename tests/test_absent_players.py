"""Players under contract who have not played this season."""

import pandas as pd
import pytest

from cap_sheet import DATA
from tests.minimal_pool_data import MINIMAL_PLAYER_ROWS
from trade_logic import analyze_trade, load_player_pool
from value_stats import absent_players

ROWS = pd.DataFrame(MINIMAL_PLAYER_ROWS)


@pytest.fixture
def data_dir(tmp_path):
    rows = ROWS.assign(games_played=41)
    rows.to_csv(tmp_path / "players.csv", index=False)
    star = rows.iloc[0].to_dict()
    away = pd.DataFrame(
        [
            {**star, "player_id": 901, "player_name": "Away Star", "games_played": 60},
            {**star, "player_id": 902, "player_name": "Away Twoway", "salary_2023_24": None},
            {**star, "player_name": "Back Already"},
        ]
    ).assign(stats_season="2025-26", contract_type=["standard", "two-way", "standard"])
    away.to_csv(tmp_path / "absent_players.csv", index=False)
    return tmp_path


def test_last_season_counts_for_the_same_share_of_games(data_dir):
    out = absent_players(pd.read_csv(data_dir / "players.csv"), data_dir / "players.csv")
    assert dict(zip(out["player_name"], out["games_played"]))["Away Star"] == 30.0  # 60 x 41/82


def test_someone_who_has_played_again_is_not_listed_twice(data_dir):
    pool = load_player_pool(data_dir / "players.csv")
    assert pool["player_id"].is_unique
    assert "Back Already" not in set(pool["player_name"])


def test_absent_player_can_be_traded_and_is_labelled(data_dir):
    pool = load_player_pool(data_dir / "players.csv").set_index("player_name")
    assert bool(pool.loc["Away Twoway", "two_way"]) and not bool(pool.loc["Away Star", "two_way"])
    out = analyze_trade(
        pool.reset_index(),
        {"label": "AAA", "players": [{"player_id": 901}]},
        {"label": "BBB", "players": [{"player_id": 202}]},
        league_year=2027,
    )
    seasons = {p["player_name"]: p["stats_season"] for p in out["profiles"]}
    assert seasons.pop("Away Star") == "2025-26" and set(seasons.values()) == {None}


def test_bundled_rows_are_complete():
    away = pd.read_csv(DATA / "absent_players.csv")
    pool = load_player_pool().set_index("player_id")
    assert set(away["player_id"]) <= set(pool.index)
    assert away[["team", "age", "pie", "source", "as_of"]].notna().all(axis=None)
    assert (away["salary_2023_24"].isna() == away["contract_type"].eq("two-way")).all()
    assert pool.loc[away["player_id"], "ml_value_score"].notna().all()
