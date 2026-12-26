"""Players offered to fix a failed salary check: each one works when applied, and nothing else is offered."""

import copy
import datetime

import pytest
from fastapi.testclient import TestClient

import trade_logic
import trade_rules
from cap_sheet import team_cap_inputs
from trade_logic import EVEN_MARGIN, MAX_FIX_SALARY_MM, MAX_FIXES, analyze_trade, load_player_pool
from webapp import SideInput, app, get_player_pool

DAY = datetime.date(2026, 12, 26)
CHRISTIE, WATSON = 1631108, 1631212
NAJI_MARSHALL = 1630230

# The first team is the one over its salary limit.
ALLOWED = [("DAL", CHRISTIE), ("CLE", WATSON)]
CONDITIONAL = [("IND", 1626204), ("WAS", 1642860)]  # Larry Nance Jr. for Will Riley
MIXED = [("OKC", 1628392), ("SAS", 1630170)]  # Isaiah Hartenstein for Devin Vassell
VETO = [("BRK", 1631169), ("POR", 203081)]  # Josh Minott for Damian Lillard, who must agree anyway
# Georges Niang fits, and then GSW loses more value than BRK gains.
UNEQUAL = [("GSW", 1630541, "BRK"), ("BRK", 1629021, "NOP"), ("NOP", 1630529, "GSW")]
THREE = [("CLE", 1628418, "SAC"), ("SAC", 1643567, "MEM"), ("MEM", 1642907, "CLE")]
FIXABLE = pytest.mark.parametrize(
    "trade", [ALLOWED, CONDITIONAL, MIXED, VETO, THREE, UNEQUAL],
    ids=["allowed", "conditional", "mixed", "veto", "three teams", "unequal"],
)


@pytest.fixture(scope="module")
def full_pool():
    return load_player_pool()


@pytest.fixture
def pool(full_pool):
    """A copy that a test can change."""
    return full_pool.copy()


@pytest.fixture
def client(pool):
    app.dependency_overrides[get_player_pool] = lambda: pool
    yield TestClient(app)
    app.dependency_overrides.clear()


def side(team, player_id, to=None, **extra):
    """One team sending one player, with its cap sheet filled in as the form does."""
    cap = team_cap_inputs(team, 2027, today=DAY) or {}
    fields = ("first_apron_room_mm", "hard_cap", "cap_room_mm", "exceptions", "standard_players")
    inputs = {k: cap[k] for k in fields if k in cap}
    players = [{"player_id": player_id, "to": to}]
    return {"label": team, "salary_bracket": "auto", "players": players, **inputs, **extra}


def request(sides):
    a, b, *more = sides
    return {"league_year": 2027, "trade_date": str(DAY), "team_a": a, "team_b": b, "more_teams": more}


def analyze(client, sides):
    r = client.post("/api/analyze", json=request(sides))
    assert r.status_code == 200, r.text
    return r.json()


def fixes(out):
    return [s for s in out["balance_suggestions"] if s["category"] == "salary_fix"]


def offered(out):
    return [p["player_id"] for s in fixes(out) for p in s["action"]["players"]]


def apply(sides, action):
    assert action["kind"] == "add_players"
    sides = copy.deepcopy(sides)
    sender = next(s for s in sides if s["label"] == action["from"])
    sender["players"] += [{"player_id": p["player_id"], "to": action["to"]} for p in action["players"]]
    return sides


def conditions(out):
    rules = out["trade_rules"]
    checks = [*rules["general"], *(c for t in out["teams"] for c in rules[t["key"]])]
    return {c["detail"] for c in checks if c["status"] == "condition"}


@FIXABLE
def test_every_offer_works_when_applied(client, pool, trade):
    sides = [side(*t) for t in trade]
    before = analyze(client, sides)
    assert before["salary"]["trade_legal"] is False
    offers = fixes(before)
    assert 1 <= len(offers) <= MAX_FIXES

    order = []
    for offer in offers:
        action = offer["action"]
        assert action["from"] == trade[0][0]
        assert action["to"] in [t[0] for t in trade[1:]]
        after = analyze(client, apply(sides, action))
        status = after["trade_rules"]["status"]
        assert status in ("allowed", "conditional")
        assert after["salary"]["trade_legal"] is True
        for new in conditions(after) - conditions(before):
            assert new in offer["detail"]
        assert ("still apply" in offer["detail"]) == bool(conditions(after) & conditions(before))
        nets = {t["label"]: after["trade_value"][f"{t['key']}_net"] for t in after["teams"]}
        winner = after["verdict"]["verdict_team"]
        value = f"favor {winner} by {nets[winner]:.1f} points" if winner in nets else "roughly even"
        assert value in offer["detail"]

        (player,) = action["players"]
        row = pool.set_index("player_id").loc[player["player_id"]]
        assert row["player_name"] == player["player_name"] and row["team"] == action["from"]
        assert row["salary_mm"] <= MAX_FIX_SALARY_MM and row["trade_value_score"] <= EVEN_MARGIN
        order.append((status == "conditional", row["salary_mm"]))
    # Allowed outright first, then smaller salaries.
    assert order == sorted(order)
    if trade is MIXED:
        assert {conditional for conditional, _ in order} == {True, False}


def test_nothing_is_offered_when_the_trade_already_passes(client):
    sides = [side(*t) for t in ALLOWED]
    fixed = analyze(client, apply(sides, fixes(analyze(client, sides))[0]["action"]))
    assert fixed["salary"]["trade_legal"] is True and fixes(fixed) == []


