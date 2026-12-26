"""Fields added to the API for the trade desk: right when known, null (never 0 or a guess) when not."""

import copy
import datetime
from functools import partial

import pandas as pd
import pytest
from fastapi.testclient import TestClient

import cap_sheet
import trade_logic
import webapp
from cba_rules import APRONS_MM
from picks import OWN_FIRSTS, TEAM_PICKS
from tests.minimal_pool_data import MINIMAL_PLAYER_ROWS
from trade_logic import enrich_player_pool, load_player_pool
from webapp import app, get_player_pool

DAY = datetime.date(2026, 12, 26)
FIRST, SECOND = APRONS_MM[2027]
ALICE, BOB, CARL, EVO, CHIP = 101, 202, 303, 505, 606
NAMES = {r["player_id"]: r["player_name"] for r in MINIMAL_PLAYER_ROWS}


class _FixedDate(datetime.date):
    @classmethod
    def today(cls):
        return cls(DAY.year, DAY.month, DAY.day)


@pytest.fixture
def client(minimal_pool_df, monkeypatch):
    """The API on the synthetic pool, with today fixed: exceptions expire, and trade dates become past ones."""
    monkeypatch.setattr(cap_sheet, "date", _FixedDate)
    monkeypatch.setattr(trade_logic, "date", _FixedDate)
    app.dependency_overrides[get_player_pool] = lambda: minimal_pool_df
    yield TestClient(app)
    app.dependency_overrides.clear()


def side(label, *players, **extra):
    """Players as (player_id, matching salary in $M or None for the one on file, receiving team)."""
    specs = [dict(zip(("player_id", "match_salary_mm", "to"), p, strict=False)) for p in players]
    return {"label": label, "players": specs, **extra}


def request(*sides, **extra):
    a, b, *more = sides
    return {"league_year": 2027, "team_a": a, "team_b": b, "more_teams": more, **extra}


def analyze(client, body):
    r = client.post("/api/analyze", json=body)
    assert r.status_code == 200, r.text
    return r.json()


# --- /api/players -------------------------------------------------------------------------


@pytest.mark.parametrize("field, known", [("age", 25), ("contract_years_remaining", 2)])
@pytest.mark.parametrize("case", ["known", "blank", "no column"])
def test_player_age_and_contract_length(client, tmp_path, field, known, case):
    table = pd.DataFrame(MINIMAL_PLAYER_ROWS)
    if case == "blank":
        table.loc[table["player_id"] == ALICE, field] = None
    elif case == "no column":
        table = table.drop(columns=field)
    table.to_csv(tmp_path / "players.csv", index=False)
    pool = load_player_pool(tmp_path / "players.csv")
    app.dependency_overrides[get_player_pool] = lambda: pool
    listed = client.get("/api/players", params={"team": "AAA", "roster": True}).json()["players"]
    got = {p["player_name"]: p[field] for p in listed}
    assert got["Alice Ace"] == (known if case == "known" else None)
    # A blank cell says nothing about anyone else.
    assert (got["Expensive Evo"] is None) == (case == "no column")


def test_contract_length_is_unknown_without_a_salary(client):
    rows = [{**r, "salary_2023_24": None} if r["player_id"] == ALICE else r for r in MINIMAL_PLAYER_ROWS]
    pool = enrich_player_pool(pd.DataFrame(rows))
    app.dependency_overrides[get_player_pool] = lambda: pool
    alice = client.get("/api/players", params={"q": "Alice"}).json()["players"][0]
    assert (alice["salary_mm"], alice["contract_years_remaining"], alice["age"]) == (None, None, 25)


# --- /api/team-cap ------------------------------------------------------------------------


def team_cap(client, team, league_year=2027):
    return client.get("/api/team-cap", params={"team": team, "league_year": league_year}).json()


def edited_sheet(folder, season_end=2027, scale=1.0):
    """A copy of the cap sheet for another season, or with every exception's amount scaled."""
    caps = pd.read_csv(cap_sheet.DATA / "team_caps.csv")
    tpe = pd.read_csv(cap_sheet.DATA / "trade_exceptions.csv")
    caps["season_end"] = season_end
    amounts = ["non_taxpayer_mle_mm", "bi_annual_mm", "room_exception_mm"]
    caps[amounts] *= scale
    tpe["amount_mm"] *= scale
    caps.to_csv(folder / "team_caps.csv", index=False)
    tpe.to_csv(folder / "trade_exceptions.csv", index=False)
    return folder


