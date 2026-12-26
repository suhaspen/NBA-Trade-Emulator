"""
Trade rules other than salary: the right team, consent, recent signings, roster size, draft picks,
cash, the deadline, and whether each team gives enough and deals with enough others.

Each check has a status:

- ``fail``: the trade cannot happen on that date
- ``condition``: it can, if something else happens too, such as a player agreeing or a waiver
- ``undecided``: the data cannot settle it
- ``unchecked``: there is nothing to check it against
- ``note``: worth knowing, but it does not affect the result

Checks that pass are left out. Who can veto a trade, and who signed too recently, comes from
data/trade_restrictions.csv, which ``python -m data_update`` updates like the cap sheet. ``ends`` is the first day the
restriction no longer applies; blank means it lasts the season. Roster sizes are the
``standard_players`` column of data/team_caps.csv.
"""

from __future__ import annotations

import csv
from datetime import date
from pathlib import Path
from string import ascii_lowercase
from typing import Any

from cap_sheet import DATA
from cash_rights import MIN_CASH_MM, MIN_CASH_MULTI_MM, cash_used, is_sure_prospect
from picks import OWNERSHIP_AS_OF, counts_as_contact, normalize_team, stepien_problem
from salary_data import normalize_name

RESTRICTIONS_FILE = "trade_restrictions.csv"
# The restriction sheet and roster counts describe one season, up to 30 June of the year it ends.
SHEET_SEASON_END = 2027
MAX_STANDARD, MIN_STANDARD, LOWEST_STANDARD = 15, 14, 12

# Season end year -> (deadline, last day of the regular season).
# https://www.nbcchicago.com/nba/nba-key-dates-2026-27-opening-night-trade-deadline-finals/3973215/
NO_TRADES_AFTER = {2027: (date(2027, 2, 11), date(2027, 4, 11))}

_RULES_SOURCE = "https://cbaguide.com/transactions/trades/traderules/"
_VETO_SOURCE = "https://www.hoopsrumors.com/2026/07/nba-players-who-can-veto-trades-in-2026-27.html"
_ROSTER_SOURCE = "https://www.hoopsrumors.com/2023/08/hoops-rumors-glossary-nba-roster-limits-2.html"
_CASH_SOURCE = "https://www.hoopsrumors.com/2026/08/cash-sent-received-in-nba-trades-for-2026-27.html"
_HARD_CAP_SOURCE = "https://www.hoopsrumors.com/2026/07/nba-teams-with-hard-caps-for-2026-27.html"
_STEPIEN_SOURCE = "https://hoopsrumors.com/2024/05/hoops-rumors-glossary-ted-stepien-rule-5.html"

ROSTER_DATA = "https://github.com/suhaspen/NBA-Trade-Emulator/blob/main/data/players.csv"

CONSENT = {
    "no_trade_clause": "has a no-trade clause",
    "one_year_veto": "re-signed on a one-year deal, or two years with an option, that lets him veto a trade",
    "matched_offer": "signed an offer sheet that his team matched, so he can veto a trade for a year",
}


def _check(rule: str, status: str, detail: str, source: str) -> dict[str, str]:
    return {"rule": rule, "status": status, "detail": detail, "source": source}


def _day(d: date) -> str:
    return f"{d.day} {d:%B %Y}"


def load_restrictions(folder: Path = DATA) -> dict[str, list[dict[str, str]]] | None:
    """Rows of the restriction sheet by normalized player name, or None if there is no sheet."""
    path = folder / RESTRICTIONS_FILE
    if not path.is_file():
        return None
    out: dict[str, list[dict[str, str]]] = {}
    with path.open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            out.setdefault(normalize_name(row["player"]), []).append(row)
    return out


def _covered(day: date) -> bool:
    return date(SHEET_SEASON_END - 1, 7, 1) <= day < date(SHEET_SEASON_END, 7, 1)


def active_restrictions(name: str, day: date, sheet: dict[str, list[dict[str, str]]]) -> list[dict[str, str]]:
    """Restrictions on one player that still apply on ``day``."""
    if not _covered(day):
        return []
    rows = sheet.get(normalize_name(name), [])
    return [r for r in rows if not r["ends"] or day < date.fromisoformat(r["ends"])]


