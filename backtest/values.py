"""
Do trade values come out even on real trades?

Teams that agree a trade each think it is fair, so over many trades the two sides should score
about the same. This values both sides of the two-team trades in trades.json, with the picks in
trade_picks.json, using the app's own scoring and the stats known around the trade date.

The figure reported is the average gap between the two sides divided by the average gap between
sides picked at random: 0 is perfectly even and 1 is no better than chance. The square-root
version stops a few star trades from deciding the result.

VALUE_CURVE and PICK_SCALE were chosen on these same trades. The cross-validated figure picks
them on four fifths of the trades and scores the rest, so it is the fairer one to quote.

Needs data/nba_com/ (python -m history.nba_pie). Writes artifacts/real_trade_values.json:
  python -m backtest.values
"""

from __future__ import annotations

import io
import json
import subprocess

import numpy as np
import pandas as pd

import picks
import trade_logic
from history.nba_defense import load as load_defense
from history.nba_pie import load
from history.sources import IDS_CSV, RAPTOR_CSV, ROOT
from ml.forecast_current import with_snapshot
from ml.pie_bridge import METRICS_JSON, estimated_history
from ml.player_impact import DECAY, DEFENSE_SHARE, PART_SEASON_DECAY, PRIOR_MINUTES, STEALS_SHARE, low_minutes_level, weighted_impact
from salary_data import normalize_name, split_suffix

OUT_JSON = ROOT / "artifacts" / "real_trade_values.json"
CONTRACT = ["player_id", "player_name", "salary_2023_24", "contract_years_remaining"]
CURVE_CHOICES = (1.0, 1.5, 2.0, 2.5, 3.0)
PICK_CHOICES = (0.15, 0.25, 0.35, 0.5, 0.75, 1.0)
FOLDS, REPEATS = 5, 40


def _key(name: str) -> str:
    return split_suffix(normalize_name(name))[0]


def stats_season(trade: dict) -> int:
    """The season whose stats describe a player at the trade: last season until December."""
    started = trade["date"] >= f"{trade['league_year'] - 1}-12"
    return trade["league_year"] if started else trade["league_year"] - 1


def scored_pool(contracts: pd.DataFrame, stats: pd.DataFrame, curve: float) -> pd.Series:
    """Every player's trade value with the given curve, by name."""
    df = contracts.merge(stats.drop(columns="player_name"), on="player_id").assign(ast=0.0, reb=0.0)
    ratings, app_ratings = df["impact"], trade_logic._impact_by_player
    trade_logic._impact_by_player, base = lambda d: ratings, trade_logic.VALUE_CURVE
    trade_logic.VALUE_CURVE = curve
    try:
        out = trade_logic.enrich_player_pool(df)
    finally:
        trade_logic._impact_by_player, trade_logic.VALUE_CURVE = app_ratings, base
    return out.assign(key=out["player_name"].map(_key)).drop_duplicates("key").set_index("key")["trade_value_score"]


def scoring(first: pd.DataFrame, now: pd.DataFrame) -> pd.DataFrame:
    """Points per minute by player and season. 2024-25 has none on file, so it borrows 2025-26's."""
    rates = [
        df[["player_id"]].assign(per_minute=df["pts"] / df["min_per_game"].clip(lower=1.0), season=season)
        for season, df in ((2025, first), (2026, first), (2027, now))
    ]
    return pd.concat(rates).drop_duplicates(["player_id", "season"])


def pick_value(pick: dict, next_draft: int) -> float:
    """The app's value for a pick before PICK_SCALE. Swaps and protected seconds are near zero."""
    if pick["round"] == 1:
        value = 6.0 if pick.get("swap") else 16.0 if pick.get("protected") else picks._first_value(pick["year"])
    else:
        value = 0.5 if pick.get("swap") or pick.get("protected") else picks._LATER_SECOND_VALUE
    return value * picks.PICK_FUTURE_DECAY ** (pick["year"] - next_draft)


def unevenness(sides: np.ndarray) -> float:
    """Average gap between the two sides, over the average gap between random sides."""
    every = sides.ravel()
    random_gap = np.abs(every[:, None] - every[None]).sum() / (len(every) * (len(every) - 1))
    return float(np.abs(sides[:, 0] - sides[:, 1]).mean() / random_gap)


def both_scales(sides: np.ndarray) -> np.ndarray:
    return np.array([unevenness(sides), unevenness(np.sqrt(sides))])


def _git_csv(commit: str) -> pd.DataFrame:
    text = subprocess.check_output(["git", "show", f"{commit}:data/players.csv"], text=True, cwd=ROOT)
    return pd.read_csv(io.StringIO(text))