def test_team_cap_sends_the_aprons_only_when_published(client, tmp_path, monkeypatch):
    body = team_cap(client, "CLE")
    assert (body["first_apron_mm"], body["second_apron_mm"]) == APRONS_MM[2027]

    assert 2031 not in APRONS_MM
    copied = partial(cap_sheet.team_cap_inputs, folder=edited_sheet(tmp_path, season_end=2031))
    monkeypatch.setattr(webapp, "team_cap_inputs", copied)
    body = team_cap(client, "CLE", 2031)
    assert body["available"] is True
    assert body["first_apron_mm"] is None and body["second_apron_mm"] is None


@pytest.mark.parametrize("team, year", [("CLE", 2025), ("AAA", 2027)])
def test_team_cap_not_covered_is_unchanged(client, team, year):
    assert team_cap(client, team, year) == {"available": False}


def test_exception_ids_are_unique_and_survive_a_new_amount(client, tmp_path):
    def by_id(**kwargs):
        rows = [e for t in OWN_FIRSTS for e in cap_sheet.team_cap_inputs(t, 2027, **kwargs)["exceptions"]]
        assert len({e["id"] for e in rows}) == len(rows) > 30
        return {e["id"]: e["amount_mm"] for e in rows}

    before, after = by_id(), by_id(folder=edited_sheet(tmp_path, scale=0.5))
    assert list(before) == list(after)
    assert all(after[i] < before[i] for i in before)


def test_only_trade_exceptions_have_an_expiry_date(client):
    rows = [e for t in OWN_FIRSTS for e in team_cap(client, t)["exceptions"]]
    assert {e["kind"] for e in rows} == {"trade_exception", "non_taxpayer_mle", "bi_annual", "room_exception"}
    for e in rows:
        if e["kind"] == "trade_exception":
            assert datetime.date.fromisoformat(e["expires"]) >= DAY
        else:
            assert e["expires"] is None


# --- /api/analyze: apron position ---------------------------------------------------------


def apron(out, key):
    return tuple(out["salary"][f"team_{key}_{f}"] for f in ("apron_before_mm", "apron_after_mm", "tier_assumed"))


def position(mm):
    return "below_first_apron" if mm <= FIRST else "first_apron" if mm <= SECOND else "second_apron"


@pytest.mark.parametrize(
    "room, tier",
    [(30, "below_first_apron"), (27, "below_first_apron"), (20, "first_apron"),
     (27 - (SECOND - FIRST), "first_apron"), (10, "second_apron"), (-20, "second_apron")],
)
def test_apron_salary_moves_with_the_trade_and_agrees_with_the_tier(client, room, tier):
    a = side("AAA", (CARL, 8.0), salary_bracket="auto", first_apron_room_mm=room)
    b = side("BBB", (BOB, 35.0), salary_bracket="auto", first_apron_room_mm=5)
    out = analyze(client, request(a, b))
    before, after, assumed = apron(out, "a")
    assert before == pytest.approx(FIRST - room, abs=1e-3)
    assert after - before == pytest.approx(27.0)
    assert position(after) == out["salary"]["team_a_bracket"] == tier
    assert assumed is False
    assert apron(out, "b") == (pytest.approx(FIRST - 5), pytest.approx(FIRST - 32), False)


@pytest.mark.parametrize(
    "extra, assumed",
    [({"salary_bracket": "auto"}, True), ({"salary_bracket": "first_apron"}, False), ({}, False)],
)
def test_no_apron_room_means_no_apron_salary(client, extra, assumed):
    out = analyze(client, request(side("AAA", (ALICE,), **extra), side("BBB", (BOB,))))
    assert apron(out, "a") == (None, None, assumed)


def test_a_chosen_tier_is_not_assumed_when_room_is_sent_too(client):
    a = side("AAA", (CARL, 8.0), salary_bracket="below_first_apron", first_apron_room_mm=10)
    out = analyze(client, request(a, side("BBB", (BOB, 35.0))))
    assert out["salary"]["team_a_bracket"] == "below_first_apron"
    assert apron(out, "a") == (pytest.approx(FIRST - 10), pytest.approx(FIRST + 17), False)


def test_season_without_published_aprons(client):
    a = side("AAA", (CARL, 8.0), salary_bracket="auto", first_apron_room_mm=20)
    out = analyze(client, request(a, side("BBB", (BOB, 35.0)), league_year=2030))
    assert apron(out, "a") == (None, None, False)