def _player_checks(
    sender: str, sent: list[dict[str, Any]], combines: bool, day: date, sheet: dict[str, list[dict[str, str]]]
) -> list[dict[str, str]]:
    out = []
    for p in sent:
        name, receiver = str(p["player_name"]), str(p["to"])
        actual, claimed = normalize_team(str(p.get("team") or "")), normalize_team(sender)
        if actual and claimed and actual != claimed:
            detail = (
                f"{name} is on {actual} in this app's player data, so {sender} cannot send him. "
                "If he has changed teams since, the data needs updating."
            )
            out.append(_check("Player's team", "fail", detail, ROSTER_DATA))
        for r in active_restrictions(name, day, sheet):
            kind, doubt = r["kind"], f" Check: {r['check']}." if r["check"] else ""
            if kind == "signed":
                until = _day(date.fromisoformat(r["ends"]))
                out.append(
                    _check(
                        "Recently signed player",
                        "fail",
                        f"{name} signed too recently to be traded before {until}.{doubt}",
                        r["source"],
                    )
                )
            elif kind in CONSENT:
                if r["barred_team"] and normalize_team(receiver) == r["barred_team"]:
                    detail = f"{name} cannot go to {receiver}, whose offer sheet his team matched, even if he agrees."
                    out.append(_check("Matched offer sheet", "fail", detail + doubt, r["source"]))
                elif not p.get("agrees_to_trade"):
                    out.append(
                        _check(
                            "Player's consent",
                            "condition",
                            f"{name} must agree to this trade: he {CONSENT[kind]}.{doubt}",
                            _VETO_SOURCE,
                        )
                    )
            elif kind == "recently_traded" and combines:
                until = _day(date.fromisoformat(r["ends"]))
                out.append(
                    _check(
                        "Recently traded player",
                        "undecided",
                        f"{name}'s salary cannot be combined with a teammate's before {until}. The salary check adds "
                        f"up what is sent, so it may be relying on that.{doubt}",
                        r["source"],
                    )
                )
            elif kind == "poison_pill":
                average = p.get("incoming_salary_mm")
                if average is not None and average != p.get("aggregation_salary_mm"):
                    # Where the figure is known, two sources confirm the extension.
                    detail = f"He counts as ${p['aggregation_salary_mm']:.1f}M for {sender} and about ${average:.1f}M for {receiver}."
                    doubt = f" Check: {p['salary_terms_check']}." if p.get("salary_terms_check") else ""
                else:
                    detail = "The salary check uses the same figure for both teams."
                out.append(_check("Poison pill", "note", f"{name} signed a rookie extension. {detail}{doubt}", _RULES_SOURCE))
    return out


def _roster_checks(
    label: str, size: int | None, sent: list[dict[str, Any]], received: list[dict[str, Any]], day: date
) -> list[dict[str, str]]:
    def split(rows: list[dict[str, Any]]) -> tuple[int, int]:
        two_way = sum(bool(r.get("two_way")) for r in rows)
        return len(rows) - two_way, two_way

    (sent_std, sent_two), (got_std, got_two) = split(sent), split(received)
    if (sent_std, sent_two) == (got_std, got_two):
        return []
    name = "Roster size"
    if size is None or not _covered(day):
        return [_check(name, "unchecked", f"No roster count for {label} on this date.", _ROSTER_SOURCE)]
    out = []
    after = size - sent_std + got_std
    if got_std > sent_std and after > MAX_STANDARD:
        cut = after - MAX_STANDARD
        players = "player" if cut == 1 else "players"
        detail = f"{label} would have {after} players on standard contracts and the limit is {MAX_STANDARD}, so it must first waive {cut} {players}."
        out.append(_check(name, "condition", detail, _RULES_SOURCE))
    elif got_std < sent_std and after < MIN_STANDARD:
        detail = f"{label} would have {after} players on standard contracts and needs {MIN_STANDARD}. It must sign {MIN_STANDARD - after} within two weeks"
        detail += f", and {LOWEST_STANDARD - after} of them at once." if after < LOWEST_STANDARD else "."
        out.append(_check(name, "condition", detail, _ROSTER_SOURCE))
    if got_two > sent_two:
        detail = f"{label} takes on {got_two - sent_two} more on two-way contracts than it sends, and all 30 teams had their three spots filled on 24 December 2026. It must open a spot first."
        out.append(_check("Two-way spots", "condition", detail, _ROSTER_SOURCE))
    return out


def _stepien_findings(
    label: str, sent: list[str], received: list[str], league_year: int, day: date
) -> list[dict[str, Any]]:
    """Each pair of drafts the picks sent may leave without a first. ``years`` is empty if there is no team to check."""
    problems = stepien_problem(label, sent, received, league_year=league_year, today=day)
    if problems is None:
        return [{"status": "unchecked", "years": [], "detail": f"{label} is not an NBA team code."}]
    out = []
    for certain, year in problems:
        years = f"{year} and {year + 1}"
        if certain:
            detail = f"{label} would have no first-round pick in {years}. A team cannot be left without one in two drafts in a row."
        else:
            detail = f"{label} may be left without a first-round pick in {years}, which is not allowed. It depends on protections, swaps or a forfeited pick."
        out.append(
            {
                "status": "fail" if certain else "undecided",
                "years": [year, year + 1],
                "detail": f"{detail} Pick ownership is as of {_day(OWNERSHIP_AS_OF)}.",
            }
        )
    return out


