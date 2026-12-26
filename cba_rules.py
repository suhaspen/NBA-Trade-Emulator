"""
Two-team salary matching, by apron tier.

The CBA limits the salary a team may *take back* based on the salary it *sends out*:

- Below the first apron: the expanded traded player exception (TPE). Three pieces,
  written here as max(min(2x + $0.25M, x + E), 1.25x + $0.25M), where E is set per season.
- Over the first apron: 100% of outgoing salary, with no $250k cushion.
- Over the second apron: 100%, and outgoing salaries cannot be combined, so each
  incoming player has to fit under a single outgoing player's salary.

A team can also take a player on without sending salary: into cap room, into a trade
exception left from an earlier deal, or with the mid-level, room, bi-annual or minimum
exception. ``check_side`` looks for a way to fit every incoming player and names the rule
each one relies on.

A team's tier is its position *after* the trade. The caller chooses it, and enters any cap
room and exceptions. Not checked: whether the team really has them, contract length limits
on the mid-level, room and bi-annual exceptions, trade
exceptions created by a sign-and-trade (barred over the second apron), base year compensation.

Sources:
- NBA/NBPA CBA key points: https://s3.documentcloud.org/documents/23796130/nba-cba-keypoints.pdf
- TPE formulas: https://cbaguide.com/transactions/trades/tpe/
- E for 2025-26: https://www.hoopsrumors.com/2025/06/salary-cap-tax-line-set-for-2025-26-nba-season.html
- E for 2026-27: https://www.hoopsrumors.com/2026/06/salary-cap-tax-line-set-for-2026-27-nba-season.html
- Everything else: the ``source`` of each entry in ``RULES``
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from dataclasses import dataclass, replace

CUSHION_MM = 0.25
_EPS = 1e-6
_USES_ROOM = "This trade uses cap room, which gives up this exception."
# Fitting players into exceptions is bin packing; stop with an error rather than hang.
_MAX_DEAD_ENDS = 50_000

# "E" above, keyed by the calendar year the season ends. It moves with the salary cap.
EXPANDED_TPE_MM = {2026: 8.527, 2027: 9.096}

# First and second apron, same key.
# 2025-26 and 2026-27: the salary cap articles above and
# https://www.hoopsrumors.com/2026/07/nba-teams-with-hard-caps-for-2026-27.html
APRONS_MM = {2026: (195.945, 207.824), 2027: (209.015, 221.686)}


@dataclass(frozen=True)
class SalaryBand:
    """How much salary a team in this tier may take back for what it sends out."""

    short_label: str
    rule: str
    explanation: str
    expanded: bool = False
    can_aggregate: bool = True


BRACKETS: dict[str, SalaryBand] = {
    "below_first_apron": SalaryBand(
        short_label="Below first apron",
        rule="take back 125–200% of outgoing",
        explanation=(
            "Expanded traded player exception: 200% + $0.25M on small outgoing salary, a flat "
            "seasonal allowance in the middle, 125% + $0.25M on large outgoing salary."
        ),
        expanded=True,
    ),
    "first_apron": SalaryBand(
        short_label="Over first apron",
        rule="take back up to 100% of outgoing",
        explanation="Incoming salary cannot exceed outgoing salary. Outgoing salaries can be combined.",
    ),
    "second_apron": SalaryBand(
        short_label="Over second apron",
        rule="take back up to 100%, no combining salaries",
        explanation=(
            "Incoming salary cannot exceed outgoing salary, and outgoing salaries cannot be combined: "
            "each incoming player must fit under one outgoing player's salary."
        ),
        can_aggregate=False,
    ),
}


_HR = "https://www.hoopsrumors.com"
_TPE_SOURCE = "https://cbaguide.com/transactions/trades/tpe/"
_OLD_TPE_SOURCE = f"{_HR}/2024/06/hoops-rumors-glossary-traded-player-exception-5.html"
_NEW_USES_SOURCE = f"{_HR}/2024/05/mid-level-room-bi-annual-exceptions-will-have-new-uses-this-offseason.html"
_VALUES_SOURCE = f"{_HR}/2025/06/values-of-2025-26-mid-level-bi-annual-exceptions.html"
_MINIMUM_SOURCE = (
    f"{_HR}/2025/01/minimum-salary-players-who-cant-be-acquired-using-minimum-salary-exception-3.html"
)


@dataclass(frozen=True)
class Rule:
    """A rule a verdict can rest on."""

    name: str
    text: str
    source: str
    # Apron the team may not cross for the rest of the season after relying on this rule.
    hard_cap: str | None = None


RULES: dict[str, Rule] = {
    "standard_tpe": Rule(
        "Standard traded player exception",
        "Take back up to 100% of one outgoing salary, plus $0.25M if below the first apron.",
        _TPE_SOURCE,
    ),
    "aggregated_tpe": Rule(
        "Aggregated traded player exception",
        "Combine outgoing salaries and take back up to 100%, plus $0.25M if below the first apron.",
        _TPE_SOURCE,
        "second apron",
    ),
    "expanded_tpe": Rule(
        "Expanded traded player exception",
        "Below the first apron, take back more than is sent, up to a limit set by outgoing salary.",
        _TPE_SOURCE,
        "first apron",
    ),
    "cap_room": Rule(
        "Cap room",
        "A team under the cap can end the trade up to $0.25M over it.",
        _TPE_SOURCE,
    ),
    "trade_exception": Rule(
        "Existing trade exception",
        "Take a player into an exception from an earlier trade, up to its remaining amount, "
        "plus $0.25M if below the first apron.",
        _OLD_TPE_SOURCE,
    ),
    "prior_trade_exception": Rule(
        "Trade exception from an earlier season",
        "As for any trade exception, but only below the first apron.",
        _OLD_TPE_SOURCE,
        "first apron",
    ),
    "non_taxpayer_mle": Rule(
        "Non-taxpayer mid-level exception",
        "Below the first apron, take players on up to its remaining amount, on contracts of up to four years.",
        _NEW_USES_SOURCE,
        "first apron",
    ),
    "bi_annual": Rule(
        "Bi-annual exception",
        "Below the first apron, take players on up to its remaining amount, on contracts of up to two years.",
        _NEW_USES_SOURCE,
        "first apron",
    ),
    "room_exception": Rule(
        "Room exception",
        "A team that used cap room can take players on up to its remaining amount, on contracts of up to three years.",
        _VALUES_SOURCE,
    ),
    "minimum": Rule(
        "Minimum-salary exception",
        "Any team can take on a player with a one- or two-year minimum contract.",
        _MINIMUM_SOURCE,
    ),
    "nothing_back": Rule(
        "No salary coming in",
        "Salary matching limits only what a team takes back.",
        _TPE_SOURCE,
    ),
    "over_limit": Rule(
        "Salary limit exceeded",
        "Incoming salary does not fit the outgoing salary, cap room or exceptions entered.",
        _TPE_SOURCE,
    ),
    "hard_cap": Rule(
        "Hard cap exceeded",
        "This team has already used a move that bars it from ending any day this season over that apron.",
        f"{_HR}/2026/07/nba-teams-with-hard-caps-for-2026-27.html",
    ),
    "no_combining": Rule(
        "No combining salaries over the second apron",
        "Each incoming player must fit under one outgoing player's salary.",
        _TPE_SOURCE,
    ),
}

# Exceptions a caller can enter, with full-season amounts in $M where the CBA sets one.
# 2026-27: https://www.yardbarker.com/nba/articles/values_of_202627_mid_level_bi_annual_exceptions/s1_14822_44014426
EXCEPTION_MM: dict[str, dict[int, float]] = {
    "trade_exception": {},
    "non_taxpayer_mle": {2026: 14.104, 2027: 15.044},
    "bi_annual": {2026: 5.134, 2027: 5.477},
    "room_exception": {2026: 8.781, 2027: 9.366},
}


@dataclass(frozen=True)
class CapException:
    """An exception the team still has. ``prior_season`` matters only for trade exceptions."""

    kind: str
    amount_mm: float
    prior_season: bool = False

    @property
    def rule(self) -> str:
        return "prior_trade_exception" if self.kind == "trade_exception" and self.prior_season else self.kind


@dataclass(frozen=True)
class Route:
    """The rule that lets a team take on some of the incoming players (by index)."""

    rule: str
    players: tuple[int, ...]
    salary_mm: float
    limit_mm: float | None = None


@dataclass(frozen=True)
class SideCheck:
    """Result of the salary rules for one team."""

    ok: bool
    # Limit from outgoing salary alone, before cap room and exceptions.
    max_incoming_mm: float
    band: SalaryBand
    # Totals fit, but only by combining outgoing salaries, which this tier cannot do.
    aggregation_blocked: bool = False
    # How every incoming player fits, or the one rule that was broken.
    routes: tuple[Route, ...] = ()
    # Entered cap room or exceptions this team cannot use, and why.
    notes: tuple[str, ...] = ()
    # For each exception entered, in order: why this team cannot use it, or None.
    exception_blocks: tuple[str | None, ...] = ()


def get_band(key: str | None) -> SalaryBand:
    return BRACKETS.get(key or "", BRACKETS["below_first_apron"])


def _nearest_year[T](by_year: dict[int, T], league_year: int) -> T:
    return by_year[min(by_year, key=lambda y: abs(y - league_year))]


def expanded_tpe_mm(league_year: int) -> float:
    """Seasonal allowance; years without a published figure use the nearest known one."""
    return _nearest_year(EXPANDED_TPE_MM, league_year)


def first_apron_mm(league_year: int) -> float:
    return _nearest_year(APRONS_MM, league_year)[0]


def _apron_gap_mm(league_year: int) -> float:
    first, second = _nearest_year(APRONS_MM, league_year)
    return second - first


def tier_after(first_apron_room_mm: float, added_mm: float, league_year: int) -> str:
    """Tier once a trade adds ``added_mm`` of salary, from the room under the first apron before it."""
    room = first_apron_room_mm - added_mm
    if room >= -_EPS:
        return "below_first_apron"
    return "first_apron" if room >= -_apron_gap_mm(league_year) - _EPS else "second_apron"


def apply_hard_cap(
    check: SideCheck, incoming: int, added_mm: float, first_apron_room_mm: float, hard_cap: str, league_year: int
) -> SideCheck:
    """Fail a side that would end over the apron it is hard-capped at, whatever rule it used."""
    room = first_apron_room_mm + (_apron_gap_mm(league_year) if hard_cap == "second" else 0.0)
    if added_mm <= max(room, 0.0) + _EPS:
        return check
    return replace(
        check,
        ok=False,
        routes=(Route("hard_cap", tuple(range(incoming)), added_mm, max(room, 0.0)),),
        # The trade fails, so it uses no cap room.
        exception_blocks=tuple(None if b == _USES_ROOM else b for b in check.exception_blocks),
    )


def make_exception(
    kind: str, amount_mm: float | None, league_year: int, prior_season: bool = False
) -> CapException:
    """Build an exception, using the full-season amount when none is given."""
    if kind not in EXCEPTION_MM:
        raise ValueError(f"Unknown exception: {kind!r}")
    if amount_mm is None:
        if not EXCEPTION_MM[kind]:
            raise ValueError(f"Enter the remaining amount of the {RULES[kind].name.lower()}")
        amount_mm = _nearest_year(EXCEPTION_MM[kind], league_year)
    if not 0 <= amount_mm < float("inf"):
        raise ValueError("An exception's amount cannot be negative")
    return CapException(kind, float(amount_mm), prior_season)


def max_incoming_mm(outgoing_mm: float, bracket: str | None, league_year: int) -> float:
    """Most total salary a team can take back for ``outgoing_mm``."""
    if outgoing_mm <= 0:
        return 0.0  # no outgoing player, so no traded player exception
    if not get_band(bracket).expanded:
        return outgoing_mm
    return max(
        min(2 * outgoing_mm + CUSHION_MM, outgoing_mm + expanded_tpe_mm(league_year)),
        1.25 * outgoing_mm + CUSHION_MM,
    )


def min_outgoing_mm(incoming_mm: float, bracket: str | None, league_year: int) -> float:
    """Least total salary a team must send to take back ``incoming_mm`` (inverse of the above)."""
    if incoming_mm <= 0:
        return 0.0
    if not get_band(bracket).expanded:
        return incoming_mm
    return max(
        0.0,
        min(
            max((incoming_mm - CUSHION_MM) / 2, incoming_mm - expanded_tpe_mm(league_year)),
            (incoming_mm - CUSHION_MM) / 1.25,
        ),
    )


def _place(salaries: Sequence[float], capacity: Sequence[float]) -> tuple[int, ...] | None:
    """Assign each salary to one bucket without overfilling any, preferring earlier buckets."""
    if sum(salaries) > sum(capacity) + _EPS * (len(salaries) + 1):
        return None
    order = sorted(range(len(salaries)), key=lambda i: -salaries[i])
    dead: set[tuple[int, tuple[float, ...]]] = set()

    def go(k: int, room: tuple[float, ...]) -> tuple[int, ...] | None:
        if len(dead) > _MAX_DEAD_ENDS:
            raise ValueError("Too many players and exceptions to check. Remove exceptions this trade does not need.")
        if k == len(order):
            return ()
        if (k, room) in dead:
            return None
        need = salaries[order[k]]
        for j, r in enumerate(room):
            if need <= r + _EPS and r not in room[:j]:
                rest = go(k + 1, room[:j] + (round(r - need, 6),) + room[j + 1 :])
                if rest is not None:
                    return (j, *rest)
        dead.add((k, room))
        return None

    found = go(0, tuple(capacity))
    if found is None:
        return None
    by_player = dict(zip(order, found, strict=True))
    return tuple(by_player[i] for i in range(len(salaries)))


def _matching_rule(outgoing: Sequence[float], matched: Sequence[float], band: SalaryBand) -> str:
    """Least restrictive traded player exception that covers the salaries being matched."""
    cushion = CUSHION_MM if band.expanded else 0.0
    if any(sum(matched) <= s + cushion + _EPS for s in outgoing) or _place(matched, outgoing) is not None:
        return "standard_tpe"
    if sum(matched) <= sum(outgoing) + cushion + _EPS:
        return "aggregated_tpe"
    return "expanded_tpe"


def _matching_limit(
    rule: str, outgoing: Sequence[float], matched: Sequence[float], band: SalaryBand, limit: float
) -> float:
    """What the rule named by ``_matching_rule`` allows. Only to show; whether the trade fits is decided before."""
    if rule == "expanded_tpe":
        return limit
    cushion = CUSHION_MM if band.expanded else 0.0
    one = max(outgoing) + cushion
    if rule == "standard_tpe" and sum(matched) <= one + _EPS:
        return one
    # Several players, each under a salary of his own, or salaries combined.
    return sum(outgoing) + (cushion if rule == "aggregated_tpe" else 0.0)


def check_side(
    outgoing: Sequence[float],
    incoming: Sequence[float],
    bracket: str | None,
    league_year: int,
    *,
    cap_room_mm: float | None = None,
    exceptions: Sequence[CapException] = (),
    minimum: Collection[int] = (),
) -> SideCheck:
    """
    Check one team. Salaries are per player in $M.

    ``cap_room_mm`` is room before the trade. ``minimum`` holds the indexes of incoming
    players on one- or two-year minimum contracts.
    """
    band = get_band(bracket)
    limit = max_incoming_mm(sum(outgoing), bracket, league_year)
    below_apron = band.expanded

    notes: list[str] = []
    usable: list[CapException] = []
    blocks: list[str | None] = []
    for e in exceptions:
        if below_apron or e.rule == "trade_exception":
            usable.append(e)
            blocks.append(None)
        else:
            earlier = e.rule == "prior_trade_exception"
            blocks.append(
                f"{'Made in an earlier season, so not' if earlier else 'Not'} available over the first apron."
            )
            notes.append(f"{RULES[e.rule].name}: not available over the first apron.")
    if cap_room_mm is not None and not below_apron:
        notes.append("Cap room: a team over an apron has none.")
        cap_room_mm = None

    fixed = [Route("minimum", (i,), incoming[i]) for i in sorted(minimum) if incoming[i] > 0]
    todo = [i for i, s in enumerate(incoming) if s > 0 and i not in minimum]
    needs = [incoming[i] for i in todo]

    def result(ok: bool, routes: list[Route], blocked: bool = False) -> SideCheck:
        uses_room = any(r.rule == "cap_room" for r in routes)
        why = [
            _USES_ROOM if uses_room and e.kind != "room_exception" else b
            for e, b in zip(exceptions, blocks, strict=True)
        ]
        return SideCheck(ok, limit, band, blocked, tuple(routes), tuple(dict.fromkeys(notes)), tuple(why))

    def attempt(buckets: list[tuple[str, float]]) -> list[Route] | None:
        """Fit everyone into (rule, capacity) buckets; "match" is outgoing salary."""
        placed = _place(needs, [c for _, c in buckets])
        if placed is None:
            return None
        routes = []
        matched = [k for k, j in enumerate(placed) if buckets[j][0] == "match"]
        if matched:
            salaries = [needs[k] for k in matched]
            rule = _matching_rule(outgoing, salaries, band)
            most = _matching_limit(rule, outgoing, salaries, band, limit)
            routes.append(Route(rule, tuple(todo[k] for k in matched), sum(salaries), most))
        for j, (rule, capacity) in enumerate(buckets):
            inside = [k for k, b in enumerate(placed) if b == j]
            if rule != "match" and inside:
                routes.append(
                    Route(rule, tuple(todo[k] for k in inside), sum(needs[k] for k in inside), capacity)
                )
        return routes

    if not needs:
        return result(True, fixed or [Route("nothing_back", (), 0.0)])

    match = [("match", limit)] if band.can_aggregate else [("match", s) for s in outgoing]
    cushion = CUSHION_MM if below_apron else 0.0

    def as_buckets(kinds: Collection[str]) -> list[tuple[str, float]]:
        return [
            (e.rule, e.amount_mm + (cushion if e.kind == "trade_exception" else 0.0))
            for e in usable
            if e.kind in kinds
        ]

    plans = [match]
    if cap_room_mm is not None:
        # Using room gives up every exception except the room and minimum ones.
        room = ("cap_room", cap_room_mm + sum(outgoing) + CUSHION_MM)
        plans += [[room], [room, *as_buckets(["room_exception"])]]
    plans.append([*match, *as_buckets(EXCEPTION_MM)])
    for plan in plans:
        routes = attempt(plan)
        if routes is not None:
            return result(True, [*routes, *fixed])

    blocked = not band.can_aggregate and sum(needs) <= limit + _EPS
    return result(
        False, [Route("no_combining" if blocked else "over_limit", tuple(todo), sum(needs), limit)], blocked
    )