def ring(*salaries):
    """OKC sends Alice to DET, DET sends Bob to CHI, CHI sends Chip to OKC."""
    moves = zip(("OKC", "DET", "CHI"), (ALICE, BOB, CHIP), salaries, ("DET", "CHI", "OKC"), (5, 10, 15), strict=True)
    return [side(t, (p, mm, to), salary_bracket="auto", first_apron_room_mm=room) for t, p, mm, to, room in moves]


def test_three_teams_each_have_their_own_position(client):
    out = analyze(client, request(*ring(20.0, 25.0, 40.0)))
    for key, room, added in (("a", 5, 20), ("b", 10, -5), ("c", 15, -15)):
        assert apron(out, key) == (pytest.approx(FIRST - room), pytest.approx(FIRST - room + added), False)
        assert position(apron(out, key)[1]) == out["salary"][f"team_{key}_bracket"]


def test_unknown_salary_hides_the_position_after_for_both_teams_it_touches(client, minimal_pool_df):
    """OKC sends the player with no salary on file and DET gets him. CHI has no part in it."""
    minimal_pool_df.loc[minimal_pool_df["player_id"] == ALICE, "salary_mm"] = float("nan")
    out = analyze(client, request(*ring(None, 25.0, 40.0)))
    assert apron(out, "a") == (pytest.approx(FIRST - 5), None, False)
    assert apron(out, "b") == (pytest.approx(FIRST - 10), None, False)
    assert apron(out, "c") == (pytest.approx(FIRST - 15), pytest.approx(FIRST - 30), False)


@pytest.mark.parametrize("year, expected", [(2027, APRONS_MM[2027]), (2030, (None, None))])
def test_analyze_sends_the_aprons_only_when_published(client, year, expected):
    salary = analyze(client, request(side("AAA", (ALICE,)), side("BBB", (BOB,)), league_year=year))["salary"]
    assert (salary["first_apron_mm"], salary["second_apron_mm"]) == expected


@pytest.mark.parametrize(
    "extra, chosen",
    [
        ({"salary_bracket": "auto"}, False),
        ({"salary_bracket": "auto", "first_apron_room_mm": 20}, False),
        ({"salary_bracket": "below_first_apron"}, True),
        ({"salary_bracket": "second_apron", "first_apron_room_mm": 20}, True),
        # Left out, the tier is below the first apron and is not worked out from the room.
        ({}, True),
        ({"first_apron_room_mm": -50}, True),
    ],
)
def test_tier_chosen_by_hand(client, minimal_pool_df, extra, chosen):
    body = request(side("AAA", (ALICE,), **extra), side("BBB", (BOB,), salary_bracket="auto"))
    direct = trade_logic.analyze_trade(minimal_pool_df, body["team_a"], body["team_b"], league_year=2027)
    for salary in (analyze(client, body)["salary"], direct["salary"]):
        assert (salary["team_a_tier_chosen"], salary["team_b_tier_chosen"]) == (chosen, False)


# --- /api/analyze: hard caps --------------------------------------------------------------

STANDARD = ([(ALICE, 40.0)], 35.0, "standard_tpe")
EXPANDED = ([(ALICE, 20.0)], 25.0, "expanded_tpe")
AGGREGATED = ([(ALICE, 20.0), (CARL, 20.0)], 35.0, "aggregated_tpe")
TOO_MUCH = ([(CARL, 8.0)], 90.0, "over_limit")
CASH = {"cash": [{"amount_mm": 1.0}]}


def hard_caps(out, key="a"):
    return tuple(out["salary"][f"team_{key}_hard_cap_{when}"] for when in ("before", "after"))


@pytest.mark.parametrize(
    "trade, extra, expected",
    [
        (STANDARD, {}, (None, None)),
        (STANDARD, {"hard_cap": "first"}, ("first", "first")),
        (STANDARD, {"hard_cap": "second"}, ("second", "second")),
        (EXPANDED, {}, (None, "first")),
        (AGGREGATED, {}, (None, "second")),
        (STANDARD, CASH, (None, "second")),
        # The strictest wins, wherever it comes from.
        (EXPANDED, {"hard_cap": "second"}, ("second", "first")),
        (AGGREGATED, {"hard_cap": "first"}, ("first", "first")),
        (EXPANDED, CASH, (None, "first")),
        (STANDARD, {"hard_cap": "first", **CASH}, ("first", "first")),
        # A team over the second apron cannot send cash, so sending it sets no cap.
        (STANDARD, {"salary_bracket": "second_apron", **CASH}, (None, None)),
        # A trade that breaks the salary rules relies on none of them.
        (TOO_MUCH, {}, (None, None)),
        (TOO_MUCH, {"hard_cap": "second"}, ("second", "second")),
    ],
)
def test_hard_cap_before_and_after(client, trade, extra, expected):
    sent, incoming, rule = trade
    out = analyze(client, request(side("AAA", *sent, **extra), side("BBB", (BOB, incoming))))
    assert [r["id"] for r in out["salary"]["team_a_rules"]] == [rule]
    assert hard_caps(out) == expected
    # The team receiving the cash is not capped by it.
    assert hard_caps(out, "b")[0] is None
    if trade is STANDARD:
        assert hard_caps(out, "b")[1] == "first"  # it takes back 40 for 35


