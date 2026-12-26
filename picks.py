"""
Draft picks: generic what-if presets, plus the first-round picks each team really holds.

Trade values are on a 0-100 scale, comparable to player trade_value_score.
``draft_year`` plus ``league_year`` in resolve_pick applies a small future discount.
Salary is always $0 for picks in salary matching.

Picks expire by date: once a draft is over, its picks are neither listed nor accepted,
whatever league year the caller asks for. See ``season_utils.next_draft_year``.

A real pick is worth more from a team expected to be bad. ml/pick_outlook.py works out how much.
"""

import csv
import os
from collections.abc import Collection
from datetime import date
from itertools import combinations
from pathlib import Path

from season_utils import next_draft_year

# Applied to every value below. Chosen on real trades, see backtest/values.py.
PICK_SCALE = 0.35
PICK_FUTURE_DECAY = float(os.environ.get("PICK_FUTURE_DECAY", "0.94"))

# --- Generic presets -------------------------------------------------------------------
# Not tied to a team, so ownership is unknown. Balancing tips never suggest these.
# From 2028 on the base value is flat and PICK_FUTURE_DECAY alone discounts for distance.


def _preset(label: str, trade_value: float, draft_year: int, rnd: int | None) -> dict:
    return {
        "label": label,
        "trade_value": trade_value * PICK_SCALE,
        "salary_mm": 0.0,
        "draft_year": draft_year,
        "round": rnd,
    }


_FIRST_VALUE = {2025: 30, 2026: 27, 2027: 24}
_SECOND_VALUE = {2025: 4, 2026: 3.5}
_LATER_FIRST_VALUE = 21
_LATER_SECOND_VALUE = 3
LAST_CATALOG_YEAR = 2033  # Teams may trade picks up to seven drafts ahead.


def _first_value(year: int) -> float:
    return _FIRST_VALUE.get(year, _LATER_FIRST_VALUE)


PICK_CATALOG = {
    **{
        f"{y}_1st_unprotected": _preset(f"{y} 1st (unprotected)", _first_value(y), y, 1)
        for y in range(2025, LAST_CATALOG_YEAR + 1)
    },
    "2025_1st_top10_prot": _preset("2025 1st (top-10 protected)", 22, 2025, 1),
    "2026_1st_lottery_prot": _preset("2026 1st (lottery protected)", 18, 2026, 1),
    "2027_1st_lottery_prot": _preset("2027 1st (lottery protected)", 16, 2027, 1),
    **{
        f"{y}_2nd": _preset(
            f"{y} 2nd round", _SECOND_VALUE.get(y, _LATER_SECOND_VALUE), y, 2
        )
        for y in range(2025, LAST_CATALOG_YEAR + 1)
    },
    "swap_2026_favorable": _preset("2026 pick swap (best of)", 6, 2026, None),
    "swap_2027_favorable": _preset("2027 pick swap (best of)", 6, 2027, None),
}

# --- Who holds which first -------------------------------------------------------------
# Checked 2026-12-21. A pick is CLEAR only where the sources agree the team holds it with
# no protection, swap or freeze attached. Anything else is marked, not guessed at.
#   RealGM   https://basketball.realgm.com/nba/draft/future_drafts/team
#   ESPN     https://www.espn.com/nba/story/_/id/50782048/trade-deadline-preview-30-team-priorities
#   MassiveBall  https://massiveball.net/en/draft/
#   Bucks penalty (2031, 2032)  https://www.espn.com/nba/story/_/id/50832043/sources-nba-finds-bucks-guilty-salary-cap-circumvention
#   Clippers penalty (2029-33)  https://www.espn.com/nba/story/_/id/49806356/nba-announces-punishments-clippers-kawhi-probe
OWNERSHIP_AS_OF = date(2026, 12, 21)

CLEAR = "C"  # Held outright: tradable.
SWAP = "S"  # The team will have a first that year, but which one depends on a swap.
UNSURE = "U"  # Protections or conflicting reports: the team may end up with no first.
FROZEN = "F"  # Held, but the league does not allow it to be traded.
GONE = "X"  # Traded away or forfeited.

