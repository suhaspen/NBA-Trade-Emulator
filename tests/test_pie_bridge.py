"""NBA.com download parsing and the PIE-to-RAPTOR step, on made-up data only."""

import json

import numpy as np
import pandas as pd
import pytest

from history import nba_pie, sources
from ml import pie_bridge
from ml.aging_model import LAST_TRAIN_SEASON


def _reply(rows):
    return {"resultSets": [{"headers": list(nba_pie.COLUMNS), "rowSet": rows}]}


ROW = [2544, "A", 1, 37.0, 56, 37.2, 0.18, 2.0, 112.0, 110.0, 0.61]


def test_season_id():
    assert [nba_pie.season_id(y) for y in (1997, 2000, 2022)] == ["1996-97", "1999-00", "2021-22"]


def test_reply_becomes_a_table():
    df = nba_pie.tidy_season(_reply([ROW]), 2022)
    assert df.loc[0, ["nba_id", "season", "pie"]].tolist() == [2544, 2022, 0.18]


@pytest.mark.parametrize("rows", [[], [ROW, ROW], [ROW[:5] + [2083.0] + ROW[6:]]])
def test_bad_replies_are_rejected(rows):
    with pytest.raises(ValueError):
        nba_pie.tidy_season(_reply(rows), 2022)


def test_browser_file_is_imported(tmp_path):
    source = tmp_path / "pie_seasons.json"
    source.write_text(json.dumps({"2021": _reply([ROW]), "2022": _reply([ROW])}))
    nba_pie.import_json(source, tmp_path / "nba")
    assert nba_pie.load(tmp_path / "nba")["season"].tolist() == [2021, 2022]


def test_saved_seasons_are_not_requested_again(tmp_path, monkeypatch):
    nba_pie.save(nba_pie.tidy_season(_reply([ROW]), 2022), 2022, tmp_path)
    monkeypatch.setattr(nba_pie.httpx.Client, "get", lambda *a, **k: pytest.fail("made a request"))
    nba_pie.download([2022], tmp_path)


def test_ids_shared_by_two_players_are_dropped():
    pairs = [("a/a01", "1"), ("b/b01", "2"), ("c/c01", "2")]
    out = sources.tidy_ids([{"bref": {"value": b}, "nba": {"value": n}} for b, n in pairs])
    assert out["player_id"].tolist() == ["a01"]


def test_features_exist_in_the_app_pool():
    pool = pd.read_csv(sources.ROOT / "data" / "players.csv", nrows=1)
    needed = {c for cols in pie_bridge.FEATURE_SETS.values() for c in cols if not c.startswith("team_")} | {"games_played", "team"}
    assert needed <= set(pool.columns)


@pytest.fixture(scope="module")
def made_up():
    """Real RAPTOR rows with invented NBA.com stats that are RAPTOR plus noise."""
    raptor, ids = pd.read_csv(sources.RAPTOR_CSV), pd.read_csv(sources.IDS_CSV)
    r = raptor[(raptor["season"] >= 1997) & (raptor["mp_regular"] > 0)].merge(ids, on="player_id")
    rng = np.random.default_rng(0)
    drift = (r["season"] - 1997) * 0.001  # league-wide drift that must not look like talent
    pie = pd.DataFrame({
        "nba_id": r["nba_id"], "season": r["season"], "player_name": r["player_name"], "age": 25,
        "team": r["nba_id"] % 30,
        "games_played": 50, "min_per_game": r["mp_regular"] / 50,
        "pie": 0.1 + 0.01 * r["raptor_total"] + drift + rng.normal(0, 0.01, len(r)),
        "net_rating": 0.0, "off_rating": 110.0, "def_rating": 110.0, "ts_pct": 0.55,
    })
    return pie, raptor, ids


def test_check_reports_full_match_and_agreeing_minutes(made_up):
    out = nba_pie.check(*made_up)
    assert len(out) == 26
    assert (out["matched"] == out["nba_players"]).all()
    assert out["minutes_disagree"].sum() == 0


def test_estimates_do_not_use_ratings_after_the_training_seasons(made_up):
    """Changing later RAPTOR must not change any estimate the forecast test relies on."""
    pie, raptor, ids = made_up
    changed = raptor.copy()
    changed.loc[changed["season"] > LAST_TRAIN_SEASON, "raptor_total"] += 50
    chosen = {"model": "ridge", "features": "pie_only", "first_season": 1997}
    before, after = (
        pie_bridge.estimated_history(pie, r, ids, chosen, LAST_TRAIN_SEASON) for r in (raptor, changed)
    )
    pd.testing.assert_frame_equal(before, after)


def test_bridge_recovers_a_known_relation(made_up):
    test = pie_bridge.run(pie_bridge.training_rows(*made_up))["test"]
    assert test["model"]["mae"] < 0.5 * test["league_average"]["mae"]
    assert abs(test["model"]["bias"]) < 0.2


def test_teammate_ratings_leave_the_player_out():
    df = pd.DataFrame({
        "season": 2020, "team": ["A", "A", "A", "B"], "games_played": 10, "min_per_game": [10.0, 10, 20, 40],
        "pie": 0.1, "off_rating": [100.0, 110, 120, 105], "def_rating": 100.0, "ts_pct": 0.5,
    })
    out = pie_bridge.relative_to_season(df)
    own_scale = out["off_rating"] - df["off_rating"]
    assert (out["team_off_rating"] - own_scale)[0] == pytest.approx((110 * 10 + 120 * 20) / 30)
    assert out["team_off_rating"][3] == 0.0  # nobody else on B
