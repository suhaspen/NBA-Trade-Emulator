"""
Offline experiment: forecast a player's RAPTOR 1, 2 and 3 seasons ahead.

Unlike ml/train_predict_pie.py, which fits within one season, this trains on older seasons
and is scored on later ones it never saw:

  - train: target seasons up to 2012-13
  - validation (picks the model and settings): 2013-14 to 2016-17
  - test (scored once): 2017-18 to 2021-22

Each season's rating is pulled toward a low-minutes average before use, because a rating
over few minutes is mostly noise. The model is compared with two baselines: "same as this
season", and a straight-line fit on the weighted average of the last three seasons, tuned
the same way as the model so that it is a fair opponent.

It also gives the chance that a player still gets regular minutes, since a rating forecast
assumes that he does. RAPTOR ends in 2021-22, so forecasts for today's players start from estimated ratings: see ml/pie_bridge.py and ml/forecast_current.py.

Run from the repo root (after python -m history.sources):
  python -m ml.aging_model
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from history.sources import BIRTHS_CSV, RAPTOR_CSV, ROOT

METRICS_JSON = ROOT / "artifacts" / "aging_metrics.json"
CURVE_CSV = ROOT / "data" / "history" / "aging_curve.csv"

HORIZONS = (1, 2, 3)
MIN_MINUTES = 500
LAST_TRAIN_SEASON = 2013
LAST_VAL_SEASON = 2017
RECENCY_WEIGHTS = (5.0, 4.0, 3.0)  # this season, last season, the one before
PRIOR_MINUTES_GRID = (250, 500, 1000, 2000)
PLACE_PRIOR_MINUTES = 1000
SEED = 42

BASE_FEATURES = ["r0", "weighted3", "offense0", "defense0", "log_mp0", "log_mp3", "seasons_played"]
AGE_FEATURES = ["age", "age_over_30", "age_under_24"]


def season_age(birth_date: pd.Series, season: pd.Series) -> pd.Series:
    """Age in years on 1 February of the year the season ends in."""
    midpoint = pd.to_datetime(season.astype(str) + "-02-01")
    return (midpoint - pd.to_datetime(birth_date, errors="coerce")).dt.days / 365.25


def load_history(raptor_csv: Path = RAPTOR_CSV, births_csv: Path = BIRTHS_CSV) -> pd.DataFrame:
    df = pd.read_csv(raptor_csv)
    births = pd.read_csv(births_csv)[["player_id", "birth_date"]]
    df = df.merge(births, on="player_id", how="left", validate="many_to_one")
    df["age"] = season_age(df["birth_date"], df["season"])
    # Not career length for players who started before 1976-77: see DATA_GAPS.md.
    df = df.sort_values(["player_id", "season"])
    df["seasons_played"] = df.groupby("player_id").cumcount() + 1
    return df.reset_index(drop=True)


def low_minutes_average(history: pd.DataFrame) -> dict[str, float]:
    """Typical ratings of players under MIN_MINUTES, from training seasons only."""
    low = history[(history["mp"] < MIN_MINUTES) & (history["season"] <= LAST_TRAIN_SEASON)]
    return {
        c: float(np.average(low[c], weights=low["mp"]))
        for c in ("raptor_total", "raptor_offense", "raptor_defense")
    }


def build_features(
    history: pd.DataFrame, prior: dict[str, float], prior_minutes: float, min_minutes: float = MIN_MINUTES
) -> pd.DataFrame:
    """One row per player-season with ``min_minutes`` or more, using that season and earlier."""
    lookup = history.set_index(["player_id", "season"])
    out = history[history["mp"] >= min_minutes].copy()

    def earlier(col: str, lag: int) -> np.ndarray:
        idx = pd.MultiIndex.from_arrays([out["player_id"], out["season"] - lag])
        return lookup[col].reindex(idx).to_numpy()

    def shrunk(col: str) -> np.ndarray:
        return (out["mp"] * out[col] + prior_minutes * prior[col]) / (out["mp"] + prior_minutes)

    out["r0"] = shrunk("raptor_total")
    out["offense0"] = shrunk("raptor_offense")
    out["defense0"] = shrunk("raptor_defense")

    num = np.full(len(out), prior_minutes * prior["raptor_total"])
    den = np.full(len(out), float(prior_minutes))
    minutes3 = np.zeros(len(out))
    for lag, w in enumerate(RECENCY_WEIGHTS):
        w = w / RECENCY_WEIGHTS[0]
        mp = np.nan_to_num(earlier("mp", lag))
        num += w * mp * np.nan_to_num(earlier("raptor_total", lag))
        den += w * mp
        minutes3 += mp
    out["weighted3"] = num / den
    out["log_mp0"] = np.log(out["mp"])
    out["log_mp3"] = np.log(minutes3)
    out["age_over_30"] = (out["age"] - 30).clip(lower=0)
    out["age_under_24"] = (24 - out["age"]).clip(lower=0)
    return out


def add_target(features: pd.DataFrame, history: pd.DataFrame, horizon: int) -> pd.DataFrame:
    """Attach the rating and minutes ``horizon`` seasons later; blank if he did not play."""
    later = history[["player_id", "season", "raptor_total", "mp"]].copy()
    later["season"] -= horizon
    later = later.rename(columns={"raptor_total": "target", "mp": "target_mp"})
    out = features.merge(later, on=["player_id", "season"], how="left", validate="one_to_one")
    out["target_season"] = out["season"] + horizon
    return out


def split(rows: pd.DataFrame) -> dict[str, pd.DataFrame]:
    """Split on the season being predicted, so no training answer comes from a later era."""
    s = rows["target_season"]
    return {
        "train": rows[s <= LAST_TRAIN_SEASON],
        "val": rows[(s > LAST_TRAIN_SEASON) & (s <= LAST_VAL_SEASON)],
        "test": rows[s > LAST_VAL_SEASON],
    }


def make_model(name: str):
    if name == "ridge":
        return make_pipeline(StandardScaler(), Ridge(alpha=10.0))
    return HistGradientBoostingRegressor(
        max_iter=150, learning_rate=0.05, max_leaf_nodes=12, min_samples_leaf=60, random_state=SEED
    )


def fit(name: str, rows: pd.DataFrame, cols: list[str]):
    model = make_model(name)
    key = "ridge__sample_weight" if name == "ridge" else "sample_weight"
    model.fit(rows[cols], rows["target"], **{key: rows["target_mp"]})
    return model


def score(rows: pd.DataFrame, pred: np.ndarray) -> dict[str, float]:
    """Errors in RAPTOR points, weighted by the minutes played in the target season."""
    y, w = rows["target"].to_numpy(), rows["target_mp"].to_numpy()
    err = np.asarray(pred) - y
    mean = np.average(y, weights=w)
    return {
        "mae": round(float(np.average(np.abs(err), weights=w)), 4),
        "bias": round(float(np.average(err, weights=w)), 4),
        "r2": round(float(1 - np.sum(w * err**2) / np.sum(w * (y - mean) ** 2)), 4),
    }


def run_horizon(
    history: pd.DataFrame,
    prior: dict[str, float],
    horizon: int,
    inputs: pd.DataFrame | None = None,
    min_minutes: float = MIN_MINUTES,
) -> dict:
    """Fit and test one horizon. ``inputs`` replaces the ratings the model sees, never the
    ratings it is scored against."""
    inputs = history if inputs is None else inputs

    def usable(prior_minutes: float) -> dict[str, pd.DataFrame]:
        rows = add_target(build_features(inputs, prior, prior_minutes, min_minutes), history, horizon)
        # Same rows for every model, so a row without an age is left out of all of them.
        rows = rows[(rows["target_mp"] >= MIN_MINUTES) & rows["age"].notna()]
        return split(rows)

    cols = {"with_age": BASE_FEATURES + AGE_FEATURES, "without_age": BASE_FEATURES}
    trials = []
    for k in PRIOR_MINUTES_GRID:
        parts = usable(k)
        for name in ("ridge", "boosting"):
            pred = fit(name, parts["train"], cols["with_age"]).predict(parts["val"][cols["with_age"]])
            trials.append({"model": name, "prior_minutes": k, "val_mae": score(parts["val"], pred)["mae"]})
    best = min(trials, key=lambda t: t["val_mae"])

    def baseline_mae(k: float) -> float:
        parts = usable(k)
        pred = fit("ridge", parts["train"], ["weighted3"]).predict(parts["val"][["weighted3"]])
        return score(parts["val"], pred)["mae"]

    baseline_k = min(PRIOR_MINUTES_GRID, key=baseline_mae)
    base = usable(baseline_k)
    baseline = fit("ridge", pd.concat([base["train"], base["val"]]), ["weighted3"])

    parts = usable(best["prior_minutes"])
    fit_rows, test = pd.concat([parts["train"], parts["val"]]), parts["test"]
    preds = {
        "same_as_this_season": test["raptor_total"].to_numpy(),
        "three_season_average": baseline.predict(base["test"][["weighted3"]]),
        "model_without_age": fit(best["model"], fit_rows, cols["without_age"]).predict(test[cols["without_age"]]),
        "model": fit(best["model"], fit_rows, cols["with_age"]).predict(test[cols["with_age"]]),
    }

    # The gain over the stronger baseline, with a 95% interval from resampling players.
    y, w = test["target"].to_numpy(), test["target_mp"].to_numpy()
    gain = np.abs(preds["three_season_average"] - y) - np.abs(preds["model"] - y)
    per_player = pd.DataFrame({"p": test["player_id"], "g": gain * w, "w": w}).groupby("p").sum().to_numpy()
    rng = np.random.default_rng(SEED)
    draws = per_player[rng.integers(0, len(per_player), (2000, len(per_player)))].sum(axis=1)
    low, high = np.percentile(draws[:, 0] / draws[:, 1], [2.5, 97.5])

    by_age = {}
    for label, lo, hi in (("under_24", 0, 24), ("24_to_29", 24, 30), ("30_and_over", 30, 99)):
        mask = ((test["age"] >= lo) & (test["age"] < hi)).to_numpy()
        by_age[label] = {"n": int(mask.sum()), **score(test[mask], preds["model"][mask])}

    return {
        "horizon_seasons": horizon,
        "n_train": len(parts["train"]),
        "n_val": len(parts["val"]),
        "n_test": len(test),
        "chosen": best,
        "baseline_prior_minutes": baseline_k,
        "validation_trials": trials,
        "test": {name: score(test, p) for name, p in preds.items()},
        "mae_gain_over_three_season_average": {
            "mean": round(float(np.average(gain, weights=w)), 4),
            "ci95": [round(float(low), 4), round(float(high), 4)],
        },
        "test_by_age": by_age,
    }


def place_rows(features: pd.DataFrame, history: pd.DataFrame, horizon: int) -> pd.DataFrame:
    """Every player, with 1 if he played MIN_MINUTES ``horizon`` seasons later and 0 if not."""
    rows = add_target(features, history, horizon)
    rows = rows[(rows["target_season"] <= history["season"].max()) & rows["age"].notna()].copy()
    rows["kept_place"] = (rows["target_mp"].fillna(0) >= MIN_MINUTES).astype(int)
    return rows


def fit_place(rows: pd.DataFrame):
    """Chance that a player still gets MIN_MINUTES: the forecasts assume that he does."""
    model = make_pipeline(StandardScaler(), LogisticRegression(max_iter=1000))
    return model.fit(rows[BASE_FEATURES + AGE_FEATURES], rows["kept_place"])


def score_place(features: pd.DataFrame, history: pd.DataFrame, horizon: int) -> dict:
    parts = split(place_rows(features, history, horizon))
    known, test = pd.concat([parts["train"], parts["val"]]), parts["test"]
    chance = fit_place(known).predict_proba(test[BASE_FEATURES + AGE_FEATURES])[:, 1]
    y = test["kept_place"].to_numpy()
    bands = pd.cut(chance, [0, 0.4, 0.6, 0.8, 0.9, 1.0])
    table = pd.DataFrame({"band": bands, "said": chance, "happened": y}).groupby("band", observed=True)
    return {
        "horizon_seasons": horizon,
        "n_test": len(test),
        "auc": round(float(roc_auc_score(y, chance)), 3),
        "brier": round(float(np.mean((chance - y) ** 2)), 4),
        "brier_same_chance_for_all": round(float(np.mean((known["kept_place"].mean() - y) ** 2)), 4),
        "calibration": [
            {"n": len(g), "said": round(float(g["said"].mean()), 2), "happened": round(float(g["happened"].mean()), 2)}
            for _, g in table
        ],
    }


def aging_curve(history: pd.DataFrame, prior: dict[str, float]) -> pd.DataFrame:
    """Average one-season change in rating by age, for players with enough minutes in both.

    Only players who kept their place are counted, so decline at older ages is understated.
    """
    rows = add_target(build_features(history, prior, 0.0), history, 1)
    rows = rows[(rows["target_mp"] >= MIN_MINUTES) & rows["age"].notna()].copy()
    rows["age"] = rows["age"].astype(int)
    rows["change"] = rows["target"] - rows["raptor_total"]
    rows["w"] = 2 / (1 / rows["mp"] + 1 / rows["target_mp"])
    out = []
    for age, g in rows.groupby("age"):
        if len(g) < 30:
            continue
        mean = np.average(g["change"], weights=g["w"])
        var = np.average((g["change"] - mean) ** 2, weights=g["w"])
        n_eff = g["w"].sum() ** 2 / (g["w"] ** 2).sum()
        out.append(
            {
                "age": age,
                "players": len(g),
                "average_change": round(float(mean), 3),
                "standard_error": round(float(np.sqrt(var / n_eff)), 3),
            }
        )
    return pd.DataFrame(out)


def run(history: pd.DataFrame) -> tuple[dict, pd.DataFrame]:
    prior = low_minutes_average(history)
    payload = {
        "target": "raptor_total, points per 100 possessions above average",
        "min_minutes": MIN_MINUTES,
        "split_by_target_season": {
            "train": f"to {LAST_TRAIN_SEASON}",
            "validation": f"{LAST_TRAIN_SEASON + 1} to {LAST_VAL_SEASON}",
            "test": f"{LAST_VAL_SEASON + 1} to {int(history['season'].max())}",
        },
        "low_minutes_average": {k: round(v, 3) for k, v in prior.items()},
        "horizons": [run_horizon(history, prior, h) for h in HORIZONS],
        "keeps_500_minutes": [
            score_place(build_features(history, prior, PLACE_PRIOR_MINUTES), history, h) for h in HORIZONS
        ],
        "note": (
            "Players who fell below the minutes cutoff or left the league have no rating to score, "
            "so the errors describe players who kept playing; keeps_500_minutes covers the rest."
        ),
    }
    return payload, aging_curve(history, prior)


def main() -> None:
    ap = argparse.ArgumentParser(description="Forecast RAPTOR and measure it on later seasons")
    ap.add_argument("--raptor", type=Path, default=RAPTOR_CSV)
    ap.add_argument("--births", type=Path, default=BIRTHS_CSV)
    ap.add_argument("--out-metrics", type=Path, default=METRICS_JSON)
    ap.add_argument("--out-curve", type=Path, default=CURVE_CSV)
    args = ap.parse_args()
    payload, curve = run(load_history(args.raptor, args.births))
    args.out_metrics.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    curve.to_csv(args.out_curve, index=False)
    for h in payload["horizons"]:
        print(f"{h['horizon_seasons']} season(s) ahead, {h['n_test']} test rows, {h['chosen']}")
        for name, m in h["test"].items():
            print(f"  {name:>24}  MAE {m['mae']:.3f}  bias {m['bias']:+.3f}  R2 {m['r2']:.3f}")
        print(f"  gain over three-season average: {h['mae_gain_over_three_season_average']}")
    print(curve.to_string(index=False))


if __name__ == "__main__":
    main()
