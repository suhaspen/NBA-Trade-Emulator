"""
Salaries that count differently for the team getting a player than for the team sending him.

- ``new_extension``: a rookie-scale extension that starts next season (the "poison pill"). The team
  sending him counts this season's salary. The team getting him counts the average of this season
  and every season of the extension.
- ``trade_bonus``: a share of the pay left on his contract, not counting option years, paid when he is
  traded. The team getting him adds it to his salary, spread evenly over those seasons. It cannot take
  him past his maximum salary, and he may give up some or all of it to make a trade work.

data/trade_salary_terms.csv is kept by hand. ``seasons_mm`` is his salary in $M for this season and
each later one that is not an option year, and ``max_share`` is his maximum salary as a share of the
cap. Players already at their maximum are left out, because their bonus would be zero.

Sources:
- https://www.hoopsrumors.com/2025/11/nine-players-affected-by-poison-pill-provision-in-2025-26.html
- https://www.hoopsrumors.com/2018/12/hoops-rumors-glossary-trade-kickers.html
"""

from __future__ import annotations

import csv
from datetime import date
from functools import lru_cache
from pathlib import Path

from cap_sheet import DATA
from salary_data import normalize_name

TERMS_CSV = "trade_salary_terms.csv"
BONUS_SOURCE = "https://www.hoopsrumors.com/2018/12/hoops-rumors-glossary-trade-kickers.html"
EXTENSION_SOURCE = "https://www.hoopsrumors.com/2025/11/nine-players-affected-by-poison-pill-provision-in-2025-26.html"

# Season end year -> salary cap in $M, and first and last day of the regular season.
CAP_MM = {2027: 164.961}
REGULAR_SEASON = {2027: (date(2026, 10, 20), date(2027, 4, 11))}
# What a one-year minimum deal counts for, however long the player has been in the league.
ONE_YEAR_MINIMUM = {2026: 2_296_274, 2027: 2_449_421}


@lru_cache(maxsize=4)
def load_terms(folder: Path = DATA) -> dict[tuple[int, str], dict[str, str]]:
    path = folder / TERMS_CSV
    if not path.is_file():
        return {}
    with path.open(encoding="utf-8", newline="") as f:
        return {(int(r["season_end"]), normalize_name(r["player"])): r for r in csv.DictReader(f)}


def season_left(league_year: int, day: date) -> float:
    """Share of the regular season, and so of this season's pay, still to come."""
    first, last = REGULAR_SEASON[league_year]
    days = (last - first).days + 1
    return min(max((last - day).days + 1, 0), days) / days


def trade_bonus_mm(row: dict[str, str], day: date) -> float:
    """What the bonus adds to this season's salary if the player is traded on ``day``."""
    league_year = int(row["season_end"])
    now, *later = (float(s) for s in row["seasons_mm"].split(";"))
    owed = now * season_left(league_year, day) + sum(later)
    bonus = float(row["percent"]) / 100 * owed / (1 + len(later))
    return max(0.0, min(bonus, float(row["max_share"]) * CAP_MM[league_year] - now))


def is_one_year_minimum(salary_mm: float | None, years_left: float | None, league_year: int) -> bool:
    """True for the exact amount a one-year minimum deal counts for."""
    minimum = ONE_YEAR_MINIMUM.get(league_year)
    # An unknown salary can be None or NaN, and neither comes close to the minimum.
    return minimum is not None and years_left == 1 and abs((salary_mm or 0.0) * 1e6 - minimum) < 1