def test_hard_cap_the_trade_would_break_is_still_named(client):
    a = side("AAA", (CARL, 8.0), first_apron_room_mm=10, hard_cap="first")
    out = analyze(client, request(a, side("BBB", (BOB, 35.0))))
    assert [r["id"] for r in out["salary"]["team_a_rules"]] == ["hard_cap"]
    assert hard_caps(out) == ("first", "first")


@pytest.mark.parametrize(
    "extra, expected",
    [({}, (None, None)), ({"hard_cap": "first"}, ("first", "first")), (CASH, (None, "second"))],
)
def test_hard_cap_after_with_an_unknown_salary_is_only_what_is_known(client, minimal_pool_df, extra, expected):
    minimal_pool_df.loc[minimal_pool_df["player_id"] == ALICE, "salary_mm"] = float("nan")
    out = analyze(client, request(side("AAA", (ALICE,), **extra), side("BBB", (BOB, 35.0))))
    assert out["salary"]["team_a_rules"] == []
    assert hard_caps(out) == expected


# --- /api/analyze: which exception a rule used --------------------------------------------


def exc(id_, amount, kind="trade_exception", **extra):
    return {"kind": kind, "amount_mm": amount, **({"id": id_} if id_ else {}), **extra}


def used(client, incoming, exceptions, sent=(), **extra):
    """{player: exception id} for AAA's rules, when it takes Bob and then Chip at these salaries."""
    b = side("BBB", *zip((BOB, CHIP), incoming, strict=False))
    out = analyze(client, request(side("AAA", *sent, exceptions=exceptions, **extra), b))
    rules = out["salary"]["team_a_rules"]
    return {n: r["exception_id"] for r in rules for n in r["players"] or [r["id"]]}, [r["id"] for r in rules]


CLOSE = [exc("low", 35.0), exc("high", 35.25)]
OVER = {"salary_bracket": "first_apron"}


@pytest.mark.parametrize(
    "incoming, exceptions, extra, expected",
    [
        ([20.0], [exc("only", 20.0)], {}, ["only"]),
        # Below the first apron each stretches by $0.25M, so "low" has the limit "high" has as its amount.
        ([35.1], CLOSE, {}, ["low"]),
        ([35.4], CLOSE, {}, ["high"]),
        ([35.1], CLOSE[::-1], {}, ["high"]),
        # Over it neither does.
        ([35.0], CLOSE, OVER, ["low"]),
        ([35.1], CLOSE, OVER, ["high"]),
        ([20.0], [exc("old", 20.0, prior_season=True), exc("new", 20.0)], OVER, ["new"]),
        # Equal amounts: any one will do, but two players need both.
        ([18.0], [exc("one", 20.0), exc("two", 20.0)], {}, ["one"]),
        ([18.0, 18.0], [exc("one", 20.0), exc("two", 20.0)], {}, ["one", "two"]),
        ([18.0, 18.0], [exc("one", 20.0), exc("two", 20.0)], OVER, ["one", "two"]),
        ([28.0, 9.0], [exc("small", 10.0), exc("big", 30.0)], {}, ["big", "small"]),
        ([12.0], [exc("tpe", 5.0), exc("mle", None, "non_taxpayer_mle")], {}, ["mle"]),
        ([20.0, 5.0], [exc("tpe", 20.0), exc("bae", 5.477, "bi_annual")], {}, ["tpe", "bae"]),
        ([5.0, 9.0], [exc("room", 9.366, "room_exception")], {"cap_room_mm": 5.0}, [None, "room"]),
        # An old client sends no id.
        ([20.0], [exc(None, 20.0)], {}, [None]),
        ([35.4], [exc("low", 35.0), exc(None, 35.25)], {}, [None]),
    ],
)
def test_rule_names_the_exception_it_used(client, incoming, exceptions, extra, expected):
    ids, rules = used(client, incoming, exceptions, **extra)
    assert ids == dict(zip((NAMES[BOB], NAMES[CHIP]), expected, strict=False))
    assert not {"over_limit", "hard_cap"} & set(rules)


