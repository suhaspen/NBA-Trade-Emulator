"""Salary matching by apron tier: incoming salary is limited by outgoing salary."""

import pytest

import trade_logic
from cba_rules import (
    BRACKETS,
    apply_hard_cap,
    check_side,
    expanded_tpe_mm,
    get_band,
    make_exception,
    max_incoming_mm,
    min_outgoing_mm,
)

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


def routes(check):
    return [(r.rule, r.players) for r in check.routes]


def test_matching_names_the_least_restrictive_exception():
    def rule(out, inc, bracket="below_first_apron"):
        return check_side(out, inc, bracket, 2026).routes[0].rule

    assert rule([20.0], [20.25]) == "standard_tpe"
    assert rule([20.0], [20.26]) == "expanded_tpe"
    assert rule([10.0, 10.0], [20.0]) == "aggregated_tpe"
    assert rule([10.0, 10.0], [10.0, 10.0]) == "standard_tpe"
    assert rule([10.0, 10.0], [20.0], "first_apron") == "aggregated_tpe"
    assert rule([20.0], []) == "nothing_back"


def test_cap_room_covers_outgoing_plus_room_plus_cushion():
    assert routes(check_side([], [15.25], None, 2026, cap_room_mm=15.0)) == [("cap_room", (0,))]
    assert check_side([], [15.26], None, 2026, cap_room_mm=15.0).ok is False
    # Porter for Johnson: $21.1M out and $17.3M of room cover $38.3M.
    assert check_side([21.057], [38.333], None, 2026, cap_room_mm=17.1).ok is True


def test_using_cap_room_gives_up_other_exceptions():
    mle, room_exc = make_exception("non_taxpayer_mle", None, 2026), make_exception("room_exception", None, 2026)
    assert check_side([], [10.0, 8.0], None, 2026, cap_room_mm=10.0, exceptions=[mle]).ok is False
    both = check_side([], [10.0, 8.0], None, 2026, cap_room_mm=10.0, exceptions=[room_exc])
    assert routes(both) == [("cap_room", (0,)), ("room_exception", (1,))]
    gives_up = "This trade uses cap room, which gives up this exception."
    used = check_side([], [10.0], None, 2026, cap_room_mm=10.0, exceptions=[room_exc, mle])
    assert used.exception_blocks == (None, gives_up) and used.notes == ()
    # Room that is entered but not used, or not enough, gives up nothing.
    for salary in (12.0, 90.0):
        check = check_side([], [salary], None, 2026, cap_room_mm=1.0, exceptions=[room_exc, mle])
        assert check.exception_blocks == (None, None)
    # Nor does a trade that the hard cap stops.
    assert apply_hard_cap(used, 1, 10.0, 5.0, "first", 2026).exception_blocks == (None, None)


def test_trade_exception_has_the_cushion_only_below_the_apron():
    tpe = make_exception("trade_exception", 10.0, 2026)
    assert check_side([], [10.25], "below_first_apron", 2026, exceptions=[tpe]).ok is True
    assert check_side([], [10.25], "first_apron", 2026, exceptions=[tpe]).ok is False
    assert check_side([], [10.0], "second_apron", 2026, exceptions=[tpe]).ok is True


def test_exceptions_cannot_be_stacked_for_one_player():
    two = [make_exception("trade_exception", 10.0, 2026)] * 2
    assert check_side([], [15.0], None, 2026, exceptions=two).ok is False
    assert check_side([5.0], [15.0], None, 2026, exceptions=two).ok is False
    assert check_side([], [10.0, 10.0], None, 2026, exceptions=two).ok is True


def test_matching_and_an_exception_can_cover_different_players():
    # Miami, July 2026: Antetokounmpo by matching, Portis into the Duncan Robinson exception.
    old = make_exception("trade_exception", 16.835, 2027, prior_season=True)
    out, inc = [33.0, 4.655, 5.939, 3.842], [14.521, 58.457]
    assert check_side(out, inc, None, 2027).ok is False
    assert routes(check_side(out, inc, None, 2027, exceptions=[old])) == [
        ("expanded_tpe", (1,)),
        ("prior_trade_exception", (0,)),
    ]


@pytest.mark.parametrize("bracket", ["first_apron", "second_apron"])
def test_aprons_bar_most_exceptions(bracket):
    barred = [
        make_exception("trade_exception", 50.0, 2026, prior_season=True),
        *(make_exception(k, None, 2026) for k in ("non_taxpayer_mle", "bi_annual", "room_exception")),
    ]
    check = check_side([], [4.0], bracket, 2026, cap_room_mm=50.0, exceptions=barred)
    assert check.ok is False
    assert len(check.notes) == 5
    assert check.exception_blocks == (
        "Made in an earlier season, so not available over the first apron.",
        *["Not available over the first apron."] * 3,
    )
    new = make_exception("trade_exception", 5.0, 2026)
    assert check_side([], [4.0], bracket, 2026, exceptions=[barred[1], new]).exception_blocks[1] is None


def test_minimum_contract_needs_no_salary_at_any_tier():
    for bracket in BRACKETS:
        assert routes(check_side([], [2.3], bracket, 2026, minimum={0})) == [("minimum", (0,))]
    assert check_side([], [2.3, 9.0], None, 2026, minimum={0}).ok is False


def test_failures_name_the_broken_rule():
    assert routes(check_side([10.0], [50.0], None, 2026)) == [("over_limit", (0,))]
    assert routes(check_side([20.0, 20.0], [35.0], "second_apron", 2026)) == [("no_combining", (0,))]


def test_an_unsolvable_packing_stops_instead_of_hanging():
    tight = [make_exception("trade_exception", 13.0 + i / 7, 2026) for i in range(8)]
    with pytest.raises(ValueError, match="Too many players"):
        check_side([], [5.0 + i * 0.0371 for i in range(20)], None, 2026, exceptions=tight)


def test_exception_amounts():
    assert make_exception("bi_annual", None, 2027).amount_mm == 5.477
    for args in (("trade_exception", None), ("trade_exception", -1.0), ("nope", 1.0)):
        with pytest.raises(ValueError):
            make_exception(*args, 2026)


@pytest.mark.parametrize(
    "outgoing, incoming, limit",
    [
        ([20.0], [20.25], 20.25),
        ([12.0, 8.0], [12.1], 12.25),
        ([10.0, 10.0], [10.0, 10.0], 20.0),
        ([10.0, 10.0], [20.2], 20.25),
        ([20.0], [25.0], max_incoming_mm(20.0, "below_first_apron", 2026)),
    ],
)
def test_the_limit_shown_is_the_one_of_the_rule_named(outgoing, incoming, limit):
    route = check_side(outgoing, incoming, "below_first_apron", 2026).routes[0]
    assert route.limit_mm == pytest.approx(limit)


def test_a_gap_too_small_to_round_is_not_zero():
    assert trade_logic._about(0.03) == "less than $0.1M"
    assert trade_logic._about(0.06) == trade_logic._advice(0.03) == "~$0.1M"
