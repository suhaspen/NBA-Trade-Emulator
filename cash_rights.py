"""
Cash and draft rights: the parts of a trade that carry no salary.

Two files, kept by hand:

- data/team_cash.csv: cash each team has sent and received in trades this season, in $M
- data/draft_rights.csv: drafted players who have not signed, and the team that holds their rights

Neither has a trade value here. Limits and minimums: https://cbaguide.com/transactions/trades/traderules/
"""

from __future__ import annotations

import csv
from datetime import date
from pathlib import Path
from typing import Any

from cap_sheet import DATA
from picks import normalize_team
from season_utils import next_draft_year

# Most cash a team can send in trades in one season, and separately receive, by season end year.
CASH_LIMIT_MM = {2027: 8.495}
# Less than this does not count as something a team gives up: with two teams, and with three or more.
MIN_CASH_MM, MIN_CASH_MULTI_MM = 0.11, 1.1
# A player taken in one of the last three drafts always counts as an NBA prospect. Later it is a judgement.
SURE_PROSPECT_DRAFTS = 3


def _rows(path: Path) -> list[dict[str, str]]:
    if not path.is_file():
        return []
    with path.open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def cash_used(team: str, season_end: int, folder: Path = DATA) -> dict[str, Any] | None:
    """Cash a team has already moved this season and the limit, or None if the sheet does not cover it."""
    code, limit = normalize_team(team), CASH_LIMIT_MM.get(season_end)
    for r in _rows(folder / "team_cash.csv"):
        if limit and r["team"] == code and int(r["season_end"]) == season_end:
            return {
                "limit_mm": limit,
                "sent_mm": float(r["sent_mm"]),
                "received_mm": float(r["received_mm"]),
                "as_of": r["as_of"],
            }
    return None


def load_rights(folder: Path = DATA) -> dict[str, dict[str, Any]]:
    """Draft rights by id. The id is the draft slot, so links keep working when rights change hands."""
    out = {}
    for r in _rows(folder / "draft_rights.csv"):
        year, rnd = int(r["draft_year"]), int(r["round"])
        rights_id = f"rights_{year}_{rnd}_{r['pick_in_round']}"
        out[rights_id] = {
            "id": rights_id,
            "label": f"{r['player']} (draft rights, {year} {'1st' if rnd == 1 else '2nd'} round)",
            "holder": r["team"],
            "draft_year": year,
            "as_of": r["as_of"],
        }
    return out


def rights_held(team: str) -> list[dict[str, Any]]:
    """Draft rights one team holds, latest draft first."""
    code = normalize_team(team)
    held = [r for r in load_rights().values() if code and r["holder"] == code]
    return sorted(held, key=lambda r: -r["draft_year"])


def resolve_rights(rights_id: str, team: str) -> dict[str, Any]:
    """Look up draft rights, rejecting them if an NBA team offers ones it does not hold."""
    rights = load_rights().get(rights_id)
    if rights is None:
        raise ValueError(f"Unknown draft rights: {rights_id}")
    code = normalize_team(team)
    if code and rights["holder"] != code:
        raise ValueError(f"{team} does not hold {rights['label']} in this app's data; {rights['holder']} does.")
    return rights


def is_sure_prospect(draft_year: int, day: date) -> bool:
    """Whether the player was taken in one of the three drafts before ``day``."""
    return draft_year >= next_draft_year(day) - SURE_PROSPECT_DRAFTS