@pytest.mark.parametrize(
    "rule, incoming, extra",
    [
        ("standard_tpe", [20.0], {"sent": [(ALICE, 20.0)]}),
        ("nothing_back", [], {"sent": [(ALICE, 20.0)]}),
        ("over_limit", [90.0], {}),
        ("cap_room", [30.0], {"cap_room_mm": 30.0}),
        ("hard_cap", [35.0], {"hard_cap": "first", "first_apron_room_mm": 10}),
    ],
)
def test_rule_that_rests_on_no_exception_names_none(client, rule, incoming, extra):
    ids, rules = used(client, incoming, CLOSE, **extra)
    assert rules == [rule] and list(ids.values()) == [None]


def test_minimum_contract_uses_no_exception(client):
    b = side("BBB", (BOB, 3.0))
    b["players"][0]["minimum_contract"] = True
    rules = analyze(client, request(side("AAA", exceptions=CLOSE), b))["salary"]["team_a_rules"]
    assert [(r["id"], r["exception_id"]) for r in rules] == [("minimum", None)]


def test_exception_from_team_cap_can_be_sent_back_and_is_named(client):
    listed = next(e for e in team_cap(client, "MEM")["exceptions"] if e["amount_mm"] > 20)
    ids, _ = used(client, [listed["amount_mm"]], [listed])
    assert ids == {NAMES[BOB]: listed["id"]}


def test_sending_ids_changes_nothing_else_for_old_clients(client):
    def out(*exceptions):
        return analyze(client, request(side("AAA", exceptions=list(exceptions)), side("BBB", (BOB, 35.4))))

    new, old = out(*CLOSE), out(exc(None, 35.0), exc(None, 35.25))
    assert new["salary"]["team_a_rules"][0].pop("exception_id") == "high"
    assert old["salary"]["team_a_rules"][0].pop("exception_id") is None
    assert [e.pop("id") for e in new["salary"]["team_a_exceptions"]] == ["low", "high"]
    assert [e.pop("id") for e in old["salary"]["team_a_exceptions"]] == [None, None]
    assert new == old


# --- /api/analyze: the state of each exception sent ---------------------------------------


def states(client, incoming, exceptions, sent=(), trade_date=None, **extra):
    """(id, state, reason) for each exception AAA sent, and whether AAA's side passes."""
    b = side("BBB", *zip((BOB, CHIP), incoming, strict=False))
    body = request(side("AAA", *sent, exceptions=exceptions, **extra), b, trade_date=trade_date)
    salary = analyze(client, body)["salary"]
    assert salary["team_b_exceptions"] == []
    rows = salary["team_a_exceptions"]
    assert [e["kind"] for e in rows] == [e["kind"] for e in exceptions]
    return [(e["id"], e["state"], e["reason"]) for e in rows], salary["team_a_ok"]


MLE = exc("mle", 15.0, "non_taxpayer_mle")
OLD = exc("old", 20.0, prior_season=True)
ROOM = exc("room", 9.366, "room_exception")
GIVEN_UP = "This trade uses cap room, which gives up this exception."
UNDECIDED = "Not decided, because a salary is not on file."


@pytest.mark.parametrize(
    "incoming, exceptions, extra, expected, ok",
    [
        ([20.0], [MLE, exc("tpe", 20.0)], {}, [("mle", "available", None), ("tpe", "used", None)], True),
        ([90.0], [MLE], {}, [("mle", "available", None)], False),
        (
            [20.0],
            [MLE, OLD, exc("new", 20.0)],
            OVER,
            [
                ("mle", "blocked", "Not available over the first apron."),
                ("old", "blocked", "Made in an earlier season, so not available over the first apron."),
                ("new", "used", None),
            ],
            True,
        ),
        ([5.0, 9.0], [ROOM, MLE], {"cap_room_mm": 5.0}, [("room", "used", None), ("mle", "blocked", GIVEN_UP)], True),
        ([5.0], [ROOM, MLE], {"cap_room_mm": 5.0}, [("room", "available", None), ("mle", "blocked", GIVEN_UP)], True),
        # The hard cap stops the trade, so nothing is used.
        ([20.0], [OLD], {"hard_cap": "first", "first_apron_room_mm": 10}, [("old", "available", None)], False),
        # The same exception twice, with and without ids: the first is used.
        ([18.0], [OLD, OLD], {}, [("old", "used", None), ("old", "available", None)], True),
        ([18.0], [exc(None, 20.0)] * 2, {}, [(None, "used", None), (None, "available", None)], True),
        ([18.0, 18.0], [exc(None, 20.0)] * 2, {}, [(None, "used", None)] * 2, True),
    ],
)
def test_state_of_each_exception(client, incoming, exceptions, extra, expected, ok):
    assert states(client, incoming, exceptions, **extra) == (expected, ok)


