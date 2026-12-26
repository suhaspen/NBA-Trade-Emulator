"""
How good is each team's first-round pick likely to be?

picks.py gives every first in the same draft one value. This works out how much more or less than
average a team's own pick is worth, from two parts:

1. How good the team should be when the draft comes. Its net rating and its age (both weighted by
   minutes) predict its net rating up to four seasons on. Past that they told nothing about
   the seasons used for checking, so every pick counts as average.
2. What each draft slot has been worth, and the chance of landing in it. The 16-team lottery that
   starts with the 2027 draft is played out many times: https://pr.nba.com/nba-board-of-governors-approves-new-draft-lottery-system-to-address-tanking/
   It is set only to 2029; later drafts are assumed to work the same way.

Simplifications: teams are ordered by net rating across the whole league, so the play-in teams are
those ranked 11th to 16th from the bottom, and the limits on winning the lottery several years in
a row are ignored.

Trained on seasons to 2011-12 and checked on later ones; the app's numbers use every season.
Needs data/nba_com/ (python -m history.nba_pie). Writes data/pick_outlook.csv, which the app reads,
and artifacts/pick_outlook_test.json:
  python -m ml.pick_outlook
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

from history.nba_pie import load
from history.sources import ROOT
from picks import normalize_team

OUT_CSV = ROOT / "data" / "pick_outlook.csv"
TEST_JSON = ROOT / "artifacts" / "pick_outlook_test.json"
LAST_FIT_SEASON = 2012
YEARS_AHEAD = 4
SIMULATIONS = 20_000
TEAMS = 30

# Production in the five seasons after the draft falls by a fixed amount each time the pick number
# doubles: a straight line on log2(pick) through the 150 first-rounders of 2010 and 2017 to 2020,
# the drafts whose pick numbers Wikidata has in full. Units are estimated RAPTOR above a
# minimum-contract player times thousands of minutes. The slope is uncertain: 80% of resamples of
# those players gave between -4.0 and -7.2.
SLOT_VALUE_FIRST, SLOT_VALUE_PER_DOUBLING = 33.9, -5.5

# Lottery balls from the worst record up: three relegated teams, seven more that miss the play-in,
# four play-in seeds 9 and 10, then the two losers of the 7 v 8 games.
BALLS = np.array([2] * 3 + [3] * 7 + [2] * 4 + [1] * 2, dtype=float)
RELEGATED, RELEGATED_FLOOR = 3, 12

# Points per game vary by about 13 around a team's true level.
GAME_NOISE = 13.0
SEASON_GAMES = 82


def slot_values() -> np.ndarray:
    return SLOT_VALUE_FIRST + SLOT_VALUE_PER_DOUBLING * np.log2(np.arange(1, TEAMS + 1))


def team_seasons(rows: pd.DataFrame) -> pd.DataFrame:
    """Net rating and age of every team-season, weighted by minutes."""
    mp = rows["games_played"] * rows["min_per_game"]
    sums = pd.DataFrame({"mp": mp, "net": rows["net_rating"] * mp, "age": rows["age"] * mp})
    sums = sums.groupby([rows["season"], rows["team"]]).sum()
    return sums[["net", "age"]].div(sums["mp"], axis=0).reset_index()


def pairs(teams: pd.DataFrame, ahead: int) -> pd.DataFrame:
    later = teams[["season", "team", "net"]].rename(columns={"net": "later"})
    return teams.merge(later.assign(season=later["season"] - ahead), on=["season", "team"])


def _inputs(rows: pd.DataFrame) -> np.ndarray:
    return np.column_stack([np.ones(len(rows)), rows["net"], rows["age"]])


def fit(rows: pd.DataFrame) -> tuple[np.ndarray, float]:
    """Weights for (1, net rating, age), and the typical miss."""
    weights = np.linalg.lstsq(_inputs(rows), rows["later"], rcond=None)[0]
    return weights, float((rows["later"] - _inputs(rows) @ weights).std(ddof=3))


def _fill(slots: np.ndarray) -> np.ndarray:
    """Give non-relegated teams, in drawn order, the slots that relegated teams do not hold."""
    out = slots.copy()
    taken = np.zeros(slots.shape, dtype=bool)
    np.put_along_axis(taken, slots[:, :RELEGATED], True, axis=1)
    free = np.nonzero(~taken)[1].reshape(len(slots), -1)
    others = np.argsort(np.argsort(slots[:, RELEGATED:], axis=1), axis=1)
    out[:, RELEGATED:] = np.take_along_axis(free, others, axis=1)
    return out


def lottery(order: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Draft slots (from 0) for teams listed worst first, one row per simulated season."""
    n = len(BALLS)
    # Sorting by exponential waiting times draws teams in turn with chances in proportion to balls.
    drawn = np.argsort(rng.exponential(size=(len(order), n)) / BALLS, axis=1)
    slots = np.empty_like(drawn)
    np.put_along_axis(slots, drawn, np.broadcast_to(np.arange(n), drawn.shape), axis=1)
    # Relegated teams drawn after their floor move up to it, the last drawn taking the floor itself
    # and the others the slots just above. The rest keep their order in the slots left.
    late_first = np.argsort(-slots[:, :RELEGATED], axis=1)
    limits = np.broadcast_to(RELEGATED_FLOOR - 1 - np.arange(RELEGATED), late_first.shape)
    capped = np.minimum(np.take_along_axis(slots, late_first, axis=1), limits)
    np.put_along_axis(slots, late_first, capped, axis=1)
    slots = _fill(slots)
    out = np.empty_like(order)
    np.put_along_axis(out, order[:, :n], slots, axis=1)
    np.put_along_axis(out, order[:, n:], np.broadcast_to(np.arange(n, TEAMS), (len(order), TEAMS - n)), axis=1)
    return out


