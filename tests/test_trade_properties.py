"""Facts about a whole answer that must hold for any trade, checked on random trades between real rosters."""

import copy
import json
import random
import re
from datetime import date

import pandas as pd
import pytest

from cap_sheet import DATA
from trade_logic import analyze_trade
from trade_rules import NO_TRADES_AFTER

from tests.trade_builder import real_pool, random_trade, roster, side, trade

SEEDS = range(12)
SIZES = [2, 2, 2, 3, 3, 4, 8]


def run(body, pool=None, **kwargs):
    return analyze_trade(
        real_pool() if pool is None else pool,
        body["team_a"],
        body["team_b"],
        body["league_year"],
        date.fromisoformat(body["trade_date"]),
        body["more_teams"],
        **kwargs,
    )


def trades(seed):
    rng = random.Random(seed)
    return [random_trade(rng, count) for count in SIZES]


def sides_of(body):
    return [body["team_a"], body["team_b"], *body["more_teams"]]


def by_team(result):
    """The parts of the answer that belong to one team, without the order the teams were given in."""
    out = {}
    for t in result["teams"]:
        key = t["key"]
        out[t["label"]] = {
            "ok": result["salary"][f"{key}_ok"],
            "rules": sorted((r["id"], r["salary_mm"], tuple(sorted(r["players"]))) for r in result["salary"][f"{key}_rules"]),
            "net": result["trade_value"][f"{key}_net"],
            "checks": sorted((c["rule"], c["status"], c["detail"]) for c in result["trade_rules"][key]),
            "apron": result["salary"][f"{key}_apron_after_mm"],
        }
    return out


@pytest.mark.parametrize("seed", SEEDS)
def test_the_order_of_the_teams_does_not_matter(seed):
    for body in trades(seed):
        turned = trade(*sides_of(body)[::-1])
        one, other = run(body, salary_fixes=False), run(turned, salary_fixes=False)
        assert one["trade_rules"]["status"] == other["trade_rules"]["status"]
        assert by_team(one) == by_team(other)
        assert one["verdict"]["verdict_team"] == other["verdict"]["verdict_team"]


@pytest.mark.parametrize("seed", SEEDS)
def test_the_verdict_follows_from_the_checks_shown(seed):
    for body in trades(seed):
        r = run(body, salary_fixes=False)
        keys = [t["key"] for t in r["teams"]]
        oks = [r["salary"][f"{k}_ok"] for k in keys]
        found = {c["status"] for k in ["general", *keys] for c in r["trade_rules"][k]}
        assert r["salary"]["trade_legal"] is all(oks)
        expected = (
            "not_allowed"
            if False in oks or "fail" in found
            else "undecided"
            if "undecided" in found
            else "conditional"
            if "condition" in found
            else "allowed"
        )
        assert r["trade_rules"]["status"] == expected
        # Each answer names the rule it rests on, with a source to check it against.
        for k in keys:
            assert r["salary"][f"{k}_rules"]
            for rule in [*r["salary"][f"{k}_rules"], *r["trade_rules"][k]]:
                assert rule["source"].startswith("https://")


@pytest.mark.parametrize("seed", SEEDS)
def test_salary_and_value_add_up(seed):
    files = [pd.read_csv(DATA / name) for name in ("players.csv", "absent_players.csv")]
    raw = pd.concat(files).drop_duplicates("player_id").set_index("player_id")["salary_2023_24"]
    for body in trades(seed):
        r = run(body, salary_fixes=False)
        keys = [t["key"] for t in r["teams"]]
        assert sum(r["trade_value"][f"{k}_net"] for k in keys) == pytest.approx(0, abs=0.01 * len(keys))
        for k, s in zip(keys, sides_of(body)):
            sent = sum(raw[p["player_id"]] for p in s["players"]) / 1e6
            assert r["salary"][f"{k}_outgoing_mm"] == pytest.approx(sent, abs=0.006)
        assert len(r["profiles"]) == sum(len(s["players"]) + len(s.get("cash", [])) for s in sides_of(body))


@pytest.mark.parametrize("seed", SEEDS)
def test_the_answer_is_valid_json_repeatable_and_leaves_its_input_alone(seed):
    for body in trades(seed):
        before = copy.deepcopy(body)
        text = json.dumps(run(body), allow_nan=False)
        assert body == before
        assert json.dumps(run(body)) == text


@pytest.mark.parametrize("seed", SEEDS)
def test_one_missing_salary_never_gives_a_pass_or_reads_as_zero(seed):
    rng = random.Random(seed)
    for body in trades(seed):
        s = rng.choice(sides_of(body))
        player = rng.choice(s["players"])["player_id"]
        pool = real_pool().copy()
        row = pool["player_id"] == player
        pool.loc[row, "salary_mm"] = float("nan")
        name = str(pool.loc[row, "player_name"].iloc[0])

        r = run(body, pool)
        assert r["trade_rules"]["status"] in ("undecided", "not_allowed")
        assert r["salary"]["trade_legal"] is not True
        to = next(p["to"] for p in s["players"] if p["player_id"] == player)
        for t in r["teams"]:
            if t["label"] in (s["label"], to):
                assert r["salary"][f"{t['key']}_ok"] is None
                assert r["salary"][f"{t['key']}_rules"] == []
                assert r["salary"][f"{t['key']}_apron_after_mm"] is None
        profile = next(p for p in r["profiles"] if p["player_name"] == name)
        assert profile["salary_mm"] is None and profile["aggregation_salary_mm"] is None
        assert not profile["salary_known"]
        # A team that is hard-capped can really have $0.0M of room, so look only at what is said about this salary.
        said = [i["detail"] for i in r["balance_suggestions"] if name in i["detail"]]
        assert said and not re.search(r"\$0(\.0+)?M", " ".join([r["verdict"]["salary_cap_note"], *said]))


@pytest.mark.parametrize("day, allowed", [("2027-02-11", True), ("2027-02-12", False), ("2027-04-11", False), ("2027-04-12", True)])
def test_the_deadline_is_the_last_day_and_ends_with_the_season(day, allowed):
    assert NO_TRADES_AFTER[2027] == (date(2027, 2, 11), date(2027, 4, 11))
    body = trade(side("OKC", roster("OKC")[:1]), side("DEN", roster("DEN")[:1]), trade_date=day)
    late = [c for c in run(body, salary_fixes=False)["trade_rules"]["general"] if c["rule"] == "Trade deadline"]
    assert (late == []) == allowed


def test_cash_that_only_a_missing_salary_could_allow_is_not_decided():
    sent = roster("OKC")[0]
    s = side("OKC", [sent], salary_bracket="second_apron", cash=[{"amount_mm": 1.0, "to": "DEN"}])
    body = trade(s, side("DEN", roster("DEN")[:1]))

    def status(pool=None):
        found = [c for c in run(body, pool, salary_fixes=False)["trade_rules"]["team_a"] if c["rule"] == "Cash over the second apron"]
        return [c["status"] for c in found]

    pool = real_pool().copy()
    pool.loc[pool["player_id"] == sent, "salary_mm"] = float("nan")
    assert status() == ["fail"]
    assert status(pool) == ["undecided"]
