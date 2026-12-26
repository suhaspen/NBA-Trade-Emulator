"""
Offline training: predict PIE from box/minutes/salary features (PIE not in X).

PIE is NBA.com's Player Impact Estimate, stored as a fraction. Only players with at least
MIN_TRAINING_MINUTES are used to fit and score the models, because PIE over a handful of
minutes is mostly noise. Every player still gets a score: predictions are pulled toward
replacement level by minutes played (see value_stats.py).

Outputs:
  - data/ml_player_scores.csv — player_id, ml_pie_predicted, ml_value_score
  - artifacts/ml_metrics.json — split sizes, Ridge + RF val/test metrics, chosen model,
    naive baselines on the same test set, 5-fold CV spread, standardized Ridge coefficients
  - artifacts/ml_pie_model.joblib — fitted sklearn Pipeline (optional load for re-inference)

Run from repo root:
  python -m ml.train_predict_pie
  python -m ml.train_predict_pie --input data/players.csv --seed 42
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.dummy import DummyRegressor
from sklearn.ensemble import RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.inspection import permutation_importance
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import cross_val_score, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from value_stats import absent_players, adjusted_pie, total_minutes

# Features leave out net/offensive/defensive rating, so the model sees box stats only.
TARGET_COL = "pie"
MIN_TRAINING_MINUTES = 500
FEATURE_COLS = [
    "age",
    "pts",
    "ast",
    "reb",
    "stl",
    "blk",
    "ts_pct",
    "games_played",
    "min_per_game",
    "salary_mm",
    "contract_years_remaining",
]

RANDOM_STATE = 42

# Naive reference point for the one-feature baseline: minutes is the strongest single
# driver of playing-time-related value, so beating it is the bar the real model must clear.
BASELINE_FEATURE = "min_per_game"
CV_FOLDS = 5
PERMUTATION_REPEATS = 10


def _prepare_frame(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy()
    # A blank salary means unknown, not free: leave it (and the contract length) missing so
    # the pipeline's median imputer handles it.
    for c in ("salary_2023_24", "contract_years_remaining"):
        if c not in out.columns:
            out[c] = np.nan
        out[c] = pd.to_numeric(out[c], errors="coerce")
    out["salary_mm"] = out["salary_2023_24"] / 1_000_000.0
    out.loc[out["salary_mm"].isna(), "contract_years_remaining"] = np.nan
    for c in FEATURE_COLS:
        if c not in out.columns:
            out[c] = 0.0
        else:
            out[c] = pd.to_numeric(out[c], errors="coerce")
    out[TARGET_COL] = pd.to_numeric(out[TARGET_COL], errors="coerce")
    out = out.dropna(subset=[TARGET_COL])
    return out


def _make_ridge() -> Pipeline:
    return Pipeline(
        steps=[
            ("imputer", SimpleImputer(strategy="median", keep_empty_features=True)),
            ("scaler", StandardScaler()),
            ("model", Ridge(alpha=2.0)),
        ]
    )


def _make_rf() -> Pipeline:
    return Pipeline(
        steps=[
            ("imputer", SimpleImputer(strategy="median", keep_empty_features=True)),
            (
                "model",
                RandomForestRegressor(
                    n_estimators=200,
                    max_depth=8,
                    min_samples_leaf=3,
                    random_state=RANDOM_STATE,
                    n_jobs=-1,
                ),
            ),
        ]
    )


def _make_mean_baseline() -> Pipeline:
    """Predict the training-set mean PIE regardless of input."""
    return Pipeline(
        steps=[
            ("imputer", SimpleImputer(strategy="median", keep_empty_features=True)),
            ("model", DummyRegressor(strategy="mean")),
        ]
    )


def _make_single_feature_ridge() -> Pipeline:
    """Same Ridge recipe as the real model, restricted to one feature upstream."""
    return _make_ridge()


def _make_model(name: str) -> Pipeline:
    """Fresh unfitted pipeline by name — used for CV so no fitted state leaks in."""
    return _make_rf() if name == "random_forest" else _make_ridge()


def _ridge_coefficients(ridge_pipeline: Pipeline) -> list[dict]:
    """
    Standardized Ridge coefficients, largest absolute effect first.

    StandardScaler runs upstream, so magnitudes are directly comparable across features:
    each is the change in predicted PIE per 1 SD of that feature.
    """
    coefs = np.asarray(ridge_pipeline.named_steps["model"].coef_, dtype=float).ravel()
    rows = [
        {"feature": name, "coefficient": float(c), "abs_coefficient": float(abs(c))}
        for name, c in zip(FEATURE_COLS, coefs)
    ]
    rows.sort(key=lambda r: -r["abs_coefficient"])
    return rows


def _permutation_importance(
    fitted: Pipeline,
    X_eval: pd.DataFrame,
    y_eval: np.ndarray,
    seed: int,
) -> list[dict]:
    """
    Model-agnostic feature importance on held-out data, largest effect first.

    Scored with neg-MAE, so each value is the MAE increase (in PIE) caused by
    shuffling that column. Unlike raw Ridge coefficients this is robust to the
    heavy collinearity among the box-score features, and it applies to whichever
    model was selected.
    """
    result = permutation_importance(
        fitted,
        X_eval,
        y_eval,
        n_repeats=PERMUTATION_REPEATS,
        random_state=seed,
        scoring="neg_mean_absolute_error",
    )
    rows = [
        {
            "feature": name,
            "mae_increase_mean": float(mean),
            "mae_increase_std": float(std),
        }
        for name, mean, std in zip(
            FEATURE_COLS, result.importances_mean, result.importances_std
        )
    ]
    rows.sort(key=lambda r: -r["mae_increase_mean"])
    return rows


def _metrics_dict(y_true: np.ndarray, y_pred: np.ndarray) -> dict:
    return {
        "mae": float(mean_absolute_error(y_true, y_pred)),
        "rmse": float(mean_squared_error(y_true, y_pred) ** 0.5),
        "r2": float(r2_score(y_true, y_pred)),
    }


def train_and_export(
    input_csv: Path,
    out_scores_csv: Path,
    out_metrics_json: Path,
    out_model_joblib: Path,
    seed: int = RANDOM_STATE,
) -> dict:
    raw = pd.read_csv(input_csv)
    if "player_id" not in raw.columns:
        raise ValueError("CSV must include player_id")
    everyone = _prepare_frame(raw)
    minutes = total_minutes(everyone)
    df = everyone[minutes >= MIN_TRAINING_MINUTES]
    if len(df) < 30:
        raise ValueError(
            f"Need at least 30 rows with {TARGET_COL} and {MIN_TRAINING_MINUTES}+ minutes; got {len(df)}"
        )

    X = df[FEATURE_COLS]
    y = df[TARGET_COL].values
    ids = everyone["player_id"].astype(int)

    X_train, X_temp, y_train, y_temp = train_test_split(
        X, y, test_size=0.4, random_state=seed
    )
    X_val, X_test, y_val, y_test = train_test_split(
        X_temp, y_temp, test_size=0.5, random_state=seed
    )

    ridge = _make_ridge()
    rf = _make_rf()
    ridge.fit(X_train, y_train)
    rf.fit(X_train, y_train)

    ridge_val = _metrics_dict(y_val, ridge.predict(X_val))
    rf_val = _metrics_dict(y_val, rf.predict(X_val))
    ridge_test = _metrics_dict(y_test, ridge.predict(X_test))
    rf_test = _metrics_dict(y_test, rf.predict(X_test))

    # Baselines: fit on train only and scored on the same locked test set as the real
    # models, so the comparison is apples-to-apples.
    mean_baseline = _make_mean_baseline()
    mean_baseline.fit(X_train, y_train)
    mean_test = _metrics_dict(y_test, mean_baseline.predict(X_test))

    X_train_1f = X_train[[BASELINE_FEATURE]]
    X_test_1f = X_test[[BASELINE_FEATURE]]
    single_baseline = _make_single_feature_ridge()
    single_baseline.fit(X_train_1f, y_train)
    single_test = _metrics_dict(y_test, single_baseline.predict(X_test_1f))

    use_rf = rf_val["mae"] <= ridge_val["mae"]
    best_name = "random_forest" if use_rf else "ridge"
    best = rf if use_rf else ridge
    best_test = rf_test if use_rf else ridge_test

    # How much the selected model actually buys over predicting the mean.
    mae_reduction_pct = (
        100.0 * (mean_test["mae"] - best_test["mae"]) / mean_test["mae"]
        if mean_test["mae"] > 1e-12
        else 0.0
    )

    # 5-fold CV on the training split only — a fresh pipeline so no fitted state leaks in.
    cv_scores = -cross_val_score(
        _make_model(best_name),
        X_train,
        y_train,
        cv=CV_FOLDS,
        scoring="neg_mean_absolute_error",
    )

    # Refit on train+val for deployment predictions; test metrics already locked above.
    X_tv = pd.concat([X_train, X_val], axis=0)
    y_tv = np.concatenate([y_train, y_val])
    best.fit(X_tv, y_tv)

    # Ridge is the same object as ``best`` when it wins selection, so this reads the
    # deployed coefficients; otherwise it stays at the train-only fit.
    ridge_coefficients = _ridge_coefficients(ridge)
    ridge_coef_scope = "train+val, the deployed model" if not use_rf else "train only; Ridge was not selected"

    # Permutation importance for the deployed model, measured on the test split it
    # never saw. Does not refit, so the locked test metrics above are unaffected.
    perm_importance = _permutation_importance(best, X_test, y_test, seed)

    raw_pred = pd.Series(best.predict(everyone[FEATURE_COLS]), index=everyone.index)
    pred_all = adjusted_pie(raw_pred, minutes).to_numpy()
    lo, hi = float(np.min(pred_all)), float(np.max(pred_all))
    span = hi - lo if hi - lo > 1e-9 else 1.0
    ml_value = 100.0 * (pred_all - lo) / span

    out_scores_csv.parent.mkdir(parents=True, exist_ok=True)
    scores_df = pd.DataFrame(
        {
            "player_id": ids.values,
            "ml_pie_predicted": pred_all,
            "ml_value_score": ml_value,
        }
    )
    # Last season's stats: scored on the scale above, but never used for training or metrics.
    absent = absent_players(raw, input_csv)
    if len(absent):
        absent = _prepare_frame(absent)
        pred = adjusted_pie(
            pd.Series(best.predict(absent[FEATURE_COLS]), index=absent.index), total_minutes(absent)
        )
        extra = pd.DataFrame(
            {
                "player_id": absent["player_id"].astype(int),
                "ml_pie_predicted": pred,
                "ml_value_score": (100.0 * (pred - lo) / span).clip(0, 100),
            }
        )
        scores_df = pd.concat([scores_df, extra], ignore_index=True)
    scores_df.to_csv(out_scores_csv, index=False)

    out_model_joblib.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(
        {
            "pipeline": best,
            "feature_cols": FEATURE_COLS,
            "target": TARGET_COL,
            "model_name": best_name,
        },
        out_model_joblib,
    )

    payload = {
        "target": TARGET_COL,
        "feature_columns": FEATURE_COLS,
        "target_units": "fraction, as published by NBA.com (0.01 = 1 PIE point)",
        "min_training_minutes": MIN_TRAINING_MINUTES,
        "n_rows_scored": len(everyone),
        "n_rows_used": len(df),
        "n_train": len(X_train),
        "n_val": len(X_val),
        "n_test": len(X_test),
        "chosen_model": best_name,
        "ridge_validation": ridge_val,
        "ridge_test": ridge_test,
        "random_forest_validation": rf_val,
        "random_forest_test": rf_test,
        "baseline_mean_test": mean_test,
        "baseline_single_feature_test": {**single_test, "feature": BASELINE_FEATURE},
        "selected_vs_mean_baseline_mae_reduction_pct": float(mae_reduction_pct),
        "cross_validation": {
            "model": best_name,
            "folds": CV_FOLDS,
            "scoring": "neg_mean_absolute_error",
            "split": "train only",
            "mae_mean": float(np.mean(cv_scores)),
            "mae_std": float(np.std(cv_scores)),
            "mae_folds": [float(s) for s in cv_scores],
        },
        "permutation_importance": {
            "model": best_name,
            "split": "test",
            "n_repeats": PERMUTATION_REPEATS,
            "scoring": "neg_mean_absolute_error",
            "units": "MAE increase in PIE when the column is shuffled",
            "features": perm_importance,
        },
        "ridge_coefficients": ridge_coefficients,
        "ridge_coefficients_note": (
            f"Standardized coefficients ({ridge_coef_scope}), sorted by absolute magnitude. "
            "StandardScaler runs upstream, so each value is the change in predicted PIE "
            "per 1 standard deviation of that feature and magnitudes are directly comparable."
        ),
        "note": (
            "Test metrics are from models fit on train only. Chosen model was refit on train+val "
            "before generating ml_player_scores.csv; scores are offline, not live inference. "
            "Baselines are fit on train only and scored on the same locked test set."
        ),
    }
    out_metrics_json.parent.mkdir(parents=True, exist_ok=True)
    out_metrics_json.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def main() -> None:
    ap = argparse.ArgumentParser(description="Train PIE regression and export ML player scores CSV")
    root = Path(__file__).resolve().parents[1]
    ap.add_argument("--input", type=Path, default=root / "data" / "players.csv")
    ap.add_argument("--out-scores", type=Path, default=root / "data" / "ml_player_scores.csv")
    ap.add_argument("--out-metrics", type=Path, default=root / "artifacts" / "ml_metrics.json")
    ap.add_argument("--out-model", type=Path, default=root / "artifacts" / "ml_pie_model.joblib")
    ap.add_argument("--seed", type=int, default=RANDOM_STATE)
    args = ap.parse_args()
    m = train_and_export(args.input, args.out_scores, args.out_metrics, args.out_model, seed=args.seed)
    summary_keys = (
        "chosen_model",
        "n_rows_used",
        "ridge_test",
        "random_forest_test",
        "baseline_mean_test",
        "baseline_single_feature_test",
        "selected_vs_mean_baseline_mae_reduction_pct",
        "cross_validation",
    )
    print(json.dumps({k: m[k] for k in summary_keys}, indent=2))
    print("Top standardized Ridge coefficients:")
    for row in m["ridge_coefficients"][:5]:
        print(f"  {row['feature']:>24}  {row['coefficient']:+.4f}")
    print("Top permutation importances (MAE increase when shuffled, test split):")
    for row in m["permutation_importance"]["features"][:5]:
        print(f"  {row['feature']:>24}  {row['mae_increase_mean']:+.4f} +/- {row['mae_increase_std']:.4f}")
    print(f"Wrote scores: {args.out_scores}")
    print(f"Wrote metrics: {args.out_metrics}")


if __name__ == "__main__":
    main()
