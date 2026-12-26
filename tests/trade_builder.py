"""Builds trades between real rosters from the fixed copy of the data, for tests that need many of them."""

from __future__ import annotations

import random
from typing import Any

import pandas as pd
import pytest

from trade_logic import load_player_pool
from cap_sheet import DATA

LEAGUE_YEAR = 2027
# A fixed day, so signing dates and the deadline never change an answer.
TRADE_DATE = "2026-12-26"

FINDINGS = "See 'What the test bank found' in tests/README.md."


def known_bug(what: str) -> pytest.MarkDecorator:
    """
    Marks a test of the right behavior that the app does not have yet.

    ``strict`` makes the test fail once the bug is fixed, so that the mark is removed with it.
    """
    return pytest.mark.xfail(strict=True, reason=f"Known bug: {what} {FINDINGS}")


_pool: pd.DataFrame | None = None


def real_pool() -> pd.DataFrame:
    """The 30 rosters. Shared, so a test that changes it must copy it first."""
    global _pool
    if _pool is None:
        _pool = load_player_pool(DATA / "players.csv")
    return _pool


def teams() -> list[str]:
    return sorted(real_pool()["team"].unique())


def roster(team: str) -> list[int]:
    """Ids of a team's players with a salary on file."""
    pool = real_pool()
    return [int(i) for i in pool[(pool["team"] == team) & pool["salary_mm"].notna()]["player_id"]]


def side(label: str, player_ids: list[int] = (), to: str | None = None, **fields: Any) -> dict[str, Any]:
    players = [{"player_id": i, **({"to": to} if to else {})} for i in player_ids]
    return {"label": label, "salary_bracket": "below_first_apron", "players": players, **fields}


def trade(*sides: dict[str, Any], **fields: Any) -> dict[str, Any]:
    """Body of POST /api/analyze."""
    team_a, team_b, *more = sides
    return {
        "league_year": LEAGUE_YEAR,
        "trade_date": TRADE_DATE,
        "team_a": team_a,
        "team_b": team_b,
        "more_teams": more,
        **fields,
    }


def simple_trade(**fields: Any) -> dict[str, Any]:
    return trade(side("OKC", roster("OKC")[:1]), side("DEN", roster("DEN")[:1]), **fields)


def ring(count: int, each: int) -> dict[str, Any]:
    """Every team sends ``each`` players to the next one."""
    codes = teams()[:count]
    return trade(*(side(t, roster(t)[:each], to=codes[(i + 1) % count]) for i, t in enumerate(codes)))


def random_trade(rng: random.Random, count: int = 2) -> dict[str, Any]:
    """A trade of one to three players a team, at random tiers, with random cap figures."""
    codes = rng.sample(teams(), count)
    sides = []
    for code in codes:
        others = [c for c in codes if c != code]
        s = side(
            code,
            salary_bracket=rng.choice(["below_first_apron", "first_apron", "second_apron", "auto"]),
            first_apron_room_mm=rng.choice([None, round(rng.uniform(-30, 30), 3)]),
            hard_cap=rng.choice([None, None, "first", "second"]),
        )
        s["players"] = [{"player_id": i, "to": rng.choice(others)} for i in rng.sample(roster(code), rng.randint(1, 3))]
        if rng.random() < 0.3:
            s["exceptions"] = [{"kind": "trade_exception", "amount_mm": round(rng.uniform(1, 20), 3)}]
        if rng.random() < 0.2:
            s["cash"] = [{"amount_mm": round(rng.uniform(0.2, 9), 3), "to": rng.choice(others)}]
        sides.append(s)
    return trade(*sides)
