"""Salary matching by apron tier: incoming salary is limited by outgoing salary."""

import pytest

from cba_rules import BRACKETS, check_side, expanded_tpe_mm, get_band, max_incoming_mm, min_outgoing_mm

SGA, MITCHELL = 38.33305, 46.3941  # 2025-26 salaries, $M


@pytest.mark.parametrize(
    "bracket, year, outgoing, limit",
    [
        # Below the first apron, 2025-26 (allowance 8.527): all three pieces and both joins.
        ("below_first_apron", 2026, 5.0, 10.25),
        ("below_first_apron", 2026, 8.277, 16.804),
        ("below_first_apron", 2026, 20.0, 28.527),
        ("below_first_apron", 2026, 33.108, 41.635),
        ("below_first_apron", 2026, 40.0, 50.25),
        # 2026-27 (allowance 9.096)
        ("below_first_apron", 2027, 8.846, 17.942),
        ("below_first_apron", 2027, 20.0, 29.096),
        ("below_first_apron", 2027, 35.384, 44.48),
        ("below_first_apron", 2027, 40.0, 50.25),
        # Over either apron: dollar for dollar, no cushion.
        ("first_apron", 2026, 40.0, 40.0),
        ("second_apron", 2026, 40.0, 40.0),
    ],
)
def test_limit_on_incoming_salary(bracket, year, outgoing, limit):
    assert max_incoming_mm(outgoing, bracket, year) == pytest.approx(limit)
    assert check_side([outgoing], [limit], bracket, year).ok is True
    assert check_side([outgoing], [limit + 0.01], bracket, year).ok is False
    assert min_outgoing_mm(limit, bracket, year) == pytest.approx(outgoing)


@pytest.mark.parametrize("bracket", list(BRACKETS))
def test_sending_more_than_you_take_back_is_always_fine(bracket):
    """The old rule had this backwards and rejected it."""
    assert check_side([60.0], [10.0], bracket, 2026).ok is True
    assert check_side([10.0], [60.0], bracket, 2026).ok is False


@pytest.mark.parametrize(
    "bracket, okc_ok", [("below_first_apron", True), ("first_apron", False), ("second_apron", False)]
)
def test_okc_sends_sga_for_mitchell(bracket, okc_ok):
    assert check_side([SGA], [MITCHELL], bracket, 2026).ok is okc_ok
    # Cleveland takes back less than it sends, which every tier allows.
    assert check_side([MITCHELL], [SGA], bracket, 2026).ok is True


def test_only_second_apron_cannot_combine_outgoing_salaries():
    two_for_one = ([20.0, 20.0], [35.0])
    assert check_side(*two_for_one, "below_first_apron", 2026).ok is True
    assert check_side(*two_for_one, "first_apron", 2026).ok is True
    second = check_side(*two_for_one, "second_apron", 2026)
    assert second.ok is False
    assert second.aggregation_blocked is True


def test_second_apron_assigns_incoming_players_to_single_outgoing_salaries():
    # 20 fits under 20; 15 + 10 fit under 25.
    assert check_side([20.0, 25.0], [15.0, 20.0, 10.0], "second_apron", 2026).ok is True
    # 45 out and 45 in, but 22 and 23 cannot both fit.
    assert check_side([20.0, 25.0], [22.0, 23.0], "second_apron", 2026).ok is False


@pytest.mark.parametrize("bracket", list(BRACKETS))
def test_no_outgoing_salary(bracket):
    assert check_side([], [], bracket, 2026).ok is True
    assert check_side([], [5.0], bracket, 2026).ok is False


def test_seasons_without_a_figure_use_the_nearest():
    assert expanded_tpe_mm(2024) == expanded_tpe_mm(2026) == 8.527
    assert expanded_tpe_mm(2030) == expanded_tpe_mm(2027) == 9.096


def test_unknown_bracket_defaults():
    assert get_band("not_a_real_key") is get_band(None) is BRACKETS["below_first_apron"]
