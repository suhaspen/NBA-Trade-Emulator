"""Infer current NBA season id for stats.nba.com (e.g. '2025-26') from the calendar."""

from __future__ import annotations

from datetime import date


def nba_season_id(today: date | None = None) -> str:
    """
    Season runs Oct → Jun. October–December use (Y)-(Y+1); Jan–Sep use (Y-1)-(Y).
    """
    d = today or date.today()
    y, m = d.year, d.month
    if m >= 10:
        return f"{y}-{str(y + 1)[-2:]}"
    return f"{y - 1}-{str(y)[-2:]}"


def nba_season_end_calendar_year(today: date | None = None) -> int:
    """Year in which the season ends (used for pick discounting in the app)."""
    d = today or date.today()
    y, m = d.year, d.month
    if m >= 10:
        return y + 1
    return y


# Last day of each announced draft. Years not listed use an estimate, because the draft
# falls in the last full week of June (2024: 26-27, 2025: 25-26, 2026: 23-24).
DRAFT_LAST_DAY = {
    2024: date(2024, 6, 27),
    2025: date(2025, 6, 26),
    2026: date(2026, 6, 24),
}
ESTIMATED_DRAFT_LAST_DAY = (6, 26)


def next_draft_year(today: date | None = None) -> int:
    """Year of the next draft that has not finished. Picks from earlier drafts are gone."""
    d = today or date.today()
    last_day = DRAFT_LAST_DAY.get(d.year, date(d.year, *ESTIMATED_DRAFT_LAST_DAY))
    return d.year if d <= last_day else d.year + 1