OWNERSHIP_YEARS = range(2027, 2034)

# One letter per draft, 2027 through 2033, for the first each team has in its own slot.
OWN_FIRSTS = {
    "ATL": "XSCCCCC",
    "BOS": "CUXCCFC",
    "BKN": "SSCCCCC",
    "CHA": "CSSSCCC",
    "CHI": "CCCCCCC",
    "CLE": "XSXCXCF",
    "DAL": "USXSCCC",
    "DEN": "UUUUCXC",
    "DET": "CCCCCCC",
    "GSW": "CCCUCCC",
    "HOU": "SCSCCCC",
    "IND": "CCXCCCC",  # 2029 went to LAC; sources conflict on it after LAC's penalty.
    "LAC": "UXUXXXX",  # 2029 forfeited per ESPN; RealGM still shows a protected slot.
    "LAL": "USXSXCX",
    "MEM": "CCSSCCC",
    "MIA": "UUCSXCX",
    "MIL": "XSXSXXC",  # 2031 and 2032 forfeited on 2026-12-19.
    "MIN": "XSUUXFX",
    "NOP": "SCCCCCC",
    "NYK": "XSXCXCC",
    "OKC": "SSCCCCC",
    "ORL": "CXSXCCC",
    "PHI": "CUSCXCC",
    "PHX": "SUUUXFX",
    "POR": "CSSSCCC",
    "SAC": "CCCCSCC",
    "SAS": "XSCSSCC",
    "TOR": "SCCCXCX",
    "UTA": "SSSSCCC",
    "WAS": "CSCSCCC",
}

# Own firsts lost to the penalties above. Whether they count as missing for the Stepien rule
# was not confirmed.
FORFEITED = {("MIL", 2031), ("MIL", 2032), *(("LAC", y) for y in range(2029, 2034))}

# (holder, draft year, original team, status) for firsts acquired from other teams.
ACQUIRED_FIRSTS = [
    ("ATL", 2027, "MIL/NOP", UNSURE),
    ("BKN", 2027, "NYK", UNSURE),
    ("BKN", 2029, "NYK", CLEAR),
    ("BKN", 2031, "NYK", CLEAR),
    ("BKN", 2032, "DEN", CLEAR),
    ("BOS", 2031, "PHI", CLEAR),
    ("CHA", 2027, "DAL", UNSURE),
    ("CHA", 2027, "MIA", UNSURE),
    ("CHA", 2028, "MIA", UNSURE),
    ("CHA", 2033, "MIN", CLEAR),
    ("CHA", 2033, "PHX", CLEAR),
    ("DAL", 2029, "LAL", CLEAR),
    ("HOU", 2027, "PHX", CLEAR),
    ("LAC", 2031, "CLE", CLEAR),
    ("LAC", 2031, "TOR", CLEAR),
    ("LAC", 2033, "TOR", CLEAR),
    ("MEM", 2027, "LAL", UNSURE),
    ("MEM", 2027, "CLE/MIN/UTA", UNSURE),
    ("MEM", 2030, "ORL", CLEAR),
    ("MEM", 2030, "GSW", UNSURE),
    ("MEM", 2031, "PHX", CLEAR),
    ("MIL", 2031, "MIA", CLEAR),
    ("MIL", 2033, "MIA", CLEAR),
    ("NOP", 2027, "NYK", UNSURE),
    ("NOP", 2029, "DAL/HOU/PHX", SWAP),
    ("OKC", 2027, "SAS", UNSURE),
    ("POR", 2028, "ORL", CLEAR),
    ("SAC", 2027, "SAS", UNSURE),
    ("SAC", 2031, "MIN", CLEAR),
    ("SAS", 2027, "ATL", CLEAR),
    ("UTA", 2031, "LAL", CLEAR),
    ("UTA", 2033, "LAL", CLEAR),
    ("WAS", 2029, "BOS/MIL/POR", SWAP),
]