@pytest.mark.parametrize("sends_unknown", [True, False])
def test_exceptions_are_undecided_when_a_salary_is_unknown(client, sends_unknown):
    unknown = ALICE if sends_unknown else BOB
    rows = [{**r, "salary_2023_24": None} if r["player_id"] == unknown else r for r in MINIMAL_PLAYER_ROWS]
    pool = enrich_player_pool(pd.DataFrame(rows))
    app.dependency_overrides[get_player_pool] = lambda: pool
    sent = [exc("tpe", 40.0), MLE, exc("gone", 40.0, expires="2026-12-25")]
    # Over the apron, where MLE would be blocked if the tier were certain.
    got, ok = states(client, [None], sent, sent=[(ALICE,)], **OVER)
    assert ok is None
    gone = "Expires 25 December 2026, before the trade on 26 December 2026."
    assert got == [("tpe", None, UNDECIDED), ("mle", None, UNDECIDED), ("gone", "blocked", gone)]


def test_exception_works_until_the_day_it_expires(client):
    tpe = exc("tpe", 20.0, expires="2027-02-05")
    for day in (None, "2027-02-04", "2027-02-05"):
        assert states(client, [20.0], [tpe], trade_date=day) == ([("tpe", "used", None)], True)
    late = "Expires 5 February 2027, before the trade on 10 February 2027."
    assert states(client, [20.0], [tpe], trade_date="2027-02-10") == ([("tpe", "blocked", late)], False)
    # An equal one that is still good is used, and the order sent is kept.
    got, ok = states(client, [20.0], [tpe, exc("new", 20.0)], trade_date="2027-02-10")
    assert ok is True and got == [("tpe", "blocked", late), ("new", "used", None)]
    # Without a last day it never expires.
    assert states(client, [20.0], [exc(None, 20.0)], trade_date="2027-02-10") == ([(None, "used", None)], True)


# --- /api/picks ---------------------------------------------------------------------------


def picks(client, team=None, league_year=2027):
    params = {"league_year": league_year, **({"team": team} if team else {})}
    return client.get("/api/picks", params=params).json()


@pytest.mark.parametrize(
    "team, pick_id, year, rnd, origin, holder, status, reason",
    [
        ("DET", "DET_2028_1st", 2028, 1, ["DET"], "DET", "clear", "outright"),
        ("BRK", "BKN_2032_1st_via_DEN", 2032, 1, ["DEN"], "BKN", "clear", "outright"),
        ("BOS", "BOS_2028_1st", 2028, 1, ["BOS"], "BOS", "uncertain", "no first"),
        ("ATL", "ATL_2027_1st_via_MIL-NOP", 2027, 1, ["MIL", "NOP"], "ATL", "uncertain", "no first"),
        ("NOP", "NOP_2027_1st", 2027, 1, ["NOP"], "NOP", "swap", "swap decides"),
        ("NOP", "NOP_2029_1st_via_DAL-HOU-PHX", 2029, 1, ["DAL", "HOU", "PHX"], "NOP", "swap", "swap decides"),
        ("DET", "2028_2nd", 2028, 2, [], None, "generic", "does not track"),
        (None, "2028_1st_unprotected", 2028, 1, [], None, "generic", "does not track"),
        ("DET", "swap_2027_favorable", 2027, None, [], None, "generic", "does not track"),
    ],
)
def test_pick_facts(client, team, pick_id, year, rnd, origin, holder, status, reason):
    p = next(p for p in picks(client, team)["picks"] if p["id"] == pick_id)
    assert p["label"] and p["trade_value"] > 0  # what old clients read
    assert (p["year"], p["round"], p["original_teams"], p["holder"]) == (year, rnd, origin, holder)
    assert p["status"] == status and reason in p["status_reason"]


