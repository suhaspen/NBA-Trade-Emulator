"""
Time and size limits for the slowest things the app does.

The limits are well above what these took when written, so they catch a change in how the work grows and
not a busy machine. Each takes the best of three tries.
"""

import random
import time

import pytest
from fastapi.testclient import TestClient

from cap_sheet import DATA
from cba_rules import CapException, check_side
from trade_logic import load_player_pool
from webapp import app, get_player_pool

from tests.trade_builder import known_bug, real_pool, ring, roster, side, teams, trade


@pytest.fixture(scope="module")
def client():
    app.dependency_overrides[get_player_pool] = real_pool
    yield TestClient(app)
    app.dependency_overrides.clear()


def best_of_three(work) -> float:
    times = []
    for _ in range(3):
        start = time.perf_counter()
        work()
        times.append(time.perf_counter() - start)
    return min(times)


def post(client, body, code=200):
    r = client.post("/api/analyze", json=body)
    assert r.status_code == code, r.text[:300]
    return r


def test_reading_the_player_file():
    assert best_of_three(lambda: load_player_pool(DATA / "players.csv")) < 1.5


@pytest.mark.parametrize("path", ["/api/teams", "/api/players", "/api/players?team=OKC&roster=true", "/api/picks?team=OKC", "/api/team-cap?team=OKC", "/api/cash-and-rights?team=OKC"])
def test_lists(client, path):
    assert best_of_three(lambda: client.get(path).raise_for_status()) < 0.5


def test_an_ordinary_trade_feels_immediate(client):
    body = trade(side("OKC", roster("OKC")[:2]), side("DEN", roster("DEN")[:2]))
    assert best_of_three(lambda: post(client, body)) < 0.3


def test_whole_rosters_between_eight_teams(client):
    body = ring(8, 12)
    assert best_of_three(lambda: post(client, body)) < 1.5
    assert len(post(client, body).content) < 500_000


def test_searching_for_players_who_would_fix_a_failed_trade(client):
    slowest = 0.0
    for team in teams()[:10]:
        # One small salary for a whole roster, so the search tries every player it may offer.
        other = "OKC" if team != "OKC" else "DEN"
        body = trade(side(team, roster(team)[-1:]), side(other, roster(other)[:10]))
        slowest = max(slowest, best_of_three(lambda: post(client, body)))
    assert slowest < 2


def test_the_hardest_puzzles_of_players_and_exceptions_stop_in_time():
    rng = random.Random(2)

    def hardest():
        for _ in range(5):
            out = [round(rng.uniform(2, 6), 3) for _ in range(6)]
            exceptions = [CapException("trade_exception", round(rng.uniform(2, 6), 3)) for _ in range(8)]
            room = sum(out) + sum(e.amount_mm for e in exceptions)
            got = [round(room / 20 * rng.uniform(0.9, 1.08), 3) for _ in range(20)]
            try:
                check_side(out, got, "second_apron", 2027, exceptions=exceptions)
            except ValueError as e:
                assert "Too many players and exceptions" in str(e)  # It gives up in words rather than hang.

    assert best_of_three(hardest) < 10


@known_bug("the list of picks has no limit, unlike players, rights, cash and exceptions, so one request can hold thousands.")
def test_thousands_of_picks_are_refused(client):
    post(client, trade(side("OKC", roster("OKC")[:1], picks=["2028_2nd"] * 5000), side("DEN", roster("DEN")[:1])), 422)
