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
        return season_label(y + 1)
    return season_label(y)


def season_label(end_year: int) -> str:
    return f"{end_year - 1}-{end_year % 100:02d}"


def nba_season_end_calendar_year(today: date | None = None) -> int:
    """
    Year the current league year ends in. A new one starts on 1 July, with new salary limits.

    So from July to September this is a year ahead of ``nba_season_id``, which stays on the
    last season played because that is the newest one with stats.
    """
    d = today or date.today()
    return d.year + 1 if d.month >= 7 else d.year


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
