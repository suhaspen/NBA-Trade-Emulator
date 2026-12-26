"""
Facts about the salary rules that must hold for any salaries, checked on many generated cases.

Each is about one team's own check with everything else fixed. For a whole trade most would be wrong: a
player added to what one team sends also adds to what another takes back.
"""

import random
from itertools import product

import pytest

from cba_rules import (
    APRONS_MM,
    BRACKETS,
    CUSHION_MM,
    EXCEPTION_MM,
    EXPANDED_TPE_MM,
    CapException,
    apply_hard_cap,
    check_side,
    max_incoming_mm,
    min_outgoing_mm,
    tier_after,
)

TIERS = ["below_first_apron", "first_apron", "second_apron"]  # least to most restricted
KINDS = ["trade_exception", "non_taxpayer_mle", "bi_annual", "room_exception"]
YEAR = 2027
SEEDS = range(20)
CASES = 60  # for each seed


def cases(seed: int):
    rng = random.Random(seed)
    for _ in range(CASES):
        # Around the same size, so that about half pass.
        out = [round(rng.uniform(1, 40), 2) for _ in range(rng.randint(0, 3))]
        got = [round(rng.uniform(1, 40), 2) for _ in range(rng.randint(0, 3))]
        exceptions = [
            CapException(kind, round(rng.uniform(1, 25), 2), kind == "trade_exception" and rng.random() < 0.5)
            for kind in rng.sample(KINDS, rng.randint(0, 2))
        ]
        room = rng.choice([None, None, round(rng.uniform(0, 30), 2)])
        minimum = {i for i in range(len(got)) if rng.random() < 0.15}
        yield rng, out, got, rng.choice(TIERS), {"exceptions": exceptions, "cap_room_mm": room, "minimum": minimum}


def expected(out, got, tier, exceptions, cap_room_mm, minimum) -> bool:
    """The rules written a second time, from the published three-part formula and by trying every way to fit."""
    need = [s for i, s in enumerate(got) if i not in minimum]
    total, allowance = sum(out), EXPANDED_TPE_MM[YEAR]
    below = tier == "below_first_apron"
    if not out:
        match = []
    elif tier == "second_apron":
        match = list(out)
    elif tier == "first_apron":
        match = [total]
    elif total <= allowance - 0.25:
        match = [2 * total + 0.25]
    elif total <= 4 * (allowance - 0.25):
        match = [total + allowance]
    else:
        match = [1.25 * total + 0.25]
    usable = [
        e.amount_mm + (0.25 if below and e.kind == "trade_exception" else 0)
        for e in exceptions
        if below or (e.kind == "trade_exception" and not e.prior_season)
    ]
    plans = [match + usable]
    if below and cap_room_mm is not None:
        plans.append([cap_room_mm + total + 0.25] + [e.amount_mm for e in exceptions if e.kind == "room_exception"])

    def fits(buckets):
        for spots in product(range(len(buckets)), repeat=len(need)):
            if all(sum(s for s, j in zip(need, spots) if j == k) <= b + 1e-6 for k, b in enumerate(buckets)):
                return True
        return False

    return not need or any(fits(p) for p in plans)


@pytest.mark.parametrize("seed", SEEDS)
def test_answer_agrees_with_a_second_version_of_the_rules(seed):
    answers = set()
    for _, out, got, tier, tools in cases(seed):
        ok = check_side(out, got, tier, YEAR, **tools).ok
        assert ok == expected(out, got, tier, **tools), (out, got, tier, tools)
        answers.add(ok)
    assert answers == {True, False}  # otherwise the cases prove little


@pytest.mark.parametrize("seed", SEEDS)
def test_the_order_of_players_does_not_matter(seed):
    for rng, out, got, tier, tools in cases(seed):
        order = rng.sample(range(len(got)), len(got))
        moved = {**tools, "minimum": {order.index(i) for i in tools["minimum"]}}
        again = check_side(out[::-1], [got[i] for i in order], tier, YEAR, **moved)
        assert again.ok == check_side(out, got, tier, YEAR, **tools).ok, (out, got, tier, tools)


@pytest.mark.parametrize("seed", SEEDS)
def test_what_can_only_help_one_team_never_turns_a_pass_into_a_fail(seed):
    for rng, out, got, tier, tools in cases(seed):
        if not check_side(out, got, tier, YEAR, **tools).ok:
            continue
        extra = CapException("trade_exception", 5.0)
        smaller = [round(s * 0.8, 2) for s in got]
        better = {
            "sends one more player": check_side([*out, 7.0], got, tier, YEAR, **tools),
            "takes back less": check_side(out, smaller, tier, YEAR, **tools),
            "takes back one player fewer": check_side(
                out, got[:-1], tier, YEAR, **{**tools, "minimum": tools["minimum"] - {len(got) - 1}}
            ),
            "has one more exception": check_side(
                out, got, tier, YEAR, **{**tools, "exceptions": [*tools["exceptions"], extra]}
            ),
            "gets players on minimum deals": check_side(out, got, tier, YEAR, minimum=set(range(len(got)))),
        }
        failed = [what for what, check in better.items() if not check.ok]
        assert not failed, (failed, out, got, tier, tools)