# Codes used by data/players.csv (Basketball-Reference style) and other common variants.
_TEAM_ALIASES = {
    "BRK": "BKN", "CHO": "CHA", "PHO": "PHX", "GOS": "GSW",
    "PHL": "PHI", "SAN": "SAS", "UTH": "UTA", "NOR": "NOP",
}

# A pick that may change hands or slot is worth less than a clean one. Roughly the ratio
# between the protected and unprotected presets above.
CONDITIONAL_VALUE_FACTOR = 0.7
_CONDITION_TEXT = {
    SWAP: "conditional: swap rights apply",
    UNSURE: "conditional: may not convey",
    FROZEN: "frozen: cannot be traded",
}


# What the API calls each status, and why a pick has it.
STATUS_INFO = {
    CLEAR: ("clear", "Held outright: no protection, swap or freeze was found."),
    SWAP: ("swap", "The team will have a first that year, but a swap decides which one."),
    UNSURE: ("uncertain", "Protections or conflicting reports: the team may end up with no first."),
    FROZEN: ("frozen", "Held, but the league does not allow it to be traded."),
}
_GENERIC_INFO = ("generic", "A generic pick: this app does not track who owns it.")


OUTLOOK_CSV = Path(__file__).resolve().parent / "data" / "pick_outlook.csv"


def _load_outlook(path: Path = OUTLOOK_CSV) -> dict[tuple[str, int], float]:
    """Worth of each team's first over an average one, by (team, draft year)."""
    if not path.is_file():
        return {}
    with path.open(encoding="utf-8", newline="") as f:
        return {(r["team"], int(r["draft_year"])): float(r["worth"]) for r in csv.DictReader(f)}


def _outlook(original: str, year: int, outlook: dict[tuple[str, int], float]) -> float:
    """1.0 is an average first. Where a pick may come from several teams, their average."""
    teams = original.split("/")
    return sum(outlook.get((t, year), 1.0) for t in teams) / len(teams)


def _build_team_picks() -> dict[str, dict]:
    held = [
        (team, year, team, status)
        for team, row in OWN_FIRSTS.items()
        for year, status in zip(OWNERSHIP_YEARS, row, strict=True)
        if status != GONE
    ]
    outlook = _load_outlook()
    out = {}
    for holder, year, original, status in held + ACQUIRED_FIRSTS:
        pick_id = f"{holder}_{year}_1st"
        name = f"{holder} {year} 1st"
        if original != holder:
            pick_id += f"_via_{original.replace('/', '-')}"
            name = f"{year} 1st from {original}"
        clear = status == CLEAR
        out[pick_id] = {
            **_preset(
                name if clear else f"{name} ({_CONDITION_TEXT[status]})",
                _first_value(year)
                * _outlook(original, year, outlook)
                * (1 if clear else CONDITIONAL_VALUE_FACTOR),
                year,
                1,
            ),
            "holder": holder,
            "original_teams": original.split("/"),
            "status": status,
        }
    return out


TEAM_PICKS = _build_team_picks()


def normalize_team(label: str | None) -> str | None:
    """Canonical team code for a side label, or None if it is not an NBA team code."""
    code = (label or "").strip().upper()
    code = _TEAM_ALIASES.get(code, code)
    return code if code in OWN_FIRSTS else None


def _first_open_draft(league_year: int, today: date | None) -> int:
    """Earliest draft whose picks still exist, by the calendar and by the chosen season."""
    return max(int(league_year), next_draft_year(today))


def _as_option(pick_id: str, league_year: int, today: date | None) -> dict:
    r = resolve_pick(pick_id, league_year=league_year, today=today)
    return {**{k: r[k] for k in ("id", "label", "trade_value")}, **_pick_facts(pick_id)}


def _pick_facts(pick_id: str) -> dict:
    """Which pick it is and who holds it. ``original_teams`` has several where the source names several."""
    p = _any_pick(pick_id)
    status, reason = STATUS_INFO.get(p.get("status"), _GENERIC_INFO)
    return {
        "year": p["draft_year"],
        "round": p["round"],  # None for a swap
        "original_teams": p.get("original_teams", []),
        "holder": p.get("holder"),
        "status": status,
        "status_reason": reason,
    }


