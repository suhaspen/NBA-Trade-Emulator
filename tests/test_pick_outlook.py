"""Values of first-round picks by the team they come from."""

import csv

import numpy as np
import pytest

from ml.pick_outlook import RELEGATED, RELEGATED_FLOOR, TEAMS, lottery, pick_worth, rest_of_season
from picks import OUTLOOK_CSV, OWN_FIRSTS, TEAM_PICKS, _outlook

RNG_SEED = 1


def test_every_simulated_draft_gives_each_team_one_slot():
    order = np.argsort(np.random.default_rng(RNG_SEED).normal(size=(2000, TEAMS)), axis=1)
    slots = lottery(order, np.random.default_rng(RNG_SEED))
    assert (np.sort(slots, axis=1) == np.arange(TEAMS)).all()
    worst = np.take_along_axis(slots, order[:, :RELEGATED], axis=1)
    assert worst.max() == RELEGATED_FLOOR - 1
    playoff = np.take_along_axis(slots, order[:, 16:], axis=1)
    assert (playoff == np.arange(16, TEAMS)).all()


def test_worse_teams_have_better_picks_and_the_average_is_one():
    worth = pick_worth(np.linspace(-10, 10, TEAMS), 2.0, np.random.default_rng(RNG_SEED))
    assert worth.mean() == pytest.approx(1.0)
    assert worth[4] > 1.2 > 0.8 > worth[-1]


def test_early_results_are_pulled_toward_average():
    early, _ = rest_of_season(10.0, 10, 4.7)
    late, _ = rest_of_season(10.0, 70, 4.7)
    assert early < late < 10.0


def test_app_file_covers_every_team_and_averages_one():
    with OUTLOOK_CSV.open(newline="") as f:
        rows = list(csv.DictReader(f))
    for year in {r["draft_year"] for r in rows}:
        worth = {r["team"]: float(r["worth"]) for r in rows if r["draft_year"] == year}
        assert set(worth) == set(OWN_FIRSTS)
        assert np.mean(list(worth.values())) == pytest.approx(1.0, abs=0.01)


def test_pick_values_follow_the_original_team():
    assert TEAM_PICKS["WAS_2027_1st"]["trade_value"] > 2 * TEAM_PICKS["OKC_2027_1st_via_SAS"]["trade_value"]
    assert TEAM_PICKS["WAS_2033_1st"]["trade_value"] == TEAM_PICKS["DET_2033_1st"]["trade_value"]


def test_a_pick_from_one_of_several_teams_uses_their_average():
    assert _outlook("AAA/BBB", 2027, {("AAA", 2027): 0.5, ("BBB", 2027): 1.5}) == 1.0
    assert _outlook("CCC", 2027, {}) == 1.0