@pytest.mark.parametrize("seed", SEEDS)
def test_a_stricter_tier_never_allows_more(seed):
    for _, out, got, _, tools in cases(seed):
        ok = [check_side(out, got, tier, YEAR, **tools).ok for tier in TIERS]
        assert ok == sorted(ok, reverse=True), (out, got, tools)


@pytest.mark.parametrize("seed", SEEDS)
def test_a_pass_says_how_every_player_fits_and_a_fail_names_one_rule(seed):
    for _, out, got, tier, tools in cases(seed):
        check = check_side(out, got, tier, YEAR, **tools)
        if not check.ok:
            assert [r.rule for r in check.routes] in (["over_limit"], ["no_combining"])
            continue
        placed = sorted(i for r in check.routes for i in r.players)
        assert placed == list(range(len(got)))
        for r in check.routes:
            assert r.salary_mm == pytest.approx(sum(got[i] for i in r.players))
            assert r.limit_mm is None or r.salary_mm <= r.limit_mm + 1e-5
        assert len(check.exception_blocks) == len(tools["exceptions"])


@pytest.mark.parametrize("tier", TIERS)
@pytest.mark.parametrize("year", EXPANDED_TPE_MM)
def test_the_limit_grows_with_what_is_sent_and_its_inverse_undoes_it(tier, year):
    sent = [x / 20 for x in range(1, 1600)]
    limits = [max_incoming_mm(x, tier, year) for x in sent]
    assert limits == sorted(limits)
    assert all(limit >= x for limit, x in zip(limits, sent))
    for x, limit in zip(sent, limits):
        least = min_outgoing_mm(limit, tier, year)
        assert least <= x + 1e-6 and max_incoming_mm(least, tier, year) >= limit - 1e-6


@pytest.mark.parametrize("year, allowance", EXPANDED_TPE_MM.items())
@pytest.mark.parametrize("cents", [-1, 0, 1])
@pytest.mark.parametrize("part", ["200%", "flat", "125%"])
def test_one_cent_decides_at_each_part_of_the_expanded_exception(year, allowance, cents, part):
    sent = {"200%": 5.0, "flat": 20.0, "125%": 45.0}[part]
    limit = {"200%": 10.25, "flat": 20.0 + allowance, "125%": 56.5}[part]
    assert check_side([sent], [limit + cents / 1e4], "below_first_apron", year).ok == (cents <= 0)


@pytest.mark.parametrize("tier", ["first_apron", "second_apron"])
def test_one_dollar_too_much_fails_over_an_apron(tier):
    assert check_side([20.0], [20.0], tier, YEAR).ok
    assert not check_side([20.0], [20.000002], tier, YEAR).ok


@pytest.mark.parametrize("tier", TIERS)
def test_nothing_coming_in_always_passes(tier):
    for out in ([], [0.0], [30.0, 5.0]):
        assert check_side(out, [], tier, YEAR).ok


@pytest.mark.parametrize("hard_cap", ["first", "second"])
def test_a_hard_cap_only_ever_turns_a_pass_into_a_fail(hard_cap):
    rng = random.Random(4)
    for _ in range(400):
        out, got = round(rng.uniform(1, 40), 2), round(rng.uniform(1, 40), 2)
        room = round(rng.uniform(-20, 20), 2)
        before = check_side([out], [got], "below_first_apron", YEAR)
        after = apply_hard_cap(before, 1, got - out, room, hard_cap, YEAR)
        assert before.ok or not after.ok
        # A team that sheds salary, or adds none, cannot be stopped by a hard cap.
        assert got > out or after == before


def test_adding_salary_never_loosens_the_tier():
    for room in (-40, -13, -12.671, -5, 0, 5, 40):
        ranks = [TIERS.index(tier_after(room, added / 4, YEAR)) for added in range(-200, 200)]
        assert ranks == sorted(ranks)


def test_tiers_tested_are_all_there_are():
    assert set(TIERS) == set(BRACKETS)


def test_the_league_figures_for_2026_27():
    """Written out again on purpose: every other test takes them from cba_rules.py, which names the sources."""
    assert APRONS_MM[2027] == (209.015, 221.686)
    assert EXPANDED_TPE_MM[2027] == 9.096
    assert CUSHION_MM == 0.25
    amounts = {kind: by_year.get(2027) for kind, by_year in EXCEPTION_MM.items()}
    assert amounts == {"trade_exception": None, "non_taxpayer_mle": 15.044, "bi_annual": 5.477, "room_exception": 9.366}
