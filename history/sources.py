"""
Download player history from two free sources into data/history/.

  - FiveThirtyEight RAPTOR (CC BY 4.0, credit required): impact rating and minutes per
    player and season, 1976-77 to 2021-22. https://github.com/fivethirtyeight/data
  - Wikidata (CC0): birth dates, joined on the Basketball-Reference player id that both
    sources carry. No names are matched.

Run from the repo root:
  python -m history.sources            # everything
  python -m history.sources raptor     # one of: raptor, births, ids

``ids`` pairs each Basketball-Reference id with the NBA.com id, also from Wikidata.

Seasons are numbered by the year they end in: 2022 is 2021-22.
"""

from __future__ import annotations

import argparse
import io
from pathlib import Path

import httpx
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
HISTORY_DIR = ROOT / "data" / "history"
RAPTOR_CSV = HISTORY_DIR / "raptor_seasons.csv"
BIRTHS_CSV = HISTORY_DIR / "birth_dates.csv"
IDS_CSV = HISTORY_DIR / "player_ids.csv"

RAPTOR_URL = (
    "https://raw.githubusercontent.com/fivethirtyeight/data/master/"
    "nba-raptor/historical_RAPTOR_by_team.csv"
)
WIKIDATA_URL = "https://query.wikidata.org/sparql"
USER_AGENT = "trade-emulator-history/1.0"

# P2685 is the Basketball-Reference NBA player id, P569 is date of birth. Every
# non-deprecated date is fetched, so that disagreements can be counted.
BIRTHS_QUERY = """
SELECT ?item ?bref ?dob ?precision ?rank WHERE {
  ?item wdt:P2685 ?bref .
  OPTIONAL {
    ?item p:P569 ?statement .
    ?statement wikibase:rank ?rank ;
               psv:P569 ?value .
    ?value wikibase:timeValue ?dob ;
           wikibase:timePrecision ?precision .
    FILTER(?rank != wikibase:DeprecatedRank)
  }
}
"""
# P3647 is the NBA.com player id.
IDS_QUERY = "SELECT ?bref ?nba WHERE { ?item wdt:P2685 ?bref ; wdt:P3647 ?nba . }"
DAY_PRECISION = 11
MAX_SPREAD_DAYS = 31


def tidy_raptor(raw: pd.DataFrame) -> pd.DataFrame:
    """One row per player and season, from the per-team, per-season-type file.

    Ratings are possession-weighted across teams, regular season and playoffs, which
    reproduces FiveThirtyEight's own per-player file. ``mp_regular`` leaves playoffs out.
    """
    df = raw.copy()
    rates = ["raptor_offense", "raptor_defense", "raptor_total"]
    # Rows with no possessions still carry a rating; the small weight keeps them defined.
    weight = df["poss"].clip(lower=1e-6)
    for c in rates:
        df[c] = df[c] * weight
    df["_w"] = weight
    df["mp_regular"] = df["mp"].where(df["season_type"] == "RS", 0)
    out = df.groupby(["player_id", "season"], as_index=False).agg(
        player_name=("player_name", "last"),
        mp=("mp", "sum"),
        mp_regular=("mp_regular", "sum"),
        _w=("_w", "sum"),
        **{c: (c, "sum") for c in rates},
    )
    for c in rates:
        out[c] = (out[c] / out["_w"]).round(4)
    cols = ["player_id", "player_name", "season", "mp", "mp_regular", *rates]
    return out[cols].sort_values(["player_id", "season"]).reset_index(drop=True)


