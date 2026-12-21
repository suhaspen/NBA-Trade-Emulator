"""
Two-team salary matching, by apron tier.

The CBA limits the salary a team may *take back* based on the salary it *sends out*:

- Below the first apron: the expanded traded player exception (TPE). Three pieces,
  written here as max(min(2x + $0.25M, x + E), 1.25x + $0.25M), where E is set per season.
- Over the first apron: 100% of outgoing salary, with no $250k cushion.
- Over the second apron: 100%, and outgoing salaries cannot be combined, so each
  incoming player has to fit under a single outgoing player's salary.

A team's tier is its position *after* the trade, and the caller chooses it. Not modeled:
cap room, minimum/mid-level exceptions, previously generated TPEs, hard caps, sign-and-trade.

Sources:
- NBA/NBPA CBA key points: https://s3.documentcloud.org/documents/23796130/nba-cba-keypoints.pdf
- TPE formulas: https://cbaguide.com/transactions/trades/tpe/
- E for 2025-26: https://www.hoopsrumors.com/2025/06/salary-cap-tax-line-set-for-2025-26-nba-season.html
- E for 2026-27: https://www.hoopsrumors.com/2026/06/salary-cap-tax-line-set-for-2026-27-nba-season.html
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

CUSHION_MM = 0.25
_EPS = 1e-6

# "E" above, keyed by the calendar year the season ends. It moves with the salary cap.
EXPANDED_TPE_MM = {2026: 8.527, 2027: 9.096}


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


@dataclass(frozen=True)
class SideCheck:
    """Result of the matching rule for one team."""

    ok: bool
    max_incoming_mm: float
    band: SalaryBand
    # Totals fit, but only by combining outgoing salaries, which this tier cannot do.
    aggregation_blocked: bool = False


def get_band(key: str | None) -> SalaryBand:
    return BRACKETS.get(key or "", BRACKETS["below_first_apron"])


def expanded_tpe_mm(league_year: int) -> float:
    """Seasonal allowance; years without a published figure use the nearest known one."""
    nearest = min(EXPANDED_TPE_MM, key=lambda y: abs(y - league_year))
    return EXPANDED_TPE_MM[nearest]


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


def _fits_without_aggregating(outgoing: Sequence[float], incoming: Sequence[float]) -> bool:
    """Can every incoming player be assigned to one outgoing player's salary?"""
    players = sorted((s for s in incoming if s > 0), reverse=True)

    def place(i: int, room: tuple[float, ...]) -> bool:
        if i == len(players):
            return True
        for r in set(room):
            if players[i] <= r + _EPS:
                j = room.index(r)
                if place(i + 1, tuple(sorted(room[:j] + (r - players[i],) + room[j + 1 :]))):
                    return True
        return False

    return place(0, tuple(sorted(outgoing)))


def check_side(
    outgoing: Sequence[float], incoming: Sequence[float], bracket: str | None, league_year: int
) -> SideCheck:
    """Check one team. Both arguments are per-player salaries in $M."""
    band = get_band(bracket)
    limit = max_incoming_mm(sum(outgoing), bracket, league_year)
    fits = sum(incoming) <= limit + _EPS
    blocked = fits and not band.can_aggregate and not _fits_without_aggregating(outgoing, incoming)
    return SideCheck(ok=fits and not blocked, max_incoming_mm=limit, band=band, aggregation_blocked=blocked)
