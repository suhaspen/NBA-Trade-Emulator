"""Many requests at once, and data files that change, go missing or are damaged while the app runs."""

import json
import os
import random
import shutil
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

import trade_rules
import webapp
from cap_sheet import DATA, team_cap_inputs
from cash_rights import cash_used, load_rights
from trade_rules import load_restrictions
from webapp import app

from tests.trade_builder import LEAGUE_YEAR, known_bug, random_trade, real_pool, side, simple_trade, trade


@pytest.fixture
def client():
    webapp.invalidate_pool_cache()
    yield TestClient(app, raise_server_exceptions=False)
    webapp.invalidate_pool_cache()


@pytest.fixture
def players_csv(tmp_path, monkeypatch):
    """The app reads this copy of the player file."""
    path = tmp_path / "players.csv"
    shutil.copy(DATA / "players.csv", path)
    monkeypatch.setenv("TRADE_EMULATOR_DATA", str(path))
    return path


def touch(path):
    """Moves the file's time on, as saving it does, without waiting for the clock."""
    later = path.stat().st_mtime + 5
    os.utime(path, (later, later))


# --- Many requests at once ---


def test_answers_do_not_mix_when_many_trades_are_checked_at_once(client):
    rng = random.Random(11)
    bodies = [random_trade(rng, rng.choice([2, 3])) for _ in range(16)]
    ask = lambda body: client.post("/api/analyze", json=body).json()  # noqa: E731
    one_by_one = [ask(b) for b in bodies]
    with ThreadPoolExecutor(8) as pool:
        together = list(pool.map(ask, bodies * 2))
    assert together == one_by_one * 2


def test_reloading_the_data_does_not_disturb_requests_under_way(client):
    body = simple_trade()
    expected = client.post("/api/analyze", json=body).json()

    def ask(i):
        if i % 4 == 0:
            return client.post("/api/reload-pool").status_code
        return client.post("/api/analyze", json=body).json()

    with ThreadPoolExecutor(8) as pool:
        answers = list(pool.map(ask, range(60)))
    assert all(a in (200, expected) for a in answers)


def test_an_error_leaves_the_next_request_unharmed(client):
    good = client.post("/api/analyze", json=simple_trade()).json()
    for bad in ({}, trade(side("OKC", [-1]), side("DEN")), trade(side("OKC", picks=["x"]), side("DEN"))):
        assert client.post("/api/analyze", json=bad).status_code in (400, 422)
        assert client.post("/api/analyze", json=simple_trade()).json() == good


def test_checking_trades_does_not_change_the_players(client):
    before = real_pool().copy(deep=True)
    rng = random.Random(5)
    webapp.app.dependency_overrides[webapp.get_player_pool] = real_pool
    try:
        for _ in range(30):
            assert client.post("/api/analyze", json=random_trade(rng)).status_code == 200
    finally:
        webapp.app.dependency_overrides.clear()
    assert before.equals(real_pool())


# --- The player file ---


def test_the_player_file_is_read_once_until_it_changes(client, players_csv, monkeypatch):
    reads = []
    load = webapp.load_player_pool
    monkeypatch.setattr(webapp, "load_player_pool", lambda path: reads.append(path) or load(path))
    for _ in range(3):
        client.get("/api/teams")
    assert len(reads) == 1

    lines = players_csv.read_text(encoding="utf-8").splitlines(keepends=True)
    players_csv.write_text("".join(ln for ln in lines if ",OKC," not in ln), encoding="utf-8")
    touch(players_csv)
    client.get("/api/teams")
    assert len(reads) == 2
    client.post("/api/reload-pool")
    client.get("/api/teams")
    assert len(reads) == 3


def test_a_missing_player_file_is_an_error_and_never_an_empty_league(client, players_csv):
    players_csv.unlink()
    for path in ("/api/teams", "/api/players"):
        r = client.get(path)
        assert r.status_code == 500 and "Player data not found" in r.json()["detail"]
    assert client.post("/api/analyze", json=simple_trade()).status_code == 500
    # The rest of the API does not need it.
    for path in ("/api/health", "/api/cba-brackets", "/api/season-config", "/api/picks?team=OKC"):
        assert client.get(path).status_code == 200


def test_the_app_recovers_when_the_player_file_comes_back(client, players_csv):
    text = players_csv.read_bytes()
    players_csv.unlink()
    assert client.get("/api/teams").status_code == 500
    players_csv.write_bytes(text)
    assert len(client.get("/api/teams").json()["teams"]) == 30


@pytest.mark.parametrize("contents", ["", "not,a,player,file\n1,2,3,4\n", "\x00\x01\x02"], ids=["empty", "other columns", "binary"])
def test_a_damaged_player_file_is_an_error_and_never_a_verdict(client, players_csv, contents):
    players_csv.write_text(contents)
    for ask in (lambda: client.get("/api/teams"), lambda: client.post("/api/analyze", json=simple_trade())):
        assert ask().status_code == 500


def test_the_season_of_the_data_is_unknown_without_its_file(client, players_csv):
    answer = client.get("/api/season-config").json()
    assert answer["stats_season"] is None and answer["salary_season"] is None
    players_csv.with_name("season.json").write_text(json.dumps({"stats_season": "2026-27", "salary_season": "2026-27"}))
    assert client.get("/api/season-config").json()["stats_season"] == "2026-27"


# --- The other files ---


def test_missing_sheets_read_as_not_covered(tmp_path):
    assert team_cap_inputs("OKC", LEAGUE_YEAR, folder=tmp_path) is None
    assert cash_used("OKC", LEAGUE_YEAR, folder=tmp_path) is None
    assert load_rights(folder=tmp_path) == {}
    assert load_restrictions(tmp_path) == {}


@known_bug("without the restrictions file, no one can veto a trade and nothing says that it was not checked.")
def test_a_missing_restrictions_file_is_said_to_be_unchecked(client, tmp_path, monkeypatch):
    pool = real_pool().set_index("player_name")["player_id"]
    body = trade(side("OKC", [int(pool["Kenrich Williams"])]), side("DEN", [int(pool["Kris Dunn"])]))
    with_file = client.post("/api/analyze", json=body).json()["trade_rules"]
    assert with_file["status"] == "conditional"  # Williams can veto it.

    monkeypatch.setattr(trade_rules, "load_restrictions", lambda: load_restrictions(tmp_path))
    without = client.post("/api/analyze", json=body).json()["trade_rules"]
    assert "Player restrictions" in [c["rule"] for c in without["team_a"]]
