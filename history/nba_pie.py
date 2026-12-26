"""
Download past-season PIE from NBA.com, to translate PIE into the RAPTOR scale.

READ FIRST: NBA.com's terms (https://www.nba.com/termsofuse) limit its statistics to news
reporting or private, non-commercial use. The files go to data/nba_com/, which git ignores.
Do not commit or publish them.

NBA.com does not answer from cloud servers, so run this on a home computer:

  python -m history.nba_pie                       # 1996-97 to 2025-26, one request each
  python -m history.nba_pie --seasons 2022        # one season, by the year it ends in
  python -m history.nba_pie --import-json pie_seasons.json

Finished seasons are skipped, so it can be stopped and started again. If NBA.com refuses the
script, open www.nba.com in a browser, paste history/nba_pie_browser.js into the console and
import the file it saves.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import httpx
import pandas as pd

from history.sources import IDS_CSV, RAPTOR_CSV, ROOT

NBA_DIR = ROOT / "data" / "nba_com"
URL = "https://stats.nba.com/stats/leaguedashplayerstats"
FIRST_SEASON, LAST_SEASON = 1997, 2026  # PIE starts in 1996-97; raise LAST_SEASON each summer
PAUSE_SECONDS = 3.0
HEADERS = {
    "User-Agent": "Mozilla/5.0",
    "Accept": "application/json",
    "Referer": "https://www.nba.com/",
    "Origin": "https://www.nba.com",
}
COLUMNS = {
    "PLAYER_ID": "nba_id",
    "PLAYER_NAME": "player_name",
    "TEAM_ID": "team",  # his last team that season
    "AGE": "age",
    "GP": "games_played",
    "MIN": "min_per_game",
    "PIE": "pie",
    "NET_RATING": "net_rating",
    "OFF_RATING": "off_rating",
    "DEF_RATING": "def_rating",
    "TS_PCT": "ts_pct",
}


def season_id(end_year: int) -> str:
    return f"{end_year - 1}-{end_year % 100:02d}"


def request_params(end_year: int) -> dict[str, str]:
    """The endpoint wants every filter present, even when blank."""
    blank = (
        "College Conference Country DateFrom DateTo Division DraftPick DraftYear GameScope "
        "GameSegment Height Location Outcome PlayerExperience PlayerPosition SeasonSegment "
        "ShotClockRange StarterBench VsConference VsDivision Weight"
    ).split()
    return {
        **dict.fromkeys(blank, ""),
        "LastNGames": "0",
        "LeagueID": "00",
        "MeasureType": "Advanced",
        "Month": "0",
        "OpponentTeamID": "0",
        "PORound": "0",
        "PaceAdjust": "N",
        "PerMode": "PerGame",
        "Period": "0",
        "PlusMinus": "N",
        "Rank": "N",
        "Season": season_id(end_year),
        "SeasonType": "Regular Season",
        "TeamID": "0",
        "TwoWay": "0",
    }


def tidy_season(payload: dict, end_year: int) -> pd.DataFrame:
    """Reply for one season to a table. Raises if the reply is empty or not as expected."""
    result = payload["resultSets"][0]
    df = pd.DataFrame(result["rowSet"], columns=result["headers"])
    missing = [c for c in COLUMNS if c not in df.columns]
    if missing or df.empty:
        raise ValueError(f"{season_id(end_year)}: no rows, or missing columns {missing}")
    if df["PLAYER_ID"].duplicated().any():
        raise ValueError(f"{season_id(end_year)}: a player is listed twice")
    df = df[list(COLUMNS)].rename(columns=COLUMNS)
    if df["min_per_game"].max() > 60:
        raise ValueError(f"{season_id(end_year)}: minutes are totals, expected per game")
    df.insert(1, "season", end_year)
    return df


def season_file(end_year: int, folder: Path = NBA_DIR) -> Path:
    return folder / f"pie_{end_year}.csv"


def save(df: pd.DataFrame, end_year: int, folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    df.to_csv(season_file(end_year, folder), index=False)
    print(f"{season_id(end_year)}: {len(df)} players")


def download(seasons: list[int], folder: Path = NBA_DIR) -> None:
    todo = [s for s in seasons if not season_file(s, folder).exists()]
    print(f"{len(seasons) - len(todo)} seasons already saved, {len(todo)} to download")
    with httpx.Client(headers=HEADERS, timeout=60) as client:
        for i, end_year in enumerate(todo):
            if i:
                time.sleep(PAUSE_SECONDS)
            reply = client.get(URL, params=request_params(end_year))
            reply.raise_for_status()  # Stop at the first refusal instead of retrying.
            save(tidy_season(reply.json(), end_year), end_year, folder)


def import_json(path: Path, folder: Path = NBA_DIR) -> None:
    """Read the file nba_pie_browser.js saves: {"2022": <NBA.com reply>, ...}."""
    for end_year, payload in json.loads(path.read_text(encoding="utf-8")).items():
        save(tidy_season(payload, int(end_year)), int(end_year), folder)


def load(folder: Path = NBA_DIR) -> pd.DataFrame:
    files = sorted(folder.glob("pie_*.csv"))
    if not files:
        raise SystemExit(f"No seasons in {folder}: run python -m history.nba_pie first")
    return pd.concat([pd.read_csv(f) for f in files], ignore_index=True)


def join_raptor(pie: pd.DataFrame, raptor: pd.DataFrame, ids: pd.DataFrame) -> pd.DataFrame:
    """PIE rows with RAPTOR alongside, matched on ids and season."""
    raptor = raptor.drop(columns="player_name")
    return pie.merge(ids, on="nba_id", validate="many_to_one").merge(
        raptor, on=["player_id", "season"], validate="one_to_one"
    )


def check(pie: pd.DataFrame, raptor: pd.DataFrame, ids: pd.DataFrame) -> pd.DataFrame:
    """Per season: how much of the league matched, and whether both sources agree on minutes."""
    both = join_raptor(pie, raptor, ids)
    gap = (both["games_played"] * both["min_per_game"] - both["mp_regular"]).abs()
    # min_per_game is rounded to a tenth, which alone can be 4 minutes over 82 games.
    both["disagrees"] = gap > 5 + 0.05 * both["games_played"]
    expected = raptor[raptor["mp_regular"] > 0].groupby("season").size()
    out = both.groupby("season").agg(matched=("nba_id", "size"), minutes_disagree=("disagrees", "sum"))
    out.insert(0, "nba_players", pie.groupby("season").size())
    out.insert(1, "raptor_players", expected)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description="Download past PIE from NBA.com for private use")
    ap.add_argument("--seasons", type=int, nargs="+", default=range(FIRST_SEASON, LAST_SEASON + 1))
    ap.add_argument("--import-json", type=Path)
    args = ap.parse_args()
    if args.import_json:
        import_json(args.import_json)
    else:
        download(list(args.seasons))
    print(check(load(), pd.read_csv(RAPTOR_CSV), pd.read_csv(IDS_CSV)).to_string())


if __name__ == "__main__":
    main()
