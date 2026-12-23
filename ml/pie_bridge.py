"""
Offline experiment: estimate RAPTOR from the NBA.com stats the app already has.

RAPTOR ends in 2021-22, so today's players have none. This learns the relation between PIE
and RAPTOR in the seasons that have both (1996-97 to 2021-22), so that a current player's
stats can be put on the RAPTOR scale and passed to ml/aging_model.py.

The split is by season, as in the aging model: fit on seasons to 2012-13, choose on 2013-14
to 2016-17, test once on 2017-18 to 2021-22.

Needs data/nba_com/ (python -m history.nba_pie). Then:
  python -m ml.pie_bridge
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

from history.nba_pie import join_raptor, load
from history.sources import IDS_CSV, RAPTOR_CSV, ROOT
from ml.aging_model import LAST_TRAIN_SEASON, LAST_VAL_SEASON, MIN_MINUTES, fit, score

METRICS_JSON = ROOT / "artifacts" / "pie_bridge_metrics.json"

# Every column here must exist in data/players.csv, or current players cannot be scored.
FEATURE_SETS = {
    "pie_only": ["pie"],
    "pie_and_ratings": ["pie", "off_rating", "def_rating", "ts_pct", "min_per_game"],
}
RATINGS = ["pie", "off_rating", "def_rating", "ts_pct"]


def relative_to_season(df: pd.DataFrame) -> pd.DataFrame:
    """Subtract each season's minutes-weighted average, since league scoring drifts."""
    out = df.copy()
    minutes = out["games_played"] * out["min_per_game"]
    total = minutes.groupby(out["season"]).transform("sum")
    for c in RATINGS:
        out[c] = out[c] - (out[c] * minutes).groupby(out["season"]).transform("sum") / total
    return out


def training_rows(pie: pd.DataFrame, raptor: pd.DataFrame, ids: pd.DataFrame) -> pd.DataFrame:
    rows = join_raptor(relative_to_season(pie), raptor, ids)
    rows = rows[rows["mp_regular"] >= MIN_MINUTES].copy()
    rows["target"], rows["target_mp"] = rows["raptor_total"], rows["mp_regular"]
    return rows


def run(rows: pd.DataFrame) -> dict:
    s = rows["season"]
    train, val = rows[s <= LAST_TRAIN_SEASON], rows[(s > LAST_TRAIN_SEASON) & (s <= LAST_VAL_SEASON)]
    test = rows[s > LAST_VAL_SEASON]
    trials = [
        {"features": f, "model": m, "val_mae": score(val, fit(m, train, cols).predict(val[cols]))["mae"]}
        for f, cols in FEATURE_SETS.items()
        for m in ("ridge", "boosting")
    ]
    best = min(trials, key=lambda t: t["val_mae"])
    cols, both = FEATURE_SETS[best["features"]], pd.concat([train, val])
    average = np.average(both["target"], weights=both["target_mp"])
    pie_line = fit("ridge", both, ["pie"]).predict(test[["pie"]])
    return {
        "target": "raptor_total, points per 100 possessions above average",
        "n_train": len(train),
        "n_val": len(val),
        "n_test": len(test),
        "chosen": best,
        "validation_trials": trials,
        "test": {
            "league_average": score(test, np.full(len(test), average)),
            "straight_line_on_pie": score(test, pie_line),
            "model": score(test, fit(best["model"], both, cols).predict(test[cols])),
        },
    }


def main() -> None:
    rows = training_rows(load(), pd.read_csv(RAPTOR_CSV), pd.read_csv(IDS_CSV))
    metrics = run(rows)
    METRICS_JSON.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
