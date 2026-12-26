"""The real files in data/, which every other test leaves alone."""

import json
from datetime import date
from pathlib import Path

import pandas as pd

from cash_rights import load_rights
from data_update.check import problems
from data_update.compare import FILES, HOLDS_FILE, read_rows
from picks import OWN_FIRSTS

LIVE = Path(__file__).resolve().parents[1] / "data"


def test_the_app_can_rely_on_the_data_files():
    season_end = int(json.loads((LIVE / "season.json").read_text())["salary_season"][:4]) + 1
    # Judged on the day of the last update, because exceptions and restrictions run out after it.
    day = max(date.fromisoformat(r["as_of"]) for r in read_rows(LIVE / "team_caps.csv")[1])
    assert problems(LIVE, season_end, day) == []


def test_holds_name_a_file_and_give_a_reason():
    for r in read_rows(LIVE / HOLDS_FILE)[1]:
        assert r["file"] in FILES and r["column"] and float(r["theirs"]) > 0 and r["reason"], r


def test_every_player_has_an_impact_rating():
    listed = pd.concat([pd.read_csv(LIVE / f) for f in ("players.csv", "absent_players.csv")])
    assert set(listed["player_id"]) <= set(pd.read_csv(LIVE / "player_impact.csv")["player_id"])


def test_cash_and_draft_rights_are_complete():
    cash = read_rows(LIVE / "team_cash.csv")[1]
    assert sorted(r["team"] for r in cash) == sorted(OWN_FIRSTS)
    rights = read_rows(LIVE / "draft_rights.csv")[1]
    assert {r["team"] for r in rights} <= set(OWN_FIRSTS)
    assert len(load_rights(LIVE)) == len(rights)  # each draft slot once