def tidy_births(bindings: list[dict]) -> pd.DataFrame:
    """One row per Basketball-Reference id.

    Only dates exact to the day count, and preferred statements beat normal ones. When
    Wikidata lists several dates, all are kept in ``disputed_dates``. If they are within
    MAX_SPREAD_DAYS the earliest is used (``approximate``), because age barely changes;
    otherwise the date is left blank. ``status`` is ``ok``, ``approximate``, ``conflict``,
    ``imprecise`` or ``missing``.
    """
    rows = []
    for b in bindings:
        get = lambda k: b.get(k, {}).get("value")  # noqa: E731
        rows.append(
            {
                "player_id": get("bref").rsplit("/", 1)[-1],
                "wikidata_id": get("item").rsplit("/", 1)[-1],
                "date": (get("dob") or "")[:10],
                "precision": int(get("precision") or 0),
                "preferred": (get("rank") or "").endswith("PreferredRank"),
            }
        )
    out = []
    for pid, g in pd.DataFrame(rows).groupby("player_id"):
        dated = g[g["date"] != ""]
        if dated["preferred"].any():
            dated = dated[dated["preferred"]]
        exact = dated[dated["precision"] >= DAY_PRECISION]
        dates = sorted(exact["date"].unique())
        if len(dates) == 1:
            status = "ok"
        elif len(dates) > 1:
            spread = (pd.Timestamp(dates[-1]) - pd.Timestamp(dates[0])).days
            status = "approximate" if spread <= MAX_SPREAD_DAYS else "conflict"
        else:
            status = "imprecise" if len(dated) else "missing"
        out.append(
            {
                "player_id": pid,
                "wikidata_id": "|".join(sorted(g["wikidata_id"].unique())),
                "birth_date": dates[0] if status in ("ok", "approximate") else "",
                "status": status,
                "disputed_dates": "|".join(dates) if len(dates) > 1 else "",
            }
        )
    return pd.DataFrame(out).sort_values("player_id").reset_index(drop=True)


def tidy_ids(bindings: list[dict]) -> pd.DataFrame:
    """Pairs of ids. An id that Wikidata gives to two players is dropped, not guessed."""
    pairs = pd.DataFrame(
        {
            "player_id": [b["bref"]["value"].rsplit("/", 1)[-1] for b in bindings],
            "nba_id": [int(b["nba"]["value"]) for b in bindings],
        }
    ).drop_duplicates()
    unique = ~pairs["player_id"].duplicated(keep=False) & ~pairs["nba_id"].duplicated(keep=False)
    return pairs[unique].sort_values("player_id").reset_index(drop=True)


def _get(url: str, **kwargs) -> httpx.Response:
    r = httpx.get(
        url, headers={"User-Agent": USER_AGENT}, timeout=120, follow_redirects=True, **kwargs
    )
    r.raise_for_status()
    return r


def fetch_raptor() -> pd.DataFrame:
    return tidy_raptor(pd.read_csv(io.StringIO(_get(RAPTOR_URL).text)))


def _wikidata(query: str) -> list[dict]:
    r = _get(WIKIDATA_URL, params={"query": query, "format": "json"})
    return r.json()["results"]["bindings"]


def fetch_births() -> pd.DataFrame:
    return tidy_births(_wikidata(BIRTHS_QUERY))


def fetch_ids() -> pd.DataFrame:
    return tidy_ids(_wikidata(IDS_QUERY))


def main() -> None:
    ap = argparse.ArgumentParser(description="Download free player history")
    ap.add_argument("which", nargs="?", choices=["all", "raptor", "births", "ids"], default="all")
    which = ap.parse_args().which
    HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    if which in ("all", "raptor"):
        df = fetch_raptor()
        df.to_csv(RAPTOR_CSV, index=False)
        print(f"Wrote {len(df)} player-seasons to {RAPTOR_CSV}")
    if which in ("all", "births"):
        df = fetch_births()
        # Keep only players RAPTOR covers, so the file has nothing the project does not use.
        if RAPTOR_CSV.exists():
            df = df[df["player_id"].isin(pd.read_csv(RAPTOR_CSV)["player_id"])]
        df.to_csv(BIRTHS_CSV, index=False)
        print(f"Wrote {len(df)} players to {BIRTHS_CSV}: {df['status'].value_counts().to_dict()}")
    if which in ("all", "ids"):
        df = fetch_ids()
        if RAPTOR_CSV.exists():
            df = df[df["player_id"].isin(pd.read_csv(RAPTOR_CSV)["player_id"])]
        df.to_csv(IDS_CSV, index=False)
        print(f"Wrote {len(df)} id pairs to {IDS_CSV}")


if __name__ == "__main__":
    main()