def cash_hard_caps(sent_mm: float, over_second_apron: bool) -> bool:
    """Whether sending this cash hard-caps a team at the second apron. A team over it cannot send any."""
    return sent_mm > 0 and not over_second_apron


def _cash_checks(me: dict[str, Any], received_mm: float, day: date) -> list[dict[str, str]]:
    """The season limits on cash, and the second apron's ban on sending it."""
    label, sent_mm = me["label"], sum(amount for amount, _ in me["cash"])
    if not sent_mm and not received_mm:
        return []
    used = cash_used(label, SHEET_SEASON_END) if _covered(day) else None
    out = []
    if used is None:
        detail = f"No record of the cash {label} has moved in trades that season."
        out.append(_check("Cash limit", "unchecked", detail, _CASH_SOURCE))
    else:
        since = _day(date.fromisoformat(used["as_of"]))
        for verb, done, amount in (("send", used["sent_mm"], sent_mm), ("receive", used["received_mm"], received_mm)):
            left = used["limit_mm"] - done
            if amount > left + 1e-6:
                detail = (
                    f"{label} can {verb} ${left:.3f}M more in cash this season, not ${amount:.3f}M. The limit is "
                    f"${used['limit_mm']:.3f}M a season, and ${done:.3f}M was used by {since}."
                )
                out.append(_check("Cash limit", "fail", detail, _CASH_SOURCE))
    if sent_mm and me["over_second_apron"]:
        status = "fail" if me["salary_known"] else "undecided"
        detail = f"{label} would be over the second apron after this trade, so it cannot send cash."
        if not me["salary_known"]:
            detail += " An unknown salary could change that."
        out.append(_check("Cash over the second apron", status, detail, _CASH_SOURCE))
    elif cash_hard_caps(sent_mm, me["over_second_apron"]) and not me["hard_cap"]:
        detail = f"Sending cash hard-caps {label} at the second apron for the rest of the season."
        out.append(_check("Hard cap from sending cash", "note", detail, _HARD_CAP_SOURCE))
    return out


_OLD_RIGHTS = (
    "draft rights to a player picked more than three drafts ago, which count only if the league thinks he may still "
    "sign in the NBA"
)


def _links(side: dict[str, Any], day: date, min_cash_mm: float) -> tuple[set[str], dict[str, str]]:
    """Teams this one surely sends something that counts, and others it may, with what the doubt is."""
    sure, maybe = {p["to"] for p in side["players"]}, {}
    for pick_id, to in side["picks"]:
        counts = counts_as_contact(pick_id)
        if counts:
            sure.add(to)
        elif counts is None:
            maybe[to] = "a pick that may never change hands, which does not count"
    for draft_year, to in side["rights"]:
        if is_sure_prospect(draft_year, day):
            sure.add(to)
        else:
            maybe[to] = _OLD_RIGHTS
    cash: dict[str, float] = {}
    for amount, to in side["cash"]:
        cash[to] = cash.get(to, 0.0) + amount
    sure |= {to for to, amount in cash.items() if amount >= min_cash_mm - 1e-9}
    return sure, maybe


def _contact_checks(label: str, sides: list[dict[str, Any]], day: date) -> list[dict[str, str]]:
    """With three or more teams, each must send something to, or get something from, at least two others."""
    sure: set[str] = set()
    maybe: dict[str, str] = {}
    for s in sides:
        certain, doubtful = _links(s, day, MIN_CASH_MULTI_MM)
        if s["label"] == label:
            sure |= certain
            maybe |= doubtful
        else:
            sure |= {s["label"]} if label in certain else set()
            maybe |= {s["label"]: doubtful[label]} if label in doubtful else {}
    if len(sure) >= 2:
        return []
    rule = "Dealing with two other teams"
    need = "In a trade of three or more teams, each one must send something to, or get something from, at least two others."
    if len(sure | maybe.keys()) >= 2:
        doubts = " or ".join(sorted({why for team, why in maybe.items() if team not in sure}))
        return [_check(rule, "undecided", f"{label} reaches two other teams only through {doubts}. {need}", _RULES_SOURCE)]
    others = sorted(sure | maybe.keys())
    only = f"only with {', '.join(others)}" if others else "with no one in a way that counts"
    detail = (
        f"{label} deals {only}. {need} Add a player, a pick, draft rights or at least ${MIN_CASH_MULTI_MM}M in cash. "
        "Pick swaps and smaller amounts do not count."
    )
    return [_check(rule, "condition", detail, _RULES_SOURCE)]


