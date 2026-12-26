"""
Measure holes and inaccuracies in the free data, and write them into DATA_GAPS.md.

The numbers between the markers in DATA_GAPS.md are generated here, so they stay true when
the data changes. Everything outside the markers is written by hand.

Run from the repo root:
  python -m history.quality           # rewrite the generated section
  python -m history.quality --check   # exit 1 if it is out of date
"""

from __future__ import annotations

import argparse
import sys

import pandas as pd

from history.sources import BIRTHS_CSV, IDS_CSV, RAPTOR_CSV, ROOT

GAPS_MD = ROOT / "DATA_GAPS.md"
START, END = "<!-- generated:start -->", "<!-- generated:end -->"
MIN_MINUTES = 500
PLAUSIBLE_AGES = (17.5, 45)


def raptor_checks(r: pd.DataFrame) -> dict:
    last = int(r["season"].max())
    played = r[r["mp"] >= MIN_MINUTES]
    keys = set(zip(played["player_id"], played["season"]))
    could_return = played[played["season"] < last]
    returned = [(p, s + 1) in keys for p, s in zip(could_return["player_id"], could_return["season"])]
    returned = pd.Series(returned, index=could_return.index)
    first = r.groupby("player_id")["season"].min()
    return {
        "player_seasons": len(r),
        "players": r["player_id"].nunique(),
        "first_season": int(r["season"].min()),
        "last_season": last,
        "duplicate_rows": int(r.duplicated(["player_id", "season"]).sum()),
        "missing_ratings": int(r["raptor_total"].isna().sum()),
        "under_min_minutes_pct": 100 * float((r["mp"] < MIN_MINUTES).mean()),
        "extreme_ratings": int((r["raptor_total"].abs() > 15).sum()),
        "extreme_ratings_enough_minutes": int((played["raptor_total"].abs() > 15).sum()),
        "shared_names": int((r.groupby("player_name")["player_id"].nunique() > 1).sum()),
        "unknown_career_start": int((first == r["season"].min()).sum()),
        "dropped_out_pct": 100 * float((~returned).mean()),
        "rating_if_stayed": float(could_return.loc[returned, "raptor_total"].mean()),
        "rating_if_dropped": float(could_return.loc[~returned, "raptor_total"].mean()),
    }


def birth_checks(r: pd.DataFrame, b: pd.DataFrame) -> dict:
    ids = r["player_id"].drop_duplicates()
    b = b[b["player_id"].isin(ids)]
    known = b[b["birth_date"] != ""]
    merged = r.merge(known[["player_id", "birth_date"]], on="player_id", how="left")
    enough = merged["mp"] >= MIN_MINUTES
    year = pd.to_datetime(merged["birth_date"]).dt.year
    age = merged["season"] - year
    odd = merged[(age < PLAUSIBLE_AGES[0]) | (age > PLAUSIBLE_AGES[1])]
    return {
        "players": len(ids),
        "known": int(ids.isin(known["player_id"]).sum()),
        "not_in_wikidata": int((~ids.isin(b["player_id"])).sum()),
        "missing": int((b["status"] == "missing").sum()),
        "imprecise": int((b["status"] == "imprecise").sum()),
        "approximate": int((b["status"] == "approximate").sum()),
        "conflict": int((b["status"] == "conflict").sum()),
        "seasons_without_age_pct": 100 * float(merged.loc[enough, "birth_date"].isna().mean()),
        "january_first": int(known["birth_date"].str.endswith("-01-01").sum()),
        "implausible": sorted(odd["player_name"].unique()),
    }


def current_pool_checks(
    r: pd.DataFrame, b: pd.DataFrame, pool: pd.DataFrame, pairs: pd.DataFrame
) -> dict:
    noted = pd.read_csv(ROOT / "data" / "unknown_salaries.csv")
    # Players in absent_players.csv can be listed there too, but are not counted here.
    reasons = noted.loc[noted["player_name"].isin(pool["player_name"]), "reason"]
    p = pool.rename(columns={"player_id": "nba_id"}).merge(pairs, on="nba_id", how="left")
    p = p.merge(b.loc[b["birth_date"] != "", ["player_id", "birth_date"]], on="player_id", how="left")
    return {
        "players": len(p),
        "in_raptor": int(p["player_id"].isin(r["player_id"]).sum()),
        "no_id": int(p["player_id"].isna().sum()),
        "no_birth_date": int(p["birth_date"].isna().sum()),
        "no_salary": int(p["salary_2023_24"].isna().sum()),
        "two_way": int(reasons.str.startswith("two-way").sum()),
        "off_roster": int(reasons.str.startswith("off roster").sum()),
        "matched": p[p["birth_date"].notna()],
    }


def age_disagreements(matched: pd.DataFrame, as_of: str) -> list[str]:
    """Players whose Wikidata birth date does not give the age in data/players.csv.

    One year either way is allowed, because the exact day NBA.com computed the age is unknown.
    """
    age = (pd.Timestamp(as_of) - pd.to_datetime(matched["birth_date"])).dt.days / 365.25
    off = matched[(age.astype(int) - matched["age"]).abs() > 1]
    return sorted(off["player_name"])


