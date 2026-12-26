"""
Do young players do more in the years ahead than their rating suggests?

Trade value looks forward, so it should rank players by what they go on to do. This scores each
player-season the way the app does, without the contract, and compares the scores with average
production over the next three seasons: estimated RAPTOR above a minimum-contract player, times
minutes. A player out of the league produces nothing.

``GROWTH_PER_YEAR`` in trade_logic.py adds impact for every year a player is under
``GROWTH_ENDS_AT``. Seasons to 2009-10 were for choosing and later ones for checking. The best
bonus on those was 0.4 to 0.5, but 0.3 is used, because real trades (backtest/values.py) came out
less even above it.

Needs data/nba_com/ (python -m history.nba_pie). Writes artifacts/growth_test.json:
  python -m ml.growth_test
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

from history.nba_defense import load as load_defense
from history.nba_pie import load
from history.sources import IDS_CSV, RAPTOR_CSV, ROOT
from ml.pie_bridge import METRICS_JSON, estimated_history
from ml.player_impact import DECAY, DEFENSE_SHARE, PRIOR_MINUTES, STEALS_SHARE, low_minutes_level, weighted_impact
from trade_logic import GROWTH_ENDS_AT, GROWTH_PER_YEAR, MAX_GROWTH_YEARS, VALUE_CURVE, age_multiplier
from value_stats import MINIMUM_CONTRACT_IMPACT, impact_for_minutes

OUT_JSON = ROOT / "artifacts" / "growth_test.json"
AHEAD = 3
LAST_CHOOSING_SEASON = 2010
MIN_MINUTES = 300
CHOICES = (0.0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8)


def add_future_production(rows: pd.DataFrame) -> pd.DataFrame:
    """Average yearly production over the next ``AHEAD`` seasons, as if every season had 82 games."""
    games = rows.groupby("season")["games_played"].transform("max")
    made = (rows["raptor_total"] - MINIMUM_CONTRACT_IMPACT).clip(lower=0.0) * rows["mp"] * 82 / games
    lookup = made.set_axis(pd.MultiIndex.from_frame(rows[["nba_id", "season"]]))
    later = [
        lookup.reindex(pd.MultiIndex.from_arrays([rows["nba_id"], rows["season"] + k])).fillna(0.0).to_numpy()
        for k in range(1, AHEAD + 1)
    ]
    return rows.assign(future=np.mean(later, axis=0))


def compare(rows: pd.DataFrame, growth: float) -> dict:
    """Average correlation per season between the app's aged talent and future production."""
    talent = impact_for_minutes(rows["impact"], rows["min_per_game"])
    lowest = talent.groupby(rows["season"]).transform("min")
    bonus = growth * (GROWTH_ENDS_AT - rows["age"]).clip(0.0, MAX_GROWTH_YEARS)
    score = (talent - lowest + bonus) * age_multiplier(rows["age"])
    seasons = rows.assign(score=score, curved=score**VALUE_CURVE).groupby("season")
    return {
        "rank_correlation": round(
            float(np.mean([g["score"].corr(g["future"], method="spearman") for _, g in seasons])), 3
        ),
        "curved_correlation": round(float(np.mean([g["curved"].corr(g["future"]) for _, g in seasons])), 3),
    }


def main() -> None:
    pie, raptor, ids = load(), pd.read_csv(RAPTOR_CSV), pd.read_csv(IDS_CSV)
    chosen = json.loads(METRICS_JSON.read_text())["chosen"]
    fit_through = int(raptor["season"].max())
    est = estimated_history(pie, raptor, ids, chosen, fit_through, load_defense(), DEFENSE_SHARE, STEALS_SHARE)
    est["impact"] = weighted_impact(est, low_minutes_level(est), DECAY, PRIOR_MINUTES)
    rows = est.merge(pie[["nba_id", "season", "games_played", "min_per_game"]], on=["nba_id", "season"])
    rows = add_future_production(rows)
    last = int(rows["season"].max()) - AHEAD
    rows = rows[(rows["season"] <= last) & (rows["mp"] >= MIN_MINUTES) & rows["age"].notna()]
    early = rows["season"] <= LAST_CHOOSING_SEASON
    result = {
        "note": "Correlation of value before contract with production over the next three seasons",
        "used": {"growth_per_year": GROWTH_PER_YEAR, "ends_at": GROWTH_ENDS_AT},
        "n_choosing": int(early.sum()),
        "n_checking": int((~early).sum()),
        "choosing": {str(c): compare(rows[early], c) for c in CHOICES},
        "checking": {str(c): compare(rows[~early], c) for c in CHOICES},
    }
    OUT_JSON.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
