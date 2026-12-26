"""
Run completed NBA trades, and known-illegal ones, through the emulator.

    python -m backtest.run            # summary
    python -m backtest.run --verbose  # plus every rejected team

Player data for each season comes from the commit named in trades.json, not from
data/players.csv, so a data refresh does not change the result.
"""

from __future__ import annotations

import argparse
import io
import json
import subprocess
from collections import Counter
from datetime import date
from pathlib import Path

import pandas as pd

from cba_rules import RULES, SideCheck, check_side, make_exception
from season_utils import nba_season_end_calendar_year
from trade_logic import analyze_trade, enrich_player_pool, normalize_name

HERE = Path(__file__).resolve().parent
DEFAULT_TIER = "below_first_apron"
# Players with no published figure are all on minimum or rookie-scale deals. Try both ends.
UNKNOWN_RANGE_MM = (1.3, 6.0)


def load_pool(commit: str) -> pd.DataFrame:
    def git(*args: str) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(HERE.parent), *args], capture_output=True)

    shown = git("show", f"{commit}:data/players.csv")
    if shown.returncode:
        git("fetch", "origin", commit)
        shown = git("show", f"{commit}:data/players.csv")
    if shown.returncode:
        raise SystemExit(f"Cannot read data/players.csv at {commit}: {shown.stderr.decode().strip()}")
    return enrich_player_pool(pd.read_csv(io.BytesIO(shown.stdout)))


def find(pool: pd.DataFrame, name: str) -> pd.Series | None:
    keys = pool["player_name"].map(normalize_name)
    for suffix in ("", " jr", " ii", " iii"):
        hit = pool[keys == normalize_name(name) + suffix]
        if len(hit):
            return hit.iloc[0]
    return None


def salaries(names: list[str], pool: pd.DataFrame, fixes: dict, unknown: float) -> list[float]:
    out = []
    for name in names:
        row = find(pool, name)
        if name in fixes:
            out.append(fixes[name]["mm"])
        elif row is not None and row["salary_mm"] > 0:
            out.append(float(row["salary_mm"]))
        else:
            out.append(unknown)
    return out


def side_checks(
    trade: dict, team: str, pool: pd.DataFrame, fixes: dict, year: int, tier: str, inputs: dict | None = None
) -> list[SideCheck]:
    """One check for each end of the range an unpublished salary could be in."""
    sent = [m["player"] for m in trade["moves"] if m["from"] == team]
    got = [m["player"] for m in trade["moves"] if m["to"] == team]
    inputs = inputs or {}
    extra = {
        "cap_room_mm": inputs.get("cap_room_mm"),
        "exceptions": [
            make_exception(e["kind"], e.get("amount_mm"), year, e.get("prior_season", False))
            for e in inputs.get("exceptions", [])
        ],
        "minimum": {i for i, name in enumerate(got) if name in inputs.get("minimum", [])},
    }
    return [
        check_side(salaries(sent, pool, fixes, out), salaries(got, pool, fixes, inc), tier, year, **extra)
        for out in UNKNOWN_RANGE_MM
        for inc in UNKNOWN_RANGE_MM
    ]


def side_verdict(*args, **kwargs) -> bool | None:
    """True/False from the emulator's rule, or None if it hinges on an unpublished salary."""
    results = {c.ok for c in side_checks(*args, **kwargs)}
    return results.pop() if len(results) == 1 else None


def combine(verdicts: list[bool | None]) -> bool | None:
    """A trade fails if any team fails, and is undecided if any other team is."""
    return False if False in verdicts else None if None in verdicts else True


def ask_app(pool: pd.DataFrame, sides: list[dict], year: int, day: str | None = None) -> dict | str:
    """Full app result for a trade, or the error a user would see."""
    try:
        when = date.fromisoformat(day) if day else None
        return analyze_trade(pool, *sides[:2], league_year=year, trade_date=when, more_teams=sides[2:])
    except ValueError as e:
        return str(e)


def spec(pool: pd.DataFrame, name: str, override: float | None = None) -> dict:
    row = find(pool, name)
    out = {"query": name, "player_id": None if row is None else int(row["player_id"])}
    return out if override is None else {**out, "match_salary_mm": override}


