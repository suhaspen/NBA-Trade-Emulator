"""
Team cap sheet: what each team can use in a trade besides matching salary.

Two files, updated by ``python -m data_update``:

- data/team_caps.csv: one row per team, with apron salary, hard cap, exceptions and roster size
- data/trade_exceptions.csv: one row per trade exception

Blank means none. ``check`` holds a doubt about the row, such as two sources that disagree.
Figures come from jjnba.com (CC BY 4.0) unless ``source`` says otherwise. They are public
estimates, not league accounting, so the app fills them into the form for the user to edit.
"""

from __future__ import annotations

import csv
import os
import re
import unicodedata
from datetime import date
from pathlib import Path
from typing import Any

from cba_rules import APRONS_MM, first_apron_mm
from picks import normalize_team

# The tests point this at a fixed copy, so that updating the data cannot break them.
DATA = Path(os.environ.get("TRADE_EMULATOR_DATA_DIR") or Path(__file__).resolve().parent / "data").resolve()
CREDIT = {"name": "jjnba.com", "url": "https://jjnba.com/", "license": "CC BY 4.0"}


def _rows(path: Path) -> list[dict[str, str]]:
    if not path.is_file():
        return []
    with path.open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def _number(text: str) -> float | None:
    return float(text) if text.strip() else None


def _slug(name: str) -> str:
    """"Vít Krejčí" -> "vit_krejci"."""
    text = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")


def team_cap_inputs(
    team: str, league_year: int, *, today: date | None = None, folder: Path = DATA
) -> dict[str, Any] | None:
    """Trade form inputs for one team, or None if the sheet does not cover it that season."""
    code = normalize_team(team)
    row = next(
        (r for r in _rows(folder / "team_caps.csv") if r["team"] == code and int(r["season_end"]) == league_year),
        None,
    )
    if code is None or row is None:
        return None
    today = today or date.today()
    exceptions, doubts, dates = [], [row["check"]], [row["as_of"]]
    for e in _rows(folder / "trade_exceptions.csv"):
        expires = date.fromisoformat(e["expires"])
        if e["team"] != code or expires < today:
            continue
        exceptions.append(
            {
                # Built from what does not change as the exception is used up.
                "id": f"{code}_trade_exception_{_slug(e['player'])}",
                "kind": "trade_exception",
                "amount_mm": round(float(e["amount_mm"]), 3),
                # They last one year, so this one was made before the league year began on 1 July.
                "prior_season": expires < date(league_year, 7, 1),
                "note": f"{e['player']}, to {expires.isoformat()}",
                "player": e["player"],
                "expires": expires.isoformat(),
            }
        )
        dates.append(e["as_of"])
        if e["check"]:
            doubts.append(f"{e['player']} exception: {e['check']}")
    for kind, column in (
        ("non_taxpayer_mle", "non_taxpayer_mle_mm"),
        ("bi_annual", "bi_annual_mm"),
        ("room_exception", "room_exception_mm"),
    ):
        if amount := _number(row[column]):
            exceptions.append(
                {
                    "id": f"{code}_{kind}_{league_year}",
                    "kind": kind,
                    "amount_mm": amount,
                    "prior_season": False,
                    "note": "",
                    "expires": None,  # not in the data
                }
            )
    # None for a season without published aprons.
    first, second = APRONS_MM.get(league_year, (None, None))
    return {
        "team": code,
        "first_apron_mm": first,
        "second_apron_mm": second,
        "first_apron_room_mm": round(first_apron_mm(league_year) - float(row["apron_salary_mm"]), 3),
        "hard_cap": row["hard_cap"] or None,
        "cap_room_mm": _number(row["cap_room_mm"]),
        "exceptions": exceptions,
        "standard_players": int(row["standard_players"]),
        "as_of": min(dates),
        "doubts": [d for d in doubts if d],
        "credit": CREDIT,
    }
