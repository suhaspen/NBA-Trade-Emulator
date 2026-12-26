"""
Player value stats published by NBA.com, and how small samples are handled.

The app rates players on two NBA.com stats:

  - ``net_rating``: team points per 100 possessions minus opponent points per 100
    possessions while the player is on the court. It depends heavily on teammates.
  - ``pie``: Player Impact Estimate, the player's share of the box-score events in the
    games he played, as a fraction (0.10 is roughly an average player).

Neither is BPM or VORP, and neither can be converted into them.

Both are per-possession rates, so one good short appearance can beat a full season.
``shrink_to_replacement`` pulls each rate toward a replacement-level value in proportion
to how few minutes stand behind it:

    adjusted = (minutes * observed + K * replacement) / (minutes + K)

At K minutes the observed value and the replacement value count equally.
"""

from __future__ import annotations

from pathlib import Path

import pandas as pd

# Minutes-weighted averages of players under 500 minutes in the 2025-26 snapshot. Someone
# with little playing time is assumed to be like others with little playing time.
REPLACEMENT_PIE = 0.077
REPLACEMENT_NET_RATING = -4.1

# K, in minutes: noise variance over between-player variance, rounded from a fit of
# (value - mean)^2 against 1 / minutes on the 2025-26 snapshot. These are rough: the PIE
# fit moves between about 0 and 100 depending on the minutes cutoff.
PIE_PRIOR_MINUTES = 100.0
NET_RATING_PRIOR_MINUTES = 300.0

# Minutes-weighted impact of the 82 players paid $2.3M to $3M on 26 December 2026: what a
# minimum contract buys. A player at or below it is worth a minimum salary.
MINIMUM_CONTRACT_IMPACT = -2.36
MINIMUM_SALARY_MM = 2.3
# Minutes per game that count as a full role; this season's most-used players average about 36.
FULL_ROLE_MINUTES = 36.0

# Rough impact for players missing from player_impact.csv: a minutes-weighted straight line
# through the players who are in it (correlation 0.86).
ROUGH_IMPACT = {"base": -4.85, "pie_adj": 38.0, "net_rating_adj": 0.175}

REQUIRED_VALUE_COLUMNS = ("net_rating", "pie", "games_played", "min_per_game")


def total_minutes(df: pd.DataFrame) -> pd.Series:
    """Season minutes, rebuilt from games played and minutes per game."""
    gp = pd.to_numeric(df["games_played"], errors="coerce").fillna(0.0)
    mpg = pd.to_numeric(df["min_per_game"], errors="coerce").fillna(0.0)
    return (gp * mpg).clip(lower=0.0)


def shrink_to_replacement(
    observed: pd.Series,
    minutes: pd.Series,
    replacement: float,
    prior_minutes: float,
) -> pd.Series:
    """Weighted average of the observed rate and a replacement-level rate."""
    value = pd.to_numeric(observed, errors="coerce").fillna(replacement)
    return (minutes * value + prior_minutes * replacement) / (minutes + prior_minutes)


def adjusted_pie(pie: pd.Series, minutes: pd.Series) -> pd.Series:
    return shrink_to_replacement(pie, minutes, REPLACEMENT_PIE, PIE_PRIOR_MINUTES)


def adjusted_net_rating(net_rating: pd.Series, minutes: pd.Series) -> pd.Series:
    return shrink_to_replacement(
        net_rating, minutes, REPLACEMENT_NET_RATING, NET_RATING_PRIOR_MINUTES
    )


def require_value_columns(df: pd.DataFrame) -> None:
    """Fail loudly instead of scoring every player on a column of zeros."""
    missing = [c for c in REQUIRED_VALUE_COLUMNS if c not in df.columns]
    if missing:
        raise ValueError(
            f"Player data is missing {', '.join(missing)}. Older files stored net rating as "
            "'bpm' and PIE x 40 as 'vorp'; rebuild with fetch_nba_league_stats.py."
        )


def absent_players(players: pd.DataFrame, players_path: str | Path) -> pd.DataFrame:
    """
    Players under contract who have not played this season, from absent_players.csv.

    Their stats are last season's, so ``games_played`` is cut to the same share of the games
    teams have played so far. A full season would otherwise outweigh everyone else's
    part-season. Anyone who has since appeared in ``players`` is left out.
    """
    path = Path(players_path).with_name("absent_players.csv")
    if not path.is_file():
        return pd.DataFrame(columns=["player_id", "stats_season", "contract_type"])
    out = pd.read_csv(path)
    out = out[~out["player_id"].isin(players["player_id"])].reset_index(drop=True)
    team_games = float(players.groupby("team")["games_played"].max().median())
    out["games_played"] = (out["games_played"] * min(team_games / 82.0, 1.0)).round(1)
    return out


def impact_for_minutes(impact: pd.Series, min_per_game: pd.Series) -> pd.Series:
    """
    Impact of a full role filled by this player, with a minimum-contract player for the rest.

    Impact is a rate, so on its own a 20-minute player counts as much as a 36-minute one.
    Players rated below a minimum-contract player keep their own impact.
    """
    share = (min_per_game / FULL_ROLE_MINUTES).clip(0.0, 1.0)
    filled = MINIMUM_CONTRACT_IMPACT + (impact - MINIMUM_CONTRACT_IMPACT) * share
    return filled.where(impact > MINIMUM_CONTRACT_IMPACT, impact)


def worth_mm(impact: pd.Series, min_per_game: pd.Series, salary_mm: pd.Series) -> pd.Series:
    """
    What each player's production would cost at this season's going rate, in $M.

    Production is impact above a minimum-contract player, times minutes per game. The rate is
    set so that all production together costs what teams pay above the minimum. A star can be
    worth more than the largest salary allowed.
    """
    production = (impact - MINIMUM_CONTRACT_IMPACT).clip(lower=0.0) * min_per_game
    paid = salary_mm.notna()
    total = float(production[paid].sum())
    spent = float((salary_mm[paid] - MINIMUM_SALARY_MM).clip(lower=0.0).sum())
    return MINIMUM_SALARY_MM + production * (spent / total if total > 0 else 0.0)