def run_real(data: dict, pools: dict[int, pd.DataFrame]) -> dict:
    trades, sides = [], []
    for trade in data["trades"]:
        year = trade["league_year"]
        pool, fixes = pools[year], data["salary_at_trade"][str(year)]
        default_year = nba_season_end_calendar_year(pd.Timestamp(trade["date"]).date())
        plain, full = [], []
        for team in trade["teams"]:
            if not any(m["to"] == team for m in trade["moves"]):
                continue  # receives no player, so nothing to match
            args = (trade, team, pool, fixes)
            inputs = trade.get("team_inputs", {}).get(team)
            checks = side_checks(*args, year, DEFAULT_TIER, inputs)
            side = {
                "trade": trade["id"],
                "team": team,
                "ok_matching_only": side_verdict(*args, year, DEFAULT_TIER),
                "ok": side_verdict(*args, year, DEFAULT_TIER, inputs),
                "rules": [r.rule for r in checks[0].routes],
                "ok_default_year": side_verdict(*args, default_year, DEFAULT_TIER, inputs),
                "ok_first_apron": side_verdict(*args, year, "first_apron", inputs),
                "tier_sourced": team in data["below_first_apron"][str(year)]["teams"],
            }
            sides.append(side)
            plain.append(side["ok_matching_only"])
            full.append(side["ok"])
        # Salary only: the lists behind the other rules describe late December 2026. Teams that
        # moved only picks, cash or draft rights are left out, because trades.json has no such moves.
        in_moves = [t for t in trade["teams"] if any(t in (m["from"], m["to"]) for m in trade["moves"])]
        as_shipped = ask_app(
            pool,
            [
                {
                    "label": t,
                    "players": [
                        {**spec(pool, m["player"]), "to": m["to"]} for m in trade["moves"] if m["from"] == t
                    ],
                }
                for t in in_moves
            ],
            year,
        )
        trades.append(
            {
                "id": trade["id"],
                "year": year,
                "two_team": len(trade["teams"]) == 2,
                "ok_matching_only": combine(plain),
                "ok": combine(full),
                "as_shipped": as_shipped,
            }
        )
    return {"trades": trades, "sides": sides}


def run_illegal(pools: dict[int, pd.DataFrame]) -> list[dict]:
    out = []
    for ex in json.loads((HERE / "illegal.json").read_text(encoding="utf-8"))["examples"]:
        year = ex.get("league_year", 2026)
        pool = pools[year]
        sides = []
        for side in (ex[k] for k in "abc" if k in ex):
            to = side.get("to", {})  # player -> team, needed with three teams
            sides.append({**side, "players": [{**spec(pool, n), "to": to.get(n)} for n in side["players"]]})
        got = ask_app(pool, sides, year, ex.get("trade_date"))
        if isinstance(got, str):
            result = "caught"
        elif "trade_date" in ex:
            # A trade that still needs a consent or a waiver has not been approved.
            result = {"undecided": "undecided", "allowed": "APPROVED"}.get(got["trade_rules"]["status"], "caught")
        else:
            result = {False: "caught", None: "undecided", True: "APPROVED"}[got["salary"]["trade_legal"]]
        out.append({**ex, "result": result, "app": got})
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args()

    data = json.loads((HERE / "trades.json").read_text(encoding="utf-8"))
    pools = {int(y): load_pool(commit) for y, commit in data["player_data"].items()}
    real, illegal = run_real(data, pools), run_illegal(pools)

    trades, sides = real["trades"], real["sides"]

    def counts(rows: list[dict], key: str) -> str:
        c = Counter(r[key] for r in rows)
        return f"accepted {c[True]}, rejected {c[False]}, undecided {c[None]}"

    two = [t for t in trades if t["two_team"]]
    groups = {
        "two-team trades": two,
        "trades with 3+ teams": [
            t for t in trades if not t["two_team"]
        ],
        "teams receiving a player": sides,
    }
    for label, rows in groups.items():
        print(f"{label}: {len(rows)}")
        print(f"  salary matching only:          {counts(rows, 'ok_matching_only')}")
        print(f"  with cap room and exceptions:  {counts(rows, 'ok')}")

    print("\napp with its own salaries and no extra inputs:")
    for label, rows in (("two-team", two), ("3+ teams", [t for t in trades if not t["two_team"]])):
        errors = {t["id"]: t["as_shipped"] for t in rows if isinstance(t["as_shipped"], str)}
        c = Counter(t["as_shipped"]["salary"]["trade_legal"] for t in rows if t["id"] not in errors)
        print(f"  {label}: accepted {c[True]}, rejected {c[False]}, undecided {c[None]}, errors {len(errors)} {errors}")

    print("\nrules behind the accepted teams:")
    for rule, n in Counter(r for s in sides if s["ok"] for r in s["rules"]).most_common():
        print(f"  {n:3d}  {RULES[rule].name}")
    flips = [f"{s['trade']}/{s['team']}" for s in sides if s["ok"] != s["ok_default_year"]]
    print(f"verdict changes under the season the app picks by default for that date: {flips}")
    unsure = [f"{s['trade']}/{s['team']}" for s in sides if s["ok"] and not s["ok_first_apron"] and not s["tier_sourced"]]
    print(f"accepted only because 'below first apron' was assumed without a hard-cap source: {unsure}")

    print("\nknown-illegal examples:")
    for kind in ("salary", "exception", "other"):
        rows = [e for e in illegal if e["kind"] == kind]
        c = Counter(e["result"] for e in rows)
        print(f"  {kind}: caught {c['caught']} of {len(rows)}, undecided {c['undecided']}")
        for e in rows:
            print(f"    {e['result']:9s}  {e['id']}")

    if args.verbose:
        print("\nrejected or undecided teams:")
        for s in sides:
            if not s["ok"]:
                print(f"  {s['trade']:22s} {s['team']}  {'undecided' if s['ok'] is None else 'rejected'}")


if __name__ == "__main__":
    main()