def render(
    r: pd.DataFrame, b: pd.DataFrame, pool: pd.DataFrame, pairs: pd.DataFrame, as_of: str
) -> str:
    q, a, c = raptor_checks(r), birth_checks(r, b), current_pool_checks(r, b, pool, pairs)
    names = lambda xs: ", ".join(xs) if xs else "none"  # noqa: E731
    off = age_disagreements(c["matched"], as_of)
    rows = [
        ("RAPTOR", "Player-seasons / players", f"{q['player_seasons']:,} / {q['players']:,}"),
        ("RAPTOR", "Seasons covered (by ending year)", f"{q['first_season']} to {q['last_season']}"),
        ("RAPTOR", "Duplicate rows / missing ratings", f"{q['duplicate_rows']} / {q['missing_ratings']}"),
        ("RAPTOR", f"Rows under {MIN_MINUTES} minutes, too noisy to score", f"{q['under_min_minutes_pct']:.1f}%"),
        (
            "RAPTOR",
            f"Ratings beyond ±15 (of those, with {MIN_MINUTES}+ minutes)",
            f"{q['extreme_ratings']} ({q['extreme_ratings_enough_minutes']})",
        ),
        ("RAPTOR", "Names shared by two or more players", f"{q['shared_names']}"),
        ("RAPTOR", "Players whose career may start before the data", f"{q['unknown_career_start']}"),
        ("RAPTOR", f"Players with {MIN_MINUTES}+ minutes who fall below that next season", f"{q['dropped_out_pct']:.1f}%"),
        (
            "RAPTOR",
            "Average rating of those who stay / drop out",
            f"{q['rating_if_stayed']:+.2f} / {q['rating_if_dropped']:+.2f}",
        ),
        ("Wikidata", "RAPTOR players with a usable birth date", f"{a['known']:,} of {a['players']:,}"),
        (
            "Wikidata",
            "No matching entry / no date / not exact to the day / conflicting dates",
            f"{a['not_in_wikidata']} / {a['missing']} / {a['imprecise']} / {a['conflict']}",
        ),
        ("Wikidata", "Dates that disagree by a month or less, earliest used", f"{a['approximate']}"),
        ("Wikidata", f"{MIN_MINUTES}+ minute seasons left out because age is unknown", f"{a['seasons_without_age_pct']:.1f}%"),
        ("Wikidata", "Dates on 1 January, a common placeholder", f"{a['january_first']}"),
        ("Wikidata", "Players with an implausible age while playing", names(a["implausible"])),
        ("App pool", "Current players who appear in RAPTOR", f"{c['in_raptor']} of {c['players']}"),
        ("App pool", "Current players with no id pair / no usable birth date", f"{c['no_id']} / {c['no_birth_date']}"),
        ("App pool", "Wikidata age more than a year off NBA.com's", f"{names(off)} (of {len(c['matched'])} compared)"),
        ("App pool", "Current players with no salary on file", f"{c['no_salary']} of {c['players']}"),
        ("App pool", "Of those, on two-way deals that need no matching salary", f"{c['two_way']}"),
        ("App pool", "Of those, no longer on a roster, so left out of the app", f"{c['off_roster']}"),
    ]
    lines = ["| Data | Check | Result |", "|---|---|---|"]
    return "\n".join(lines + [f"| {s} | {k} | {v} |" for s, k, v in rows])


def updated_document(text: str, table: str) -> str:
    before, rest = text.split(START)
    return f"{before}{START}\n{table}\n{END}{rest.split(END)[1]}"


STATS_AS_OF = "2026-12-21"  # the date data/players.csv was taken


def measured_document(as_of: str = STATS_AS_OF) -> tuple[str, str]:
    """DATA_GAPS.md as it is, and as it should be."""
    births = pd.read_csv(BIRTHS_CSV, dtype=str, keep_default_na=False)
    pool = pd.read_csv(ROOT / "data" / "players.csv")
    table = render(pd.read_csv(RAPTOR_CSV), births, pool, pd.read_csv(IDS_CSV), as_of)
    old = GAPS_MD.read_text(encoding="utf-8")
    return old, updated_document(old, table)


def refresh(as_of: str = STATS_AS_OF) -> None:
    GAPS_MD.write_text(measured_document(as_of)[1], encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser(description="Refresh the measured section of DATA_GAPS.md")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--as-of", default=STATS_AS_OF, help="date data/players.csv was taken")
    args = ap.parse_args()
    old, new = measured_document(args.as_of)
    if args.check:
        sys.exit("DATA_GAPS.md is out of date: run python -m history.quality" if new != old else 0)
    refresh(args.as_of)
    print(new.split(START)[1].split(END)[0].strip())


if __name__ == "__main__":
    main()