def test_frozen_picks_are_listed_apart(client):
    found = set()
    for team in OWN_FIRSTS:
        body = picks(client, team)
        assert "frozen" not in {p["status"] for p in body["picks"]}
        assert not {p["id"] for p in body["frozen"]} & {p["id"] for p in body["picks"]}
        for p in body["frozen"]:
            assert (p["status"], p["holder"], p["round"]) == ("frozen", team, 1)
            assert p["label"] and "not allow" in p["status_reason"] and "trade_value" not in p
            found.add(p["id"])
    assert found == {"BOS_2032_1st", "CLE_2033_1st", "MIN_2032_1st", "PHX_2032_1st"}


def test_analyze_refuses_a_frozen_pick(client):
    frozen = picks(client, "BOS")["frozen"][0]["id"]
    body = request(side("BOS", (ALICE, 20.0), picks=[frozen]), side("DET", (BOB, 20.0)))
    r = client.post("/api/analyze", json=body)
    assert r.status_code == 400 and "frozen" in r.json()["detail"]


@pytest.mark.parametrize("team", [None, "AAA"])
def test_unknown_team_has_no_frozen_picks(client, team):
    body = picks(client, team)
    assert body["frozen"] == [] and body["picks"]


def test_frozen_picks_go_once_the_draft_is_over(client, set_today):
    def frozen(team, year):
        return [p["id"] for p in picks(client, team, year)["frozen"]]

    assert frozen("BOS", 2032) == ["BOS_2032_1st"]
    assert frozen("BOS", 2033) == [] and frozen("CLE", 2033) == ["CLE_2033_1st"]
    set_today(datetime.date(2032, 7, 15))
    assert frozen("BOS", 2027) == [] and frozen("CLE", 2027) == ["CLE_2033_1st"]


@pytest.mark.parametrize(
    "team, league_year, first",
    [("DET", 2027, 2027), ("PHO", 2027, 2027), ("DET", 2030, 2030), ("DET", 2033, 2033)],
)
def test_drafts_on_file_for_a_team(client, team, league_year, first):
    body = picks(client, team, league_year)
    assert body["drafts"] == list(range(first, 2034))
    assert body["as_of"] == "2026-12-21"


@pytest.mark.parametrize("team", [None, "AAA"])
def test_unknown_team_has_no_drafts_on_file(client, team):
    body = picks(client, team)
    assert body["drafts"] == [] and body["as_of"] == "2026-12-21"


def test_drafts_on_file_drop_one_that_is_over(client, set_today):
    set_today(datetime.date(2028, 7, 15))
    assert picks(client, "DET", 2027)["drafts"] == [2029, 2030, 2031, 2032, 2033]


def test_drafts_on_file_include_one_the_team_has_no_first_in(client):
    body = picks(client, "IND")
    held = {p["year"] for p in body["picks"] + body["frozen"] if p["round"] == 1}
    assert set(body["drafts"]) - held == {2029}


# --- /api/analyze: back-to-back first-round picks -----------------------------------------


def stepien(client, *sides, **extra):
    """The findings by team key, once they are known to match each team's list of checks."""
    rules = analyze(client, request(*sides, **extra))["trade_rules"]
    for key, found in rules["stepien"].items():
        checks = [c for c in rules[key] if c["rule"] == "Back-to-back first-round picks"]
        assert all(set(c) == {"rule", "status", "detail", "source"} for c in checks)
        assert [(c["status"], c["detail"]) for c in checks] == [(f["status"], f["detail"]) for f in found or []]
    return rules["stepien"]


@pytest.mark.parametrize(
    "team, sent, expected",
    [
        ("DET", ["DET_2028_1st", "DET_2029_1st"], [("fail", [2028, 2029])]),
        # IND has already traded its 2029 first.
        ("IND", ["IND_2028_1st"], [("fail", [2028, 2029])]),
        ("DET", ["DET_2028_1st", "DET_2029_1st", "DET_2030_1st"], [("fail", [2028, 2029]), ("fail", [2029, 2030])]),
        # ATL's other 2027 first may not convey.
        ("ATL", ["ATL_2028_1st"], [("undecided", [2027, 2028])]),
        ("DET", ["DET_2028_1st"], []),
        ("DET", ["2028_2nd"], []),
        ("AAA", ["2028_1st_unprotected"], [("unchecked", [])]),
    ],
)
def test_stepien_findings_name_the_years(client, team, sent, expected):
    found = stepien(client, side(team, (ALICE, 20.0), picks=sent), side("CHI", (BOB, 20.0)))
    assert [(f["status"], f["years"]) for f in found["team_a"]] == expected
    assert all(set(f) == {"status", "years", "detail"} and f["detail"] for f in found["team_a"])
    assert found["team_b"] is None  # it sends no picks


