"""Offline training: deterministic fixture, schema, and metrics JSON."""

import json
from pathlib import Path

import pandas as pd
import pytest

from ml.train_predict_pie import (
    BASELINE_FEATURE,
    CV_FOLDS,
    FEATURE_COLS,
    MIN_TRAINING_MINUTES,
    PERMUTATION_REPEATS,
    _prepare_frame,
    train_and_export,
)

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "ml_training_tiny.csv"


@pytest.fixture
def trained(tmp_path) -> tuple[dict, dict, pd.DataFrame]:
    """Train once on the tiny fixture; return payload, on-disk metrics, and scores."""
    out_scores = tmp_path / "ml_player_scores.csv"
    out_metrics = tmp_path / "ml_metrics.json"
    out_model = tmp_path / "model.joblib"
    payload = train_and_export(FIXTURE, out_scores, out_metrics, out_model, seed=42)
    meta = json.loads(out_metrics.read_text(encoding="utf-8"))
    return payload, meta, pd.read_csv(out_scores)


def test_train_and_export_fixture(trained):
    payload, meta, scores = trained

    assert payload["n_rows_used"] >= 30
    assert payload["chosen_model"] in ("ridge", "random_forest")
    assert "ridge_test" in payload and "random_forest_test" in payload

    assert list(scores.columns) == ["player_id", "ml_pie_predicted", "ml_value_score"]
    assert len(scores) == payload["n_rows_scored"] > payload["n_rows_used"]
    assert scores["ml_value_score"].between(0, 100).all()

    assert meta["target"] == "pie"
    assert len(meta["feature_columns"]) >= 8


def test_baselines_scored_on_test_set(trained):
    """Both baselines report the same metric keys as the real models."""
    payload, meta, _ = trained
    for key in ("baseline_mean_test", "baseline_single_feature_test"):
        assert key in payload and key in meta
        for metric in ("mae", "rmse", "r2"):
            assert isinstance(payload[key][metric], float)
    assert payload["baseline_single_feature_test"]["feature"] == BASELINE_FEATURE
    assert BASELINE_FEATURE in FEATURE_COLS


def test_selected_model_beats_mean_baseline(trained):
    """The headline claim on the resume: MAE reduction over predicting the mean."""
    payload, meta, _ = trained
    best_key = "random_forest_test" if payload["chosen_model"] == "random_forest" else "ridge_test"
    best_mae = payload[best_key]["mae"]
    mean_mae = payload["baseline_mean_test"]["mae"]
    assert best_mae < mean_mae

    pct = payload["selected_vs_mean_baseline_mae_reduction_pct"]
    assert pct == pytest.approx(100.0 * (mean_mae - best_mae) / mean_mae)
    assert 0.0 < pct < 100.0
    assert meta["selected_vs_mean_baseline_mae_reduction_pct"] == pytest.approx(pct)


def test_cross_validation_block(trained):
    payload, meta, _ = trained
    cv = payload["cross_validation"]
    assert cv["model"] == payload["chosen_model"]
    assert cv["folds"] == CV_FOLDS
    assert cv["split"] == "train only"
    assert len(cv["mae_folds"]) == CV_FOLDS
    assert all(s > 0 for s in cv["mae_folds"]), "cross_val_score sign must be flipped to positive MAE"
    assert cv["mae_mean"] == pytest.approx(sum(cv["mae_folds"]) / CV_FOLDS)
    assert cv["mae_std"] >= 0.0
    assert meta["cross_validation"]["mae_mean"] == pytest.approx(cv["mae_mean"])


def test_permutation_importance_block(trained):
    payload, meta, _ = trained
    perm = payload["permutation_importance"]
    assert perm["model"] == payload["chosen_model"]
    assert perm["split"] == "test", "importance must be measured on held-out data"
    assert perm["n_repeats"] == PERMUTATION_REPEATS

    feats = perm["features"]
    assert {f["feature"] for f in feats} == set(FEATURE_COLS)
    means = [f["mae_increase_mean"] for f in feats]
    assert means == sorted(means, reverse=True), "features must be sorted by mean importance"
    assert all(f["mae_increase_std"] >= 0.0 for f in feats)
    assert max(means) > 0.0, "at least one feature must matter to the model"
    assert meta["permutation_importance"]["features"][0]["feature"] == feats[0]["feature"]


def test_ridge_coefficients_labeled_and_sorted(trained):
    payload, meta, _ = trained
    coefs = payload["ridge_coefficients"]
    assert len(coefs) == len(FEATURE_COLS)
    assert [c["feature"] for c in coefs] == [c["feature"] for c in meta["ridge_coefficients"]]
    assert {c["feature"] for c in coefs} == set(FEATURE_COLS)

    mags = [c["abs_coefficient"] for c in coefs]
    assert mags == sorted(mags, reverse=True), "coefficients must be sorted by |magnitude|"
    for c in coefs:
        assert c["abs_coefficient"] == pytest.approx(abs(c["coefficient"]))
    assert "standard deviation" in meta["ridge_coefficients_note"]


def test_low_minute_players_are_not_used_for_training(trained):
    payload, _, _ = trained
    raw = pd.read_csv(FIXTURE)
    qualified = (raw["games_played"] * raw["min_per_game"]) >= MIN_TRAINING_MINUTES
    assert payload["min_training_minutes"] == MIN_TRAINING_MINUTES
    assert payload["n_rows_used"] == int(qualified.sum())
    assert payload["n_train"] + payload["n_val"] + payload["n_test"] == payload["n_rows_used"]


def test_target_and_its_relatives_are_not_features():
    assert not {"pie", "pie_adj", "net_rating", "off_rating", "def_rating"} & set(FEATURE_COLS)


def test_one_game_wonder_does_not_top_the_ml_scores(tmp_path):
    """A huge line over one short game must be pulled toward replacement level."""
    raw = pd.read_csv(FIXTURE)
    star = raw.loc[raw["pie"].where(raw["games_played"] > 50).idxmax()]
    wonder = star.copy()
    wonder["player_id"] = 1
    wonder["games_played"], wonder["min_per_game"] = 1, 6.0
    raw = pd.concat([raw, wonder.to_frame().T], ignore_index=True)
    src = tmp_path / "in.csv"
    raw.to_csv(src, index=False)
    train_and_export(src, tmp_path / "s.csv", tmp_path / "m.json", tmp_path / "m.joblib")
    scores = pd.read_csv(tmp_path / "s.csv").set_index("player_id")["ml_value_score"]
    assert scores[1] < 0.6 * scores[int(star["player_id"])]


def test_unknown_salary_is_missing_not_free():
    raw = pd.read_csv(FIXTURE)
    raw.loc[0, ["salary_2023_24", "contract_years_remaining"]] = [None, 0]
    out = _prepare_frame(raw)
    assert out.loc[0, ["salary_mm", "contract_years_remaining"]].isna().all()
    assert out["salary_mm"].isna().sum() == raw["salary_2023_24"].isna().sum()


def test_trains_when_every_salary_is_blank(tmp_path):
    """The stats fetch writes blank salaries until contracts are merged."""
    src = tmp_path / "in.csv"
    pd.read_csv(FIXTURE).assign(salary_2023_24=None).to_csv(src, index=False)
    payload = train_and_export(src, tmp_path / "s.csv", tmp_path / "m.json", tmp_path / "m.joblib")
    assert len(payload["ridge_coefficients"]) == len(FEATURE_COLS)
