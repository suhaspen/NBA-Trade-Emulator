"""Free player history: tidying, data checks and the aging model's use of time."""

import json

import numpy as np
import pandas as pd
import pytest

from history import quality, sources
from ml import aging_model as am


def _binding(bref, dob=None, precision="11", rank="NormalRank", item="Q1"):
    b = {"item": {"value": f"http://www.wikidata.org/entity/{item}"}, "bref": {"value": bref}}
    if dob:
        b["dob"] = {"value": f"{dob}T00:00:00Z"}
        b["precision"] = {"value": precision}
        b["rank"] = {"value": f"http://wikiba.se/ontology#{rank}"}
    return b


def _raptor_row(season_type, team, poss, mp, total):
    return {
        "player_id": "a01", "player_name": "A", "season": 2010, "season_type": season_type,
        "team": team, "poss": poss, "mp": mp, "raptor_offense": total, "raptor_defense": 0.0,
        "raptor_total": total,
    }


def test_raptor_rows_are_combined_by_possessions():
    raw = pd.DataFrame([
        _raptor_row("RS", "BOS", 300, 150, 4.0),
        _raptor_row("RS", "LAL", 100, 50, 0.0),
        _raptor_row("PO", "LAL", 0, 0, 90.0),
    ])
    out = sources.tidy_raptor(raw)
    assert len(out) == 1
    assert out.loc[0, "raptor_total"] == pytest.approx(3.0)
    assert out.loc[0, "mp"] == 200


def test_playoff_minutes_are_kept_apart():
    raw = pd.DataFrame([_raptor_row("RS", "BOS", 300, 150, 1.0), _raptor_row("PO", "BOS", 80, 40, 1.0)])
    out = sources.tidy_raptor(raw)
    assert (out.loc[0, "mp"], out.loc[0, "mp_regular"]) == (190, 150)


@pytest.mark.parametrize(
    "bindings, status, date",
    [
        ([_binding("a01", "1990-05-01")], "ok", "1990-05-01"),
        ([_binding("a01", "1990-05-01"), _binding("a01", "1990-05-04")], "approximate", "1990-05-01"),
        ([_binding("a01", "1990-05-01"), _binding("a01", "1991-05-01")], "conflict", ""),
        ([_binding("a01", "1990-05-01"), _binding("a01", "1991-05-01", rank="PreferredRank")], "ok", "1991-05-01"),
        ([_binding("a01", "1990-01-01", precision="9")], "imprecise", ""),
        ([_binding("a01")], "missing", ""),
    ],
)
def test_birth_date_status(bindings, status, date):
    row = sources.tidy_births(bindings).iloc[0]
    assert (row["status"], row["birth_date"]) == (status, date)


def test_name_key_ignores_accents_and_suffixes():
    assert quality.name_key("Luka Dončić") == "lukadoncic"
    assert quality.name_key("Tim Hardaway Jr.") == quality.name_key("Tim Hardaway")


def test_gaps_document_is_current():
    births = pd.read_csv(sources.BIRTHS_CSV, dtype=str, keep_default_na=False)
    pool = pd.read_csv(sources.ROOT / "data" / "players.csv")
    table = quality.render(pd.read_csv(sources.RAPTOR_CSV), births, pool, "2026-12-21")
    text = quality.GAPS_MD.read_text(encoding="utf-8")
    assert quality.updated_document(text, table) == text, "run python -m history.quality"


@pytest.fixture(scope="module")
def history():
    return am.load_history()


def test_age_is_measured_midseason():
    age = am.season_age(pd.Series(["2000-02-01"]), pd.Series([2022]))
    assert age[0] == pytest.approx(22, abs=0.01)


def test_features_ignore_later_seasons(history):
    """Changing the future must not change what the model sees about the past."""
    prior = am.low_minutes_average(history)
    changed = history.copy()
    changed.loc[changed["season"] > 2015, "raptor_total"] += 50
    cols = am.BASE_FEATURES + am.AGE_FEATURES
    before, after = (am.build_features(h, prior, 500) for h in (history, changed))
    pd.testing.assert_frame_equal(
        before.loc[before["season"] <= 2015, cols], after.loc[after["season"] <= 2015, cols]
    )
    assert am.low_minutes_average(changed) == prior


def test_split_is_by_the_season_being_predicted(history):
    rows = am.add_target(am.build_features(history, am.low_minutes_average(history), 500), history, 3)
    parts = am.split(rows)
    assert parts["train"]["target_season"].max() == am.LAST_TRAIN_SEASON
    assert parts["test"]["target_season"].min() == am.LAST_VAL_SEASON + 1
    assert sum(map(len, parts.values())) == len(rows)


def test_target_is_the_later_season(history):
    rows = am.add_target(am.build_features(history, am.low_minutes_average(history), 500), history, 2)
    row = rows[rows["target"].notna()].iloc[0]
    later = history[(history["player_id"] == row["player_id"]) & (history["season"] == row["season"] + 2)]
    assert row["target"] == later["raptor_total"].iloc[0]


def test_saved_metrics_beat_both_baselines():
    for h in json.loads(am.METRICS_JSON.read_text())["horizons"]:
        t = h["test"]
        assert t["model"]["mae"] < min(t["same_as_this_season"]["mae"], t["three_season_average"]["mae"])


def test_score_weights_by_minutes():
    rows = pd.DataFrame({"target": [0.0, 10.0], "target_mp": [900, 100]})
    assert am.score(rows, np.array([0.0, 0.0]))["mae"] == pytest.approx(1.0)