def pick_worth(expected: np.ndarray, miss: float, rng: np.random.Generator) -> np.ndarray:
    """Average slot value of each team's pick, over the average pick."""
    nets = expected + rng.normal(scale=miss, size=(SIMULATIONS, len(expected)))
    values = slot_values()
    return values[lottery(np.argsort(nets, axis=1), rng)].mean(axis=0) / values.mean()


def rest_of_season(net: pd.Series, games: float, spread: float) -> tuple[pd.Series, float]:
    """Expected final net rating of teams ``games`` into a season, and the typical miss."""
    played, noise = games / SEASON_GAMES, GAME_NOISE**2 / games
    trust = max(0.0, 1 - noise / spread**2)
    left = 1 - played
    miss = left * np.sqrt(trust * noise + GAME_NOISE**2 / max(SEASON_GAMES - games, 1.0))
    return net * (played + left * trust), float(miss)


def check(teams: pd.DataFrame, rng: np.random.Generator) -> dict:
    """On seasons after ``LAST_FIT_SEASON``: does the outlook match where the pick would have landed?"""
    out = {}
    for ahead in range(1, YEARS_AHEAD + 3):
        rows = pairs(teams, ahead)
        weights, miss = fit(rows[rows["season"] + ahead <= LAST_FIT_SEASON])
        rows = rows[rows["season"] > LAST_FIT_SEASON]
        got = []
        for _, g in rows.groupby("season"):
            said = pick_worth(_inputs(g) @ weights, miss, rng)
            was = pick_worth(g["later"].to_numpy(), 1e-6, rng)
            got.append(pd.DataFrame({"said": said, "was": was}))
        every = pd.concat(got)
        top = every["said"] >= every["said"].quantile(2 / 3)
        low = every["said"] <= every["said"].quantile(1 / 3)
        out[str(ahead)] = {
            "n": len(every),
            "correlation": round(float(np.mean([g["said"].corr(g["was"]) for g in got])), 3),
            "best_third_said": round(float(every.loc[top, "said"].mean()), 3),
            "best_third_was": round(float(every.loc[top, "was"].mean()), 3),
            "worst_third_said": round(float(every.loc[low, "said"].mean()), 3),
            "worst_third_was": round(float(every.loc[low, "was"].mean()), 3),
        }
    return out


def current_outlook(teams: pd.DataFrame, now: pd.DataFrame, season: int, games: float, rng: np.random.Generator) -> pd.DataFrame:
    spread = float(teams.groupby("season")["net"].std().mean())
    end, miss = rest_of_season(now["net"], games, spread)
    # The fit saw full seasons, so later drafts start from the expected end of this one.
    start = now.assign(net=end)
    out = [now[["team"]].assign(draft_year=season, worth=pick_worth(end.to_numpy(), miss, rng))]
    for ahead in range(1, YEARS_AHEAD + 1):
        weights, off = fit(pairs(teams, ahead))
        worth = pick_worth(_inputs(start) @ weights, off, rng)
        out.append(now[["team"]].assign(draft_year=season + ahead, worth=worth))
    return pd.concat(out).sort_values(["team", "draft_year"]).round({"worth": 3})


def main() -> None:
    rng = np.random.default_rng(0)
    teams = team_seasons(load())
    result = {
        "note": "Pick worth over an average first, by seasons ahead: what was said against where the team finished",
        "checked_on": f"seasons after {LAST_FIT_SEASON}",
        "seasons_ahead": check(teams, rng),
    }
    pool = pd.read_csv(ROOT / "data" / "players.csv")
    season = int(json.loads((ROOT / "data" / "season.json").read_text())["stats_season"][:4]) + 1
    games = float(pool.groupby("team")["games_played"].max().median())
    now = team_seasons(pool.assign(season=season, team=pool["team"].map(normalize_team)))
    outlook = current_outlook(teams, now, season, games, rng)
    outlook.to_csv(OUT_CSV, index=False)
    TEST_JSON.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))
    print(outlook.pivot(index="team", columns="draft_year", values="worth").sort_values(season).to_string())


if __name__ == "__main__":
    main()
