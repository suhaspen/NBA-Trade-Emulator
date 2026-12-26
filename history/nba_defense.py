"""
Defensive stats from NBA.com, to estimate the defensive half of RAPTOR.

READ FIRST: NBA.com's terms (https://www.nba.com/termsofuse) limit its statistics to news
reporting or private, non-commercial use. The files go to data/nba_com/, which git ignores.
Do not commit or publish them.

Three kinds, each starting when NBA.com's do:
- steals, blocks and defensive rebounds, from 1996-97;
- shots taken against a player and how many fewer went in than usual for those shooters, from 2013-14;
- contested shots, deflections, charges, screen assists and loose balls, from 2017-18. (2015-16 and
  2016-17 exist but are incomplete.)

Get them with history/nba_defense_browser.js, then:
  python -m history.nba_defense --import-json nba_defense_seasons.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd

from history.nba_pie import NBA_DIR

BOX = ["DREB", "STL", "BLK"]
SHOTS = ["D_FGA", "SAVED"]
HUSTLE = [
    "CONTESTED_SHOTS_2PT",
    "CONTESTED_SHOTS_3PT",
    "DEFLECTIONS",
    "CHARGES_DRAWN",
    "SCREEN_ASSISTS",
    "DEF_LOOSE_BALLS_RECOVERED",
]
FIRST_SEASON = {"defense": 1997, "defend": 2014, "hustle": 2018}
FEATURES = [c.lower() for c in BOX + SHOTS + HUSTLE]
# Minutes of league-average play mixed into each rate. Shots saved swing more by luck.
PRIOR_MINUTES = 200.0
SAVED_PRIOR_MINUTES = 1000.0


def tidy(payload: dict) -> pd.DataFrame:
    """The browser file as one row per player-season of season totals, blank before a stat existed."""
    tables = {}
    for name, first in FIRST_SEASON.items():
        columns = payload[name]["columns"]
        seasons = [
            pd.DataFrame(rows, columns=columns).assign(season=int(year))
            for year, rows in payload[name]["seasons"].items()
            if int(year) >= first
        ]
        tables[name] = pd.concat(seasons, ignore_index=True).rename(
            columns={"PLAYER_ID": "nba_id", "CLOSE_DEF_PERSON_ID": "nba_id"}
        )
    shots = tables["defend"]
    shots["SAVED"] = shots["NORMAL_FG_PCT"] * shots["D_FGA"] - shots["D_FGM"]
    # A player who changed position is listed once per position.
    shots = shots.groupby(["nba_id", "season"], as_index=False)[SHOTS].sum()
    out = tables["defense"][["nba_id", "season", "MIN", *BOX]]
    for more in (shots, tables["hustle"][["nba_id", "season", *HUSTLE]]):
        out = out.merge(more, on=["nba_id", "season"], how="left", validate="one_to_one")
    return out


def rates(totals: pd.DataFrame) -> pd.DataFrame:
    """Each stat per 36 minutes, above or below that season's average."""
    out = totals[["nba_id", "season"]].copy()
    season = totals["season"]
    for c in BOX + SHOTS + HUSTLE:
        known = totals[c].notna()
        minutes = totals["MIN"].where(known).groupby(season).transform("sum")
        league = totals[c].groupby(season).transform("sum") / minutes.where(minutes > 0)
        prior = SAVED_PRIOR_MINUTES if c == "SAVED" else PRIOR_MINUTES
        out[c.lower()] = ((totals[c] + prior * league) / (totals["MIN"] + prior) - league) * 36
    return out


def load(folder: Path = NBA_DIR) -> pd.DataFrame:
    path = folder / "defense.csv"
    if not path.is_file():
        raise SystemExit(f"No {path}: see history/nba_defense.py for how to get it")
    return rates(pd.read_csv(path))


def main() -> None:
    ap = argparse.ArgumentParser(description="Import NBA.com defensive stats for private use")
    ap.add_argument("--import-json", type=Path, required=True)
    df = tidy(json.loads(ap.parse_args().import_json.read_text(encoding="utf-8")))
    NBA_DIR.mkdir(parents=True, exist_ok=True)
    df.to_csv(NBA_DIR / "defense.csv", index=False)
    print(df.groupby("season").agg(players=("nba_id", "size"), shots=("D_FGA", "count"), hustle=("DEFLECTIONS", "count")).to_string())


if __name__ == "__main__":
    main()
