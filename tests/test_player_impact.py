"""Impact ratings, and pricing contracts in dollars."""

import json

import pandas as pd
import pytest

from ml import player_impact as pi
from trade_logic import GROWTH_ENDS_AT, SCORING_CREDIT, VALUE_CURVE, load_player_pool, scoring_credit
from value_stats import MINIMUM_CONTRACT_IMPACT, impact_for_minutes, worth_mm


def test_past_seasons_count_less_and_blank_ones_do_not_count():
    est = pd.DataFrame(
        {
            "nba_id": [1, 1, 2],
            "season": [2026, 2027, 2027],
            "mp": [2000.0, 1000.0, 1000.0],
            "raptor_total": [6.0, 0.0, 0.0],
        }
    )
    out = pi.weighted_impact(est, level=-4.0, decay=0.5, prior=500.0)
    assert out[1] == pytest.approx((2000 * 0.5 * 6 - 4 * 500) / (1000 + 1000 + 500))
    assert out[2] == pytest.approx(-4 * 500 / 1500)


def test_a_short_hot_streak_stays_out_of_the_top():
    streak = pd.DataFrame({"nba_id": [1], "season": [2027], "mp": [60.0], "raptor_total": [15.0]})
    rating = pi.weighted_impact(streak, level=-4.3, decay=pi.DECAY, prior=pi.PRIOR_MINUTES)[0]
    assert rating < pd.read_csv(pi.IMPACT_CSV)["impact"].nlargest(100).min()


def test_production_costs_what_teams_pay_above_the_minimum():
    impact = pd.Series([4.0, 0.0, MINIMUM_CONTRACT_IMPACT - 1])
    salary = pd.Series([40.0, 10.0, 2.3])
    worth = worth_mm(impact, pd.Series([30.0, 30.0, 30.0]), salary)
    assert worth[2] == pytest.approx(2.3)
    assert worth.sum() == pytest.approx(salary.sum())


def test_every_bundled_player_has_a_rating():
    ratings = pd.read_csv(pi.IMPACT_CSV)
    assert ratings["player_id"].is_unique
    assert set(load_player_pool()["player_id"]) <= set(ratings["player_id"])


def test_a_star_on_a_big_salary_beats_a_role_player_on_a_small_one():
    score = load_player_pool().set_index("player_name")["trade_value_score"]
    assert score["Shai Gilgeous-Alexander"] > score["Cam Spencer"] + 10


def test_fewer_minutes_mean_less_value():
    impact = pd.Series([2.0, 2.0, -4.0, -4.0])
    out = impact_for_minutes(impact, pd.Series([36.0, 18.0, 36.0, 18.0]))
    assert out[0] == pytest.approx(2.0) and MINIMUM_CONTRACT_IMPACT < out[1] < out[0]
    assert out[2] == out[3] == -4.0


def test_a_contract_only_scales_talent():
    pool = load_player_pool()
    pool = pool[pool["age"] >= GROWTH_ENDS_AT]  # younger players also get growth points
    curved = (pool["talent_score"] * pool["age_multiplier"]) ** VALUE_CURVE
    factor = (pool["trade_value_score"] / curved)[curved > 1]
    spread = factor / factor[pool["contract_surplus_mm"].abs().where(curved > 1).idxmin()]
    assert spread.max() <= 1.16 and spread.min() >= 0.74


def test_published_test_favours_impact():
    test = json.loads(pi.TEST_JSON.read_text())["test"]
    for measure in ("player_correlation", "team_correlation"):
        assert test["impact"][measure] > test["old_score_without_points"][measure]


def test_scoring_credit_follows_points_per_minute_and_fades_with_few_minutes():
    df = pd.DataFrame({"pts": [30.0, 10.0, 30.0], "min_per_game": [36.0, 36.0, 36.0]})
    regular, low, brief = scoring_credit(df, pd.Series([3000.0, 3000.0, 36.0]))
    assert regular == pytest.approx(10 * SCORING_CREDIT, rel=0.15)
    assert low == pytest.approx(-10 * SCORING_CREDIT, rel=0.15)
    assert 0 < brief < regular / 5


def test_scoring_credit_is_zero_without_points_or_minutes():
    assert (scoring_credit(pd.DataFrame({"min_per_game": [30.0, 20.0]}), pd.Series([900.0, 600.0])) == 0).all()
    assert (scoring_credit(pd.DataFrame({"pts": [0.0]}), pd.Series([0.0])) == 0).all()


def test_steals_alone_do_not_put_a_low_scorer_near_the_top():
    pool = load_player_pool().set_index("player_name")["trade_value_score"].rank(ascending=False)
    assert pool["Dyson Daniels"] > 20