def main() -> None:
    data = json.loads((ROOT / "backtest" / "trades.json").read_text())
    trades = [t for t in data["trades"] if len(t["teams"]) == 2]
    moved_picks = json.loads((ROOT / "backtest" / "trade_picks.json").read_text())["picks"]

    raptor, ids = pd.read_csv(RAPTOR_CSV), pd.read_csv(IDS_CSV)
    now = pd.read_csv(ROOT / "data" / "players.csv")
    pie = with_snapshot(load(), now, max(t["league_year"] for t in trades))
    est = estimated_history(
        pie,
        raptor,
        ids,
        json.loads(METRICS_JSON.read_text())["chosen"],
        int(raptor["season"].max()),
        load_defense(),
        DEFENSE_SHARE,
        STEALS_SHARE,
    )
    level = low_minutes_level(est)
    in_progress = weighted_impact(est, level, PART_SEASON_DECAY, PRIOR_MINUTES)
    est["impact"] = weighted_impact(est, level, DECAY, PRIOR_MINUTES).where(est["season"] < est["season"].max(), in_progress)
    stats = pie.merge(est[["nba_id", "season", "impact"]], on=["nba_id", "season"]).rename(
        columns={"nba_id": "player_id"}
    )

    first = _git_csv(data["player_data"]["2026"])
    stats = stats.merge(scoring(first, now), on=["player_id", "season"], how="left")
    league = stats.groupby("season")["per_minute"].transform("median")
    stats["pts"] = stats["per_minute"].fillna(league) * stats["min_per_game"]
    absent = pd.read_csv(ROOT / "data" / "absent_players.csv")
    second = pd.concat([now[CONTRACT], absent[CONTRACT]]).drop_duplicates("player_id")
    # Players without a 2026-27 contract still need a score; an unknown salary counts as a fair one.
    gone = first.loc[~first["player_id"].isin(second["player_id"]), ["player_id", "player_name"]]
    contracts = {2026: first[CONTRACT], 2027: pd.concat([second, gone], ignore_index=True)}

    seasons = {(t["league_year"], stats_season(t)) for t in trades}
    pools = {
        (ly, s, c): scored_pool(contracts[ly], stats[stats["season"] == s], c)
        for ly, s in seasons
        for c in CURVE_CHOICES
    }
    players, picked = [], []
    for i, t in enumerate(trades):
        season = (t["league_year"], stats_season(t))
        players += [(i, t["teams"].index(m["to"]), season, _key(m["player"])) for m in t["moves"]]
        next_draft = int(t["date"][:4]) + (t["date"][5:] > "06-24")
        for team, got in moved_picks.get(t["id"], {}).items():
            picked += [(i, t["teams"].index(team), pick_value(p, next_draft)) for p in got]
    unknown = {key for _, _, (ly, s), key in players if key not in pools[(ly, s, 1.0)]}

    def sides(curve: float, pick_scale: float) -> np.ndarray:
        out = np.zeros((len(trades), 2))
        for i, side, (ly, s), key in players:
            out[i, side] += pools[(ly, s, curve)].get(key, 0.0)
        for i, side, value in picked:
            out[i, side] += value * pick_scale
        return out

    chosen = (trade_logic.VALUE_CURVE, picks.PICK_SCALE)
    options = {(b, s): sides(b, s) for b in CURVE_CHOICES for s in PICK_CHOICES}
    rng = np.random.default_rng(0)
    held_out, unchanged = [], []
    for _ in range(REPEATS):
        fold = rng.permutation(len(trades)) % FOLDS
        for k in range(FOLDS):
            best = min(options, key=lambda o: both_scales(options[o][fold != k]).sum())
            held_out.append(both_scales(options[best][fold == k]))
            unchanged.append(both_scales(options[(1.0, 1.0)][fold == k]))

    def report(pair: np.ndarray) -> dict:
        return {"plain": round(float(pair[0]), 3), "square_root": round(float(pair[1]), 3)}

    result = {
        "note": "Gap between the two sides of real trades: 0 is even, 1 is no better than random sides",
        "n_trades": len(trades),
        "players_without_stats": len(unknown),
        "chosen": {"value_curve": chosen[0], "pick_scale": chosen[1]},
        "all_trades": {
            "straight_line_full_picks": report(both_scales(options[(1.0, 1.0)])),
            "chosen": report(both_scales(options[chosen])),
        },
        "cross_validated": {
            "straight_line_full_picks": report(np.mean(unchanged, axis=0)),
            "chosen": report(np.mean(held_out, axis=0)),
        },
        "best_on_all_trades": min(options, key=lambda o: both_scales(options[o]).sum()),
    }
    OUT_JSON.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))
    table = pd.DataFrame(options[chosen], index=[t["id"] for t in trades], columns=["first", "second"])
    print(table.assign(gap=table["first"] - table["second"]).round(1).to_string())


if __name__ == "__main__":
    main()
