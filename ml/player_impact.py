"""
Impact rating behind trade value, and the test of whether it beats the old formula.

A player's impact is his estimated RAPTOR (ml/pie_bridge.py) averaged over this season and the
two before it. Each earlier season counts ``DECAY`` times as much per minute as the next, and
``PRIOR_MINUTES`` of low-minutes play are added, so a short hot streak moves it little.

The test compares it with the old performance score on two questions it was not fitted to answer:
how players rate the season after, and how strong each team turns out to be when last season's
ratings are weighted by this season's minutes. The old score is tested without its points share,
because the past-season files have no points.

Needs data/nba_com/ (python -m history.nba_pie). Writes data/player_impact.csv, which the app
reads, and artifacts/player_impact_test.json:
  python -m ml.player_impact
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

from history.nba_defense import load as load_defense
from history.nba_pie import load
from history.sources import IDS_CSV, RAPTOR_CSV, ROOT
from ml.aging_model import LAST_TRAIN_SEASON, LAST_VAL_SEASON, MIN_MINUTES
from ml.forecast_current import with_snapshot
from ml.pie_bridge import METRICS_JSON, estimated_history
from value_stats import (
    MINIMUM_CONTRACT_IMPACT,
    absent_players,
    adjusted_net_rating,
    adjusted_pie,
    impact_for_minutes,
)

IMPACT_CSV = ROOT / "data" / "player_impact.csv"
TEST_JSON = ROOT / "artifacts" / "player_impact_test.json"
PLAYERS_CSV = ROOT / "data" / "players.csv"
DECAY = 0.3
# While a season is under way it says less, so earlier seasons count more. See part_season_test.
PART_SEASON_DECAY = 0.5
PART_SEASON_GAMES = 60
PRIOR_MINUTES = 600.0
# How much of the estimate comes from the version with defensive stats. All of it predicts the next
# season best (correlation 0.636, against 0.629 for half and 0.606 for none), but RAPTOR rewards steals heavily,
# and past half the ranking moves away from expert lists faster than the prediction improves.
DEFENSE_SHARE = 0.5
# Within that part, how much uses steals and deflections. Counting them half as much costs a little
# prediction (0.621 against 0.629) and moves the ranking closer to expert lists and fan judgement.
STEALS_SHARE = 0.5
TRIALS = [(a, k) for a in (0.0, 0.3, 0.5, 0.7) for k in (100.0, 300.0, 600.0)]


def low_minutes_level(est: pd.DataFrame) -> float:
    low = est[(est["mp"] < MIN_MINUTES) & (est["season"] <= LAST_TRAIN_SEASON)]
    return float(np.average(low["raptor_total"], weights=low["mp"]))


def weighted_impact(est: pd.DataFrame, level: float, decay: float, prior: float) -> pd.Series:
    """Impact after each player-season of ``est``, from that season and the two before."""
    total, minutes = est["mp"] * est["raptor_total"] + prior * level, est["mp"] + prior
    past = est.set_index(["nba_id", "season"])
    for lag in (1, 2):
        earlier = past.reindex(pd.MultiIndex.from_arrays([est["nba_id"], est["season"] - lag]))
        mp = earlier["mp"].fillna(0.0).to_numpy() * decay**lag
        total = total + mp * earlier["raptor_total"].fillna(0.0).to_numpy()
        minutes = minutes + mp
    return total / minutes


def _z(s: pd.Series) -> pd.Series:
    return (s - s.mean()) / s.std()


def _unit(s: pd.Series) -> pd.Series:
    return (s - s.min()) / (s.max() - s.min())


def old_score(pie: pd.DataFrame) -> pd.Series:
    """The performance score the app used before, minus points, scaled within each season."""
    mp = pie["games_played"] * pie["min_per_game"]
    adjusted = adjusted_pie(pie["pie"], mp)
    parts = {
        0.38: adjusted_net_rating(pie["net_rating"], mp),
        0.22: adjusted,
        0.18: (adjusted * pie["games_played"]).clip(lower=0.0),
    }
    return sum(w * p.groupby(pie["season"]).transform(_unit) for w, p in parts.items())


def _by_season(rows: pd.DataFrame, a: str, b: str) -> float:
    return float(np.mean([g[a].corr(g[b]) for _, g in rows.groupby("season")]))


def next_season_test(pie: pd.DataFrame, rating: pd.Series, raptor: pd.DataFrame, first: int, last: int) -> dict:
    """Average correlation, over predicted seasons ``first`` to ``last``, with what came next."""
    now = pie[["nba_id", "player_id", "season", "team", "mp"]].assign(score=_z_by_season(rating, pie["season"]))
    before = now[["nba_id", "season", "score", "mp"]].rename(columns={"mp": "mp_before"})
    before["season"] += 1

    players = now.drop(columns="score").merge(before, on=["nba_id", "season"])
    players = players.merge(raptor[["player_id", "season", "raptor_total", "mp_regular"]], on=["player_id", "season"])
    enough = (players["mp_before"] >= MIN_MINUTES) & (players["mp_regular"] >= MIN_MINUTES)
    players = players[enough & players["season"].between(first, last)]

    lineup = pie[["nba_id", "season", "team", "mp", "net_rating"]].merge(before, on=["nba_id", "season"], how="left")
    bench = now[now["mp"] < MIN_MINUTES].groupby("season")["score"].mean()
    lineup["score"] = lineup["score"].fillna((lineup["season"] - 1).map(bench))
    lineup = lineup[lineup["season"].between(first, last if last < LAST_VAL_SEASON + 1 else lineup["season"].max())]
    weights = lineup.groupby(["season", "team"])["mp"].sum()
    teams = pd.DataFrame(
        {
            c: (lineup[c] * lineup["mp"]).groupby([lineup["season"], lineup["team"]]).sum() / weights
            for c in ("score", "net_rating")
        }
    ).reset_index()
    return {
        "player_correlation": round(_by_season(players, "score", "raptor_total"), 3),
        "team_correlation": round(_by_season(teams, "score", "net_rating"), 3),
        "n_players": len(players),
        "n_teams": len(teams),
    }


def minutes_test(pie: pd.DataFrame, impact: pd.Series, raptor: pd.DataFrame, first: int, last: int) -> dict:
    """Does counting minutes per game help to rank next season's production?

    Production is real RAPTOR above a minimum-contract player times minutes per game. Figures are
    average rank correlations over the predicted seasons ``first`` to ``last``.
    """
    before = pie[["nba_id", "season", "mp"]].rename(columns={"mp": "mp_before"})
    before["impact"], before["with_minutes"] = impact, impact_for_minutes(impact, pie["min_per_game"])
    before["season"] += 1
    rows = pie[["nba_id", "player_id", "season", "min_per_game"]].merge(before, on=["nba_id", "season"])
    rows = rows.merge(raptor[["player_id", "season", "raptor_total", "mp_regular"]], on=["player_id", "season"])
    enough = (rows["mp_before"] >= MIN_MINUTES) & (rows["mp_regular"] >= MIN_MINUTES)
    rows = rows[enough & rows["season"].between(first, last)]
    made = (rows["raptor_total"] - MINIMUM_CONTRACT_IMPACT).clip(lower=0.0) * rows["min_per_game"]
    rows = rows.assign(production=made)
    ranks = rows.groupby("season")[["impact", "with_minutes", "production", "raptor_total"]].rank()
    ranks["season"] = rows["season"]
    return {
        "n_players": len(rows),
        **{
            c: {
                "production": round(_by_season(ranks, c, "production"), 3),
                "impact_rate": round(_by_season(ranks, c, "raptor_total"), 3),
            }
            for c in ("impact", "with_minutes")
        },
    }


def part_season_test(est: pd.DataFrame, mpg: pd.Series, level: float) -> dict:
    """How far past seasons should count when a regular has played only part of this one.

    No past files stop mid-season, so this uses regulars (27+ minutes a game) held to 500 to 1,300
    minutes, mostly by injury, after a season of 1,500 or more. The target is the estimated rating
    of their next season with 1,000 or more minutes. Few players qualify, so read it as a rough guide.
    """
    est = est.assign(mpg=mpg)
    past = est[["nba_id", "season", "mp"]].rename(columns={"mp": "past_mp"}).assign(season=lambda d: d["season"] + 1)
    after = est.loc[est["mp"] >= 1000, ["nba_id", "season", "raptor_total"]].rename(columns={"raptor_total": "next"})
    after["season"] -= 1
    ratings = {f"decay_{a}": weighted_impact(est, level, a, PRIOR_MINUTES) for a in (DECAY, PART_SEASON_DECAY, 0.7)}
    rows = est.assign(**ratings).merge(past, on=["nba_id", "season"]).merge(after, on=["nba_id", "season"])
    rows = rows[(rows["mpg"] >= 27) & rows["mp"].between(500, 1300) & (rows["past_mp"] >= 1500)]
    early = rows["season"] < LAST_VAL_SEASON
    return {
        name: {"n_players": len(g), **{c: round(float(g[c].corr(g["next"])), 3) for c in ratings}}
        for name, g in (("through_2015_16", rows[early]), ("since_2016_17", rows[~early]))
    }


def _z_by_season(rating: pd.Series, season: pd.Series) -> pd.Series:
    return rating.groupby(season).transform(_z)


def run_test(pie: pd.DataFrame, raptor: pd.DataFrame, ids: pd.DataFrame, chosen: dict, defense: pd.DataFrame) -> dict:
    """Pick the weights on 2013-14 to 2016-17, then compare once on 2017-18 onward."""
    est = estimated_history(pie, raptor, ids, chosen, LAST_TRAIN_SEASON, defense, DEFENSE_SHARE, STEALS_SHARE)
    est = est[["nba_id", "player_id", "season", "mp", "raptor_total"]]
    rows = est.merge(pie.drop(columns=["player_name"]), on=["nba_id", "season"], validate="one_to_one")
    level = low_minutes_level(rows)
    val, test = (LAST_TRAIN_SEASON + 1, LAST_VAL_SEASON), (LAST_VAL_SEASON + 1, int(raptor["season"].max()))
    trials = [
        {"decay": a, "prior_minutes": k, **next_season_test(rows, weighted_impact(rows, level, a, k), raptor, *val)}
        for a, k in TRIALS
    ]
    best = max(trials, key=lambda t: t["player_correlation"] + t["team_correlation"])
    impact = weighted_impact(rows, level, best["decay"], best["prior_minutes"])
    return {
        "note": " ".join(__doc__.split("\n\n")[2].split()),
        "validation_trials": trials,
        "chosen": {"decay": best["decay"], "prior_minutes": best["prior_minutes"]},
        "test": {
            "old_score_without_points": next_season_test(rows, old_score(rows), raptor, *test),
            "impact": next_season_test(rows, impact, raptor, *test),
        },
        "part_season": part_season_test(rows, rows["min_per_game"], level),
        "counting_minutes": {
            "validation": minutes_test(rows, impact, raptor, *val),
            "test": minutes_test(rows, impact, raptor, *test),
        },
    }


def main() -> None:
    pie, raptor, ids = load(), pd.read_csv(RAPTOR_CSV), pd.read_csv(IDS_CSV)
    chosen = json.loads(METRICS_JSON.read_text())["chosen"]
    defense = load_defense()
    result = run_test(pie, raptor, ids, chosen, defense)
    if result["chosen"] != {"decay": DECAY, "prior_minutes": PRIOR_MINUTES}:
        raise SystemExit(f"The test now prefers {result['chosen']}: update DECAY and PRIOR_MINUTES")

    pool = pd.read_csv(PLAYERS_CSV)
    season = int(json.loads((ROOT / "data" / "season.json").read_text())["stats_season"][:4]) + 1
    snapshot, fit_through = with_snapshot(pie, pool, season), int(raptor["season"].max())
    est = estimated_history(snapshot, raptor, ids, chosen, fit_through, defense, DEFENSE_SHARE, STEALS_SHARE)
    # Players yet to appear this season get a row with no minutes, so only their past counts.
    absent = absent_players(pool, PLAYERS_CSV)["player_id"]
    waiting = est[(est["season"] == season - 1) & est["nba_id"].isin(absent)].assign(season=season, mp=0.0)
    est = pd.concat([est, waiting], ignore_index=True)
    decay = PART_SEASON_DECAY if pool["games_played"].max() < PART_SEASON_GAMES else DECAY
    est["impact"] = weighted_impact(est, low_minutes_level(est), decay, PRIOR_MINUTES)
    out = est.loc[est["season"] == season, ["nba_id", "impact"]].rename(columns={"nba_id": "player_id"})
    out.sort_values("player_id").round(3).to_csv(IMPACT_CSV, index=False)
    TEST_JSON.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: result[k] for k in ("chosen", "test")}, indent=2))
    print(f"Wrote {len(out)} ratings to {IMPACT_CSV}")


if __name__ == "__main__":
    main()