def list_pick_options(
    league_year: int = 2025, team: str | None = None, *, today: date | None = None
):
    """
    Picks still available, omitting every draft that is over.

    For a known NBA team: the firsts it holds, then generic seconds and swaps. Generic
    firsts are left out because real ownership is known. Otherwise: all generic presets.
    """
    start = _first_open_draft(league_year, today)
    code = normalize_team(team)
    ids = []
    if code:
        ids = [k for k, v in TEAM_PICKS.items() if v["holder"] == code and v["status"] != FROZEN]
        ids.sort(key=lambda k: TEAM_PICKS[k]["draft_year"])
    ids += [k for k, v in PICK_CATALOG.items() if not (code and v["round"] == 1)]
    every = {**PICK_CATALOG, **TEAM_PICKS}
    return [_as_option(k, league_year, today) for k in ids if every[k]["draft_year"] >= start]


def list_frozen_picks(league_year: int, team: str | None, *, today: date | None = None) -> list[dict]:
    """Firsts the team holds but may not trade. Kept out of ``list_pick_options``, which holds only tradable picks."""
    code, start = normalize_team(team), _first_open_draft(league_year, today)
    return [
        {"id": k, "label": p["label"], **_pick_facts(k)}
        for k, p in TEAM_PICKS.items()
        if p["holder"] == code and p["status"] == FROZEN and p["draft_year"] >= start
    ]


def tracked_drafts(league_year: int, team: str | None, *, today: date | None = None) -> list[int]:
    """Open drafts whose first-round ownership is on file for the team. Empty if it is not an NBA team."""
    if normalize_team(team) is None:
        return []
    start = _first_open_draft(league_year, today)
    return [y for y in OWNERSHIP_YEARS if y >= start]


def resolve_pick(pick_id: str, *, league_year: int = 2025, today: date | None = None) -> dict:
    """
    Value one pick for a given season-end year.

    Raises ValueError for an unknown id, for a frozen pick, and for a draft that has
    already happened. ``list_pick_options`` applies the same rules, so /api/picks and
    /api/analyze agree on which picks exist. A pick in the next draft is *not* expired:
    it resolves at full value with no discount.
    """
    base = PICK_CATALOG.get(pick_id) or TEAM_PICKS.get(pick_id)
    if base is None:
        raise ValueError(f"Unknown pick id: {pick_id}")
    if base.get("status") == FROZEN:
        raise ValueError(f"Pick {pick_id!r} is frozen by the league and cannot be traded.")
    ly = int(league_year)
    dy = int(base["draft_year"])
    if dy < _first_open_draft(ly, today):
        raise ValueError(
            f"Pick {pick_id!r} is from the {dy} draft, which has already "
            f"happened for league year {ly}, so it is not a tradeable asset. "
            f"See GET /api/picks?league_year={ly} for the picks available."
        )
    # Guaranteed non-negative by the check above; no flooring needed.
    tv = float(base["trade_value"]) * PICK_FUTURE_DECAY ** (dy - ly)
    return {
        "id": pick_id,
        "label": base["label"],
        "trade_value": round(tv, 3),
        "salary_mm": float(base["salary_mm"]),
        "holder": base.get("holder"),
    }


def _firsts_by_year(
    team: str, start: int, sent: set[str], received: Collection[str] = ()
) -> dict[int, int]:
    """How many firsts the team is sure to have in each open draft after the trade."""
    counts = {y: 0 for y in OWNERSHIP_YEARS if y >= start}
    for pick_id, p in TEAM_PICKS.items():
        if p["holder"] == team and p["draft_year"] in counts and p["status"] != UNSURE:
            counts[p["draft_year"]] -= pick_id in sent
            counts[p["draft_year"]] += 1
    # A generic first in the package has to come out of that year's holdings too.
    for pick_id in sent:
        p = PICK_CATALOG.get(pick_id)
        if p and p["round"] == 1 and p["draft_year"] in counts:
            counts[p["draft_year"]] -= 1
    for pick_id in received:
        p = _any_pick(pick_id)
        if p["round"] == 1 and p["draft_year"] in counts and not _may_not_convey(pick_id):
            counts[p["draft_year"]] += 1
    return counts