def test_nothing_is_offered_when_no_small_addition_works(client):
    out = analyze(client, [side("OKC", 1627936), side("DEN", 1627750)])  # Alex Caruso for Jamal Murray
    assert out["salary"]["trade_legal"] is False and fixes(out) == []


def test_nothing_is_offered_when_both_teams_fail(client):
    def over_second_apron(team, *players):
        specs = [{"player_id": pid, "match_salary_mm": mm} for pid, mm in players]
        return {"label": team, "salary_bracket": "second_apron", "players": specs}

    # Neither can combine salaries, so 15 does not fit under 10 and 10, nor two 10s under 15 and 5.
    a = over_second_apron("DAL", (CHRISTIE, 10.0), (NAJI_MARSHALL, 10.0))
    out = analyze(client, [a, over_second_apron("CLE", (WATSON, 15.0), (1628418, 5.0))])
    assert (out["salary"]["team_a_ok"], out["salary"]["team_b_ok"]) == (False, False)
    assert fixes(out) == []


def test_nothing_is_offered_when_one_team_fails_and_another_is_undecided(client, pool):
    pool.loc[pool["player_id"] == 1642865, "salary_mm"] = float("nan")
    # DAL still takes back too much, whatever GSW and OKC exchange.
    trade = [("DAL", CHRISTIE, "CLE"), ("CLE", WATSON, "DAL"), ("GSW", 1642865, "OKC"), ("OKC", 1627936, "GSW")]
    out = analyze(client, [side(*t) for t in trade])
    assert [out["salary"][f"team_{k}_ok"] for k in "abcd"] == [False, True, None, None]
    assert fixes(out) == []


@pytest.mark.parametrize("label, no_roster", [("My team", False), ("DAL", True)])
def test_nothing_is_offered_for_a_team_without_a_roster(client, pool, label, no_roster):
    if no_roster:
        pool.drop(pool[(pool["team"] == "DAL") & (pool["player_id"] != CHRISTIE)].index, inplace=True)
    out = analyze(client, [side("DAL", CHRISTIE, label=label), side("CLE", WATSON)])
    assert out["salary"]["team_a_ok"] is False and fixes(out) == []


@pytest.mark.parametrize("case", ["in the trade", "unknown salary", "salary too high", "worth too much"])
def test_a_player_who_should_not_be_offered(client, pool, case):
    """Marcus Sasser is offered until one thing about him changes."""
    sides = [side(*t) for t in ALLOWED]
    sasser = pool["player_name"] == "Marcus Sasser"
    player_id = int(pool.loc[sasser, "player_id"].iloc[0])
    assert player_id in offered(analyze(client, sides))
    if case == "in the trade":
        # Counted at $0, so the trade still fails.
        sides[0]["players"].append({"player_id": player_id, "match_salary_mm": 0.0})
    elif case == "unknown salary":
        pool.loc[sasser, "salary_mm"] = float("nan")
    elif case == "salary too high":
        pool.loc[sasser, "salary_mm"] = MAX_FIX_SALARY_MM + 0.01
    else:
        pool.loc[sasser, "trade_value_score"] = EVEN_MARGIN + 0.01
    out = analyze(client, sides)
    assert out["salary"]["trade_legal"] is False
    assert player_id not in offered(out)
    assert offered(out)  # others still are


def test_a_player_who_signed_too_recently_is_not_offered(client, monkeypatch):
    sides = [side(*t) for t in ALLOWED]
    assert NAJI_MARSHALL not in offered(analyze(client, sides))
    monkeypatch.setattr(trade_rules, "load_restrictions", dict)
    assert NAJI_MARSHALL in offered(analyze(client, sides))


def test_a_player_whose_trade_cannot_be_checked_is_left_out(client, monkeypatch):
    sides = [side(*t) for t in ALLOWED]
    first, *_ = offered(analyze(client, sides))
    check = trade_logic.analyze_trade

    def refuse(pool, team_a, *args, **kwargs):
        if any(p["player_id"] == first for p in team_a["players"]):
            raise ValueError("Too many players and exceptions to check")
        return check(pool, team_a, *args, **kwargs)

    monkeypatch.setattr(trade_logic, "analyze_trade", refuse)
    left = offered(analyze(client, sides))
    assert left and first not in left


def test_nothing_is_offered_after_the_deadline(client, monkeypatch):
    body = {**request([side(*t) for t in ALLOWED]), "trade_date": "2027-03-01"}
    monkeypatch.setattr(trade_logic, "analyze_trade", None)  # webapp has its own name for it
    out = client.post("/api/analyze", json=body).json()
    assert out["salary"]["trade_legal"] is False and fixes(out) == []


def test_fixes_can_be_left_out_and_inputs_are_not_changed(pool, monkeypatch):
    teams = [SideInput(**side(*t)).model_dump() for t in ALLOWED]
    before = copy.deepcopy(teams)
    assert fixes(analyze_trade(pool, *teams, 2027, DAY))
    assert teams == before

    def fail(*args):
        raise AssertionError("looked for fixes")

    monkeypatch.setattr(trade_logic, "suggest_salary_fixes", fail)
    assert fixes(analyze_trade(pool, *teams, 2027, DAY, salary_fixes=False)) == []
