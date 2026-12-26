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