def _any_pick(pick_id: str) -> dict:
    return PICK_CATALOG.get(pick_id) or TEAM_PICKS[pick_id]


def _may_not_convey(pick_id: str) -> bool:
    return _any_pick(pick_id).get("status") == UNSURE or pick_id.endswith("_prot")


def counts_as_contact(pick_id: str) -> bool | None:
    """
    Whether sending this pick counts as dealing with a team in a trade of three or more.

    Only a pick that must convey does, not a swap. None if this one may not convey.
    """
    if _any_pick(pick_id)["round"] is None:
        return False
    return None if _may_not_convey(pick_id) else True


def stepien_problem(
    team: str | None,
    sent: Collection[str],
    received: Collection[str] = (),
    *,
    league_year: int,
    today: date | None = None,
) -> list[tuple[bool, int]] | None:
    """
    Pairs of drafts in a row that sending these picks may leave without a first (the Stepien rule).

    Each entry is (certain, first year of the pair). It is not certain when a conditional pick
    could still fill the gap, when the gap may have been there already, or when a year was
    forfeited, because no source says how the league counts those. None for an unknown team.
    """
    code = normalize_team(team)
    if code is None:
        return None
    start = _first_open_draft(league_year, today)
    before = _firsts_by_year(code, start, set())
    after = _firsts_by_year(code, start, set(sent), received)
    sent_years = {p["draft_year"] for p in map(_any_pick, sent) if p["round"] == 1}
    held = {k for k, p in TEAM_PICKS.items() if p["holder"] == code} - set(sent) | set(received)
    maybe_years = {_any_pick(k)["draft_year"] for k in held if _may_not_convey(k)}

    out = []
    for year in sorted(_empty_pairs(after)):
        pair = {year, year + 1}
        if pair & sent_years:
            doubtful = (
                year in _empty_pairs(before)
                or pair & maybe_years
                or any((code, y) in FORFEITED for y in pair)
            )
            out.append((not doubtful, year))
    return out


def _empty_pairs(counts: dict[int, int]) -> set[int]:
    return {y for y in counts if y + 1 in counts and counts[y] <= 0 and counts[y + 1] <= 0}


def suggest_picks(
    team: str | None,
    target_tv: float,
    *,
    league_year: int,
    already_sent: list[str] | None = None,
    today: date | None = None,
    max_picks: int = 4,
) -> list[dict]:
    """
    The bundle of firsts that comes closest to ``target_tv`` and that the team can trade.

    Uses only CLEAR picks not already in the deal, and skips any bundle that would newly
    leave the team without a sure first in two drafts in a row (the Stepien rule). Returns
    an empty list for an unknown team, or when no bundle narrows the gap.
    """
    code = normalize_team(team)
    if code is None or target_tv <= 0:
        return []
    start = _first_open_draft(league_year, today)
    sent = set(already_sent or [])
    options = [
        resolve_pick(k, league_year=league_year, today=today)
        for k, v in TEAM_PICKS.items()
        if v["holder"] == code
        and v["status"] == CLEAR
        and v["draft_year"] >= start
        and k not in sent
    ]
    before = _empty_pairs(_firsts_by_year(code, start, sent))
    best: list[dict] = []
    best_miss = float(target_tv)
    for size in range(1, max_picks + 1):
        for bundle in combinations(options, size):
            miss = abs(target_tv - sum(p["trade_value"] for p in bundle))
            if miss >= best_miss - 1e-9:
                continue
            after = _firsts_by_year(code, start, sent | {p["id"] for p in bundle})
            overdrawn = any(after[TEAM_PICKS[p["id"]]["draft_year"]] < 0 for p in bundle)
            if not overdrawn and _empty_pairs(after) <= before:
                best, best_miss = list(bundle), miss
    return best
