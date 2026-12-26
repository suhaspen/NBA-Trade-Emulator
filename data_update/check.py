"""Rules the hand-kept and updated data files must meet for the app to give right answers."""

from __future__ import annotations

from collections import Counter
from datetime import date
from pathlib import Path

from cap_sheet import team_cap_inputs
from cba_rules import APRONS_MM, EXCEPTION_MM
from data_update.compare import read_rows
from picks import OWN_FIRSTS, normalize_team
from salary_data import normalize_name
from trade_logic import load_player_pool
from trade_rules import CONSENT, MAX_STANDARD

DATED = {"signed", "recently_traded"}
MAX_EXCEPTIONS = 8  # the trade form's limit per team


def _repeats(values: list) -> list[str]:
    return [str(v) for v, n in Counter(values).items() if n > 1]


def _is_date(text: str) -> bool:
    try:
        return bool(date.fromisoformat(text))
    except ValueError:
        return False


def problems(folder: Path, season_end: int, today: date) -> list[str]:
    """What is wrong with the files in ``folder``, in plain words. Empty when they are fine."""
    out: list[str] = []
    caps = [r for r in read_rows(folder / "team_caps.csv")[1] if int(r["season_end"]) == season_end]
    if sorted(r["team"] for r in caps) != sorted(OWN_FIRSTS):
        out.append(f"team_caps.csv does not have each team once for the season ending {season_end}.")
    limits = dict(zip(("first", "second"), APRONS_MM[season_end]))
    exceptions = read_rows(folder / "trade_exceptions.csv")[1]
    out += [f"trade_exceptions.csv lists {r} twice." for r in _repeats([(r["team"], r["player"]) for r in exceptions])]
    for r in exceptions:
        if r["team"] not in OWN_FIRSTS or not _is_date(r["expires"]) or float(r["amount_mm"]) <= 0 or not r["source"]:
            out.append(f"trade_exceptions.csv: the {r['team']} {r['player']} row is not complete.")
    for r in caps:
        team = r["team"]
        if r["hard_cap"] and float(r["apron_salary_mm"]) > limits[r["hard_cap"]]:
            out.append(f"{team} is over its own hard cap, so one of the two figures is wrong.")
        if not 0 < int(r["standard_players"]) <= MAX_STANDARD:
            out.append(f"{team} has {r['standard_players']} standard contracts.")
        for kind in ("non_taxpayer_mle", "bi_annual", "room_exception"):
            if r[f"{kind}_mm"] and float(r[f"{kind}_mm"]) > EXCEPTION_MM[kind][season_end] + 1e-6:
                out.append(f"{team} has more {kind.replace('_', ' ')} left than the full amount.")
        if len(team_cap_inputs(team, season_end, today=today, folder=folder)["exceptions"]) > MAX_EXCEPTIONS:
            out.append(f"{team} has more than {MAX_EXCEPTIONS} exceptions, which the form cannot show.")

    sheet = read_rows(folder / "trade_restrictions.csv")[1]
    out += [f"trade_restrictions.csv lists {r} twice." for r in _repeats([(r["player"], r["kind"]) for r in sheet])]
    for r in sheet:
        fine = (
            r["team"] in OWN_FIRSTS
            and r["kind"] in {*CONSENT, *DATED, "poison_pill"}
            and _is_date(r["as_of"])
            and (_is_date(r["ends"]) if r["kind"] in DATED else not r["ends"])
            and bool(r["barred_team"]) == (r["kind"] == "matched_offer")
            and r["source"].startswith("https://")
        )
        if not fine:
            out.append(f"trade_restrictions.csv: the {r['player']} {r['kind']} row is not valid.")

    pool = load_player_pool(folder / "players.csv")
    out += [f"Two players have the id {i}." for i in _repeats(list(pool["player_id"]))]
    out += [f"{t} is not a team code." for t in sorted(set(pool["team"])) if normalize_team(t) is None]
    unpaid = pool[pool["salary_mm"].isna() & ~pool["two_way"]]
    out += [f"{n} has no salary and is not on a two-way contract." for n in unpaid["player_name"]]
    player = {normalize_name(n): (normalize_team(t), s) for n, t, s in zip(pool["player_name"], pool["team"], pool["salary_mm"])}
    for r in read_rows(folder / "trade_salary_terms.csv")[1]:
        if int(r["season_end"]) != season_end:
            continue
        team, salary = player.get(normalize_name(r["player"]), (None, 0.0))
        if team != normalize_team(r["team"]):
            out.append(f"trade_salary_terms.csv has {r['player']} on {r['team']}, but the app has him on {team or 'no team'}.")
        elif r["kind"] == "trade_bonus" and not abs(float(r["seasons_mm"].split(";")[0]) - salary) <= 0.01:
            out.append(f"trade_salary_terms.csv has a different salary for {r['player']} than players.csv.")
    return out