def _gives_checks(side: dict[str, Any], day: date) -> list[dict[str, str]]:
    """With two teams, each must send at least one thing that counts. Here a pick swap or protected pick does."""
    sure, maybe = _links(side, day, MIN_CASH_MM)
    if sure or side["picks"]:
        return []
    rule, label = "Sending something back", side["label"]
    need = "In a two-team trade each team must send something."
    if maybe:
        return [_check(rule, "undecided", f"{label} sends only {_OLD_RIGHTS}. {need}", _RULES_SOURCE)]
    detail = f"{label} sends nothing that counts. {need} A pick, draft rights or ${MIN_CASH_MM * 1000:.0f},000 in cash is enough."
    return [_check(rule, "condition", detail, _RULES_SOURCE)]


def check_trade_rules(
    sides: list[dict[str, Any]],
    *,
    league_year: int,
    trade_date: date | None = None,
    salary_ok: bool | None,
) -> dict[str, Any]:
    """
    Check every team and combine the result with the salary verdict.

    Each side has ``label``, ``players`` (resolved rows it sends, with ``to`` as the label of the
    team that gets each one), ``picks`` (pairs of pick id and receiving label),
    ``standard_players`` (roster size before the trade, or None), ``combines`` (whether the salary
    rule it used adds outgoing salaries together) and ``salary_checks`` (extra results to report).
    If it sends cash or draft rights: ``cash`` (pairs of $M and receiving label) and ``rights`` (pairs of
    draft year and receiving label). ``over_second_apron`` (after the trade), ``salary_known`` and
    ``hard_cap`` decide whether it may send cash.

    ``stepien`` in the result has, by team key, what the back-to-back first-round pick rule found: the same
    findings as in that team's checks, with the years. None if the team sends no picks, so the rule was not run.
    """
    day = trade_date or date.today()
    unset = {"cash": [], "rights": [], "over_second_apron": False, "salary_known": True, "hard_cap": None}
    sides = [{**unset, **s} for s in sides]
    sheet = load_restrictions()
    checks: list[list[dict[str, str]]] = []
    stepien: list[list[dict[str, Any]] | None] = []
    for me in sides:
        label = me["label"]
        others = [s for s in sides if s is not me]
        got_players = [p for s in others for p in s["players"] if p["to"] == label]
        got_picks = [pick_id for s in others for pick_id, to in s["picks"] if to == label]
        mine = _player_checks(label, me["players"], me["combines"], day, sheet or {}) + me.get("salary_checks", [])
        if me["players"] and not _covered(day):
            season = f"{SHEET_SEASON_END - 1}-{SHEET_SEASON_END % 100}"
            detail = f"The list of who can veto a trade or signed too recently covers {season} only."
            mine.append(_check("Player restrictions", "unchecked", detail, _RULES_SOURCE))
        elif me["players"] and sheet is None:
            detail = "The list of who can veto a trade or signed too recently is missing, so this can't be decided."
            mine.append(_check("Player restrictions", "undecided", detail, _RULES_SOURCE))
        mine += _roster_checks(label, me["standard_players"], me["players"], got_players, day)
        gaps = None
        if me["picks"]:
            gaps = _stepien_findings(label, [pick_id for pick_id, _ in me["picks"]], got_picks, league_year, day)
            mine += [_check("Back-to-back first-round picks", g["status"], g["detail"], _STEPIEN_SOURCE) for g in gaps]
        stepien.append(gaps)
        got_cash = sum(amount for s in others for amount, to in s["cash"] if to == label)
        mine += _cash_checks(me, got_cash, day)
        mine += _contact_checks(label, sides, day) if len(sides) > 2 else _gives_checks(me, day)
        checks.append(mine)

    general = []
    for deadline, season_over in NO_TRADES_AFTER.values():
        if deadline < day <= season_over:
            detail = f"The trade deadline was {_day(deadline)}. Trades reopen after the regular season."
            general.append(_check("Trade deadline", "fail", detail, _RULES_SOURCE))

    found = {c["status"] for c in [*general, *(c for mine in checks for c in mine)]}
    if salary_ok is False or "fail" in found:
        status = "not_allowed"
    elif salary_ok is None or "undecided" in found:
        status = "undecided"
    else:
        status = "conditional" if "condition" in found else "allowed"
    return {
        "status": status,
        "trade_date": day.isoformat(),
        "general": general,
        **{f"team_{letter}": mine for letter, mine in zip(ascii_lowercase, checks)},
        "stepien": {f"team_{letter}": gaps for letter, gaps in zip(ascii_lowercase, stepien)},
    }