def test_stepien_findings_in_a_later_season_leave_out_earlier_drafts(client):
    a = side("IND", (ALICE, 20.0), picks=["IND_2030_1st"])
    assert [f["years"] for f in stepien(client, a, side("CHI", (BOB, 20.0)))["team_a"]] == [[2029, 2030]]
    assert stepien(client, a, side("CHI", (BOB, 20.0)), league_year=2030)["team_a"] == []


def test_stepien_findings_for_three_teams(client):
    sides = ring(20.0, 25.0, 40.0)
    sides[1]["picks"] = [{"id": "DET_2027_1st", "to": "CHI"}]
    sides[2]["picks"] = [{"id": f"CHI_{y}_1st", "to": "OKC"} for y in (2030, 2031)]
    found = stepien(client, *sides)
    assert list(found) == ["team_a", "team_b", "team_c"]
    assert found["team_a"] is None and found["team_b"] == []
    assert [(f["status"], f["years"]) for f in found["team_c"]] == [("fail", [2030, 2031])]


# --- /api/analyze: suggestions a client can apply -----------------------------------------


def value_tip(out):
    return next(s for s in out["balance_suggestions"] if s["category"] == "value")


def gap(out):
    return max(abs(out["trade_value"][f"{t['key']}_net"]) for t in out["teams"])


def apply(body, action):
    """The same request with the picks added, as a client would do it."""
    body = copy.deepcopy(body)
    sender = next(s for s in (body["team_a"], body["team_b"], *body["more_teams"]) if s["label"] == action["from"])
    sender["picks"] = [*sender.get("picks", []), *({"id": i, "to": action["to"]} for i in action["pick_ids"])]
    return body


@pytest.mark.parametrize(
    "sides, sender, to",
    [
        ([side("DET", (CARL, 20.0)), side("CHI", (ALICE, 20.0))], "DET", "CHI"),
        ([side("DET", (ALICE, 20.0)), side("CHI", (CARL, 20.0))], "CHI", "DET"),
        # Already sending one, in the short form; and a label in the player data's spelling.
        ([side("DET", (CARL, 20.0), picks=["DET_2027_1st"]), side("CHI", (EVO, 20.0))], "DET", "CHI"),
        ([side("BRK", (CARL, 20.0)), side("CHI", (EVO, 20.0))], "BRK", "CHI"),
        ([side("OKC", (ALICE, 20.0, "DET")), side("DET", (CARL, 20.0, "CHI")), side("CHI", (CHIP, 20.0, "OKC"))],
         "DET", "OKC"),
        ([side("OKC", (ALICE, 20.0, "DET")), side("DET", (BOB, 20.0, "CHI")), side("CHI", (CARL, 20.0, "OKC"))],
         "CHI", "OKC"),
    ],
)  # fmt: skip
def test_applying_the_action_narrows_the_gap(client, sides, sender, to):
    body = request(*sides)
    before = analyze(client, body)
    action = value_tip(before)["action"]
    assert (action["kind"], action["from"], action["to"]) == ("add_picks", sender, to)
    assert action["pick_ids"]
    after = analyze(client, apply(body, action))
    assert gap(after) < gap(before)


@pytest.mark.parametrize("ahead", ["DEN", "AAA"], ids=["no pick fits", "not an NBA team"])
def test_no_action_when_no_pick_can_be_named(client, ahead):
    tip = value_tip(analyze(client, request(side(ahead, (CARL, 20.0)), side("CHI", (ALICE, 20.0)))))
    assert tip["title"].startswith(ahead)
    assert set(tip) == {"category", "title", "detail"}


def test_action_leaves_out_picks_from_drafts_before_the_trade_date(client):
    """The gap is too big for DET's picks, so it offers all it can: its 2027 first too, until that draft is over."""

    def years(body):
        action = value_tip(analyze(client, body))["action"]
        assert gap(analyze(client, apply(body, action))) < gap(analyze(client, body))
        return {TEAM_PICKS[i]["draft_year"] for i in action["pick_ids"]}

    sides = side("DET", (CARL, 20.0)), side("CHI", (EVO, 20.0))
    assert 2027 in years(request(*sides))
    late = years(request(*sides, trade_date="2027-07-15"))
    assert late and min(late) >= 2028
