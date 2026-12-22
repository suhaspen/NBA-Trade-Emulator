from __future__ import annotations

import os
import re
import unicodedata
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from cba_rules import RULES, SideCheck, check_side, make_exception, min_outgoing_mm
from picks import PICK_CATALOG, resolve_pick
from value_stats import (
    NET_RATING_PRIOR_MINUTES,
    adjusted_net_rating,
    adjusted_pie,
    require_value_columns,
    shrink_to_replacement,
    total_minutes,
)

# Distinct series colors for charts (high contrast, color-blind friendly lean).
CHART_PALETTE = [
    "#2563eb",
    "#ea580c",
    "#ca8a04",
    "#16a34a",
    "#9333ea",
    "#db2777",
]
PACKAGE_COLOR_A = "#0891b2"
PACKAGE_COLOR_B = "#4f46e5"

# About the 2025-26 veteran-minimum cap charge. Salaries below it are two-way or
# part-season deals, so dividing by them overstates how good the contract is.
MIN_SALARY_FOR_EFFICIENCY_MM = 2.3

RADAR_LABELS = [
    "Scoring",
    "Playmaking",
    "Defense",
    "Efficiency",
    "Contract value",
    "Longevity",
]


def normalize_name(name: str) -> str:
    if not isinstance(name, str):
        return ""
    nfkd = unicodedata.normalize("NFKD", name)
    ascii_name = nfkd.encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z ]", "", ascii_name.lower()).strip()


def _safe_series(df: pd.DataFrame, col: str, default: float = 0.0) -> pd.Series:
    if col in df.columns:
        return pd.to_numeric(df[col], errors="coerce").fillna(default)
    return pd.Series(default, index=df.index)


def ml_scores_csv_path() -> Path:
    env = os.environ.get("TRADE_EMULATOR_ML_SCORES")
    return Path(env).resolve() if env else (Path(__file__).resolve().parent / "data" / "ml_player_scores.csv")


def load_ml_score_lookup() -> pd.DataFrame | None:
    """Offline-trained scores keyed by player_id; None if file missing."""
    path = ml_scores_csv_path()
    if not path.is_file():
        return None
    m = pd.read_csv(path)
    if "player_id" not in m.columns:
        return None
    m = m.copy()
    m["player_id"] = pd.to_numeric(m["player_id"], errors="coerce").astype("Int64")
    m = m.dropna(subset=["player_id"])
    m["player_id"] = m["player_id"].astype(int)
    keep = ["player_id", "ml_pie_predicted", "ml_value_score"]
    for c in keep:
        if c not in m.columns:
            return None
    return m[keep]


def enrich_player_pool(raw: pd.DataFrame) -> pd.DataFrame:
    """Add salary_mm, health, age curve, contract_efficiency, trade_value_score."""
    require_value_columns(raw)
    df = raw.copy()

    minutes = total_minutes(df)
    df["minutes"] = minutes
    df["net_rating_adj"] = adjusted_net_rating(df["net_rating"], minutes)
    df["pie_adj"] = adjusted_pie(df["pie"], minutes)
    # Same treatment as net rating, which is off_rating minus def_rating.
    def_rating = _safe_series(df, "def_rating", np.nan)
    league_def = float(def_rating.median()) if def_rating.notna().any() else 0.0
    df["def_rating_adj"] = shrink_to_replacement(
        def_rating, minutes, league_def, NET_RATING_PRIOR_MINUTES
    )

    sal = _safe_series(df, "salary_2023_24")
    df["salary_mm"] = sal / 1_000_000.0
    df["salary_mm"] = df["salary_mm"].fillna(0.0)

    gp = _safe_series(df, "games_played", 0.0)
    df["health_score"] = (gp / 82.0).clip(0, 1)

    age = _safe_series(df, "age", 26.0)
    df["age_multiplier"] = np.clip(1.15 - (age - 22) * 0.018, 0.55, 1.15)

    tv_proxy = df["net_rating_adj"] * 2.5 + df["pie_adj"] * 200.0
    sal_m = df["salary_mm"].replace(0, np.nan).clip(lower=MIN_SALARY_FOR_EFFICIENCY_MM)
    eff = (tv_proxy / sal_m).replace([np.inf, -np.inf], np.nan)
    med = float(eff.median(skipna=True) or 1.0)
    ce = eff.fillna(med).clip(0.05, 50.0)
    df["contract_efficiency"] = ce

    pts = _safe_series(df, "pts")
    pie_volume = (df["pie_adj"] * gp).clip(lower=0.0)

    def _norm(s: pd.Series) -> pd.Series:
        lo, hi = float(s.min()), float(s.max())
        if hi - lo < 1e-9:
            return pd.Series(0.5, index=s.index)
        return (s - lo) / (hi - lo)

    # On-court “talent” vs contract / durability — reported separately + blended
    talent_comp = (
        0.38 * _norm(df["net_rating_adj"])
        + 0.22 * _norm(df["pie_adj"])
        + 0.22 * _norm(pts)
        + 0.18 * _norm(pie_volume)
    )
    tmax = float(talent_comp.max()) or 1.0
    df["talent_score"] = (100.0 * talent_comp / tmax).clip(0, 100)

    long_raw = df["age_multiplier"] * df["health_score"]
    contract_comp = 0.55 * _norm(ce) + 0.45 * _norm(long_raw)
    cvm = float(contract_comp.max()) or 1.0
    df["contract_value_score"] = (100.0 * contract_comp / cvm).clip(0, 100)

    df["trade_value_score"] = (
        0.62 * df["talent_score"] + 0.38 * df["contract_value_score"]
    ).clip(0, 100)

    ml = load_ml_score_lookup()
    if ml is not None and "player_id" in df.columns:
        pid = pd.to_numeric(df["player_id"], errors="coerce")
        idx = ml.set_index("player_id")
        df["ml_pie_predicted"] = pid.map(idx["ml_pie_predicted"])
        df["ml_value_score"] = pid.map(idx["ml_value_score"])
    else:
        df["ml_pie_predicted"] = np.nan
        df["ml_value_score"] = np.nan

    hv = 0.5 * df["trade_value_score"] + 0.5 * pd.to_numeric(df["ml_value_score"], errors="coerce")
    df["trade_value_hybrid"] = np.where(df["ml_value_score"].notna(), hv, df["trade_value_score"])

    for c in [
        "pts",
        "ast",
        "reb",
        "net_rating",
        "pie",
        "stl",
        "blk",
        "ts_pct",
    ]:
        if c not in df.columns:
            df[c] = 0.0
        else:
            df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0)

    if "contract_years_remaining" not in df.columns:
        df["contract_years_remaining"] = 0
    else:
        df["contract_years_remaining"] = pd.to_numeric(
            df["contract_years_remaining"], errors="coerce"
        ).fillna(0)

    return df


def load_player_pool(csv_path: Path | str | None = None) -> pd.DataFrame:
    path = Path(csv_path) if csv_path else Path(__file__).resolve().parent / "data" / "players.csv"
    if not path.exists():
        raise FileNotFoundError(
            f"Player data not found at {path}. Add a CSV (see data/players.csv) or set TRADE_EMULATOR_DATA."
        )
    raw = pd.read_csv(path)
    if "player_name" not in raw.columns:
        raise ValueError("CSV must include player_name column")
    return enrich_player_pool(raw)


def find_player_row(
    pool: pd.DataFrame,
    query: str,
    team_hint: str | None = None,
    player_id: int | str | None = None,
) -> pd.Series:
    if player_id is not None and "player_id" in pool.columns:
        try:
            pid = int(player_id)
        except (TypeError, ValueError):
            pid = None
        if pid is not None:
            hit = pool.loc[pool["player_id"] == pid]
            if len(hit) == 1:
                return hit.iloc[0]
            if len(hit) > 1 and team_hint:
                tm = hit["team"].astype(str).str.upper() == team_hint.strip().upper()
                if tm.any():
                    return hit.loc[tm].iloc[0]

    q = (query or "").strip()
    if not q and not player_id:
        raise ValueError("Player query or player_id is required")
    if not q:
        raise ValueError(f"Player not found for player_id={player_id!r}")
    mask = pool["player_name"].astype(str).str.contains(re.escape(q), case=False, na=False, regex=True)
    if not mask.any():
        work = pool.copy()
        nk = normalize_name(q)
        work["_nk"] = work["player_name"].apply(normalize_name)
        mask = work["_nk"].str.contains(re.escape(nk), case=False, na=False, regex=True)
        sub = work.loc[mask].drop(columns=["_nk"], errors="ignore")
    else:
        sub = pool.loc[mask]
    if sub.empty:
        raise ValueError(f"Player not found: {query!r}")
    if team_hint and "team" in sub.columns:
        tm = sub["team"].astype(str).str.upper() == team_hint.strip().upper()
        if tm.any():
            sub = sub.loc[tm]
    return sub.iloc[0]


def _norm100(val: float, series: pd.Series) -> float:
    lo, hi = float(series.min()), float(series.max())
    if hi - lo < 1e-9:
        return 50.0
    return float(100.0 * (val - lo) / (hi - lo))


def radar_dimensions(player_row: pd.Series, pool: pd.DataFrame) -> list[float]:
    scoring = _norm100(float(player_row["pts"]), pool["pts"])
    playmaking = _norm100(float(player_row["ast"]), pool["ast"])
    defense = 100.0 - _norm100(float(player_row["def_rating_adj"]), pool["def_rating_adj"])
    efficiency = _norm100(float(player_row.get("ts_pct", 0)), pool["ts_pct"])
    contract_val = _norm100(float(player_row["contract_efficiency"]), pool["contract_efficiency"])
    longevity_raw = float(player_row["age_multiplier"]) * float(player_row["health_score"])
    pool_long = pool["age_multiplier"] * pool["health_score"]
    longevity = _norm100(longevity_raw, pool_long)
    return [scoring, playmaking, defense, efficiency, contract_val, longevity]


def _pick_candidates_by_value() -> list[dict[str, Any]]:
    rows = [
        {"id": k, "trade_value": float(v["trade_value"]), "label": v["label"]}
        for k, v in PICK_CATALOG.items()
    ]
    rows.sort(key=lambda x: -x["trade_value"])
    return rows


def _greedy_pick_labels(target_tv: float) -> list[str]:
    """Approximate pick bundle from catalog to cover a TV gap (illustrative)."""
    if target_tv <= 0:
        return []
    picks = _pick_candidates_by_value()
    chosen: list[str] = []
    remaining = float(target_tv)
    for p in picks:
        if remaining <= 0.5:
            break
        if float(p["trade_value"]) <= remaining + 5.0:
            chosen.append(p["label"])
            remaining -= float(p["trade_value"])
    if not chosen and picks:
        chosen.append(picks[0]["label"])
    return chosen[:4]


def _salary_suggestion(
    label: str,
    outgoing_mm: float,
    incoming_mm: float,
    check: SideCheck,
    bracket: str | None,
    league_year: int,
) -> dict[str, str]:
    """Explain why one side fails salary matching and what would fix it."""
    if check.aggregation_blocked:
        return {
            "category": "salary",
            "title": f"{label} can't combine salaries ({check.band.short_label})",
            "detail": (
                f"Totals fit (${outgoing_mm:.1f}M out, ${incoming_mm:.1f}M in), but each player {label} takes back "
                f"must fit under one outgoing player's salary. Take back smaller contracts or send a larger single one."
            ),
        }
    if check.max_incoming_mm <= 0:
        return {
            "category": "salary",
            "title": f"{label} sends no salary to match ({check.band.short_label})",
            "detail": (
                f"${incoming_mm:.1f}M is coming in and nothing that was entered covers it. Send salary back, "
                f"or enter {label}'s cap room or exceptions."
            ),
        }
    over = incoming_mm - check.max_incoming_mm
    more_out = min_outgoing_mm(incoming_mm, bracket, league_year) - outgoing_mm
    detail = (
        f"{label} sends ${outgoing_mm:.1f}M, so it can take back at most ${check.max_incoming_mm:.1f}M, "
        f"but ${incoming_mm:.1f}M is coming in (~${over:.1f}M over). "
        f"Take back ~${over:.1f}M less or send ~${more_out:.1f}M more. "
        "Cap room or an exception could also cover it, if entered."
    )
    if not check.band.can_aggregate:
        detail += " Each incoming player must also fit under one outgoing player's salary."
    return {
        "category": "salary",
        "title": f"{label} takes back too much salary ({check.band.short_label})",
        "detail": detail,
    }


def _check_team(
    side: dict[str, Any],
    sent: list[dict[str, Any]],
    received: list[dict[str, Any]],
    league_year: int,
) -> tuple[SideCheck, list[dict[str, Any]]]:
    """Run the salary rules for one team, and describe each rule its verdict rests on."""
    exceptions = [
        make_exception(e["kind"], e.get("amount_mm"), league_year, bool(e.get("prior_season")))
        for e in side.get("exceptions") or []
    ]
    check = check_side(
        [float(r["aggregation_salary_mm"]) for r in sent],
        [float(r["aggregation_salary_mm"]) for r in received],
        side.get("salary_bracket"),
        league_year,
        cap_room_mm=side.get("cap_room_mm"),
        exceptions=exceptions,
        minimum={i for i, r in enumerate(received) if r["minimum_contract"]},
    )
    rules = []
    for route in check.routes:
        rule = RULES[route.rule]
        rules.append(
            {
                "id": route.rule,
                "name": rule.name,
                "text": rule.text,
                "source": rule.source,
                "hard_cap": rule.hard_cap,
                "players": [str(received[i]["player_name"]) for i in route.players],
                "salary_mm": round(route.salary_mm, 3),
                "limit_mm": None if route.limit_mm is None else round(route.limit_mm, 3),
            }
        )
    return check, rules


def _rule_names(rules: list[dict[str, Any]]) -> str:
    return " + ".join(dict.fromkeys(r["name"].lower() for r in rules))


def build_balance_suggestions(
    label_a: str,
    label_b: str,
    sal_a: float,
    sal_b: float,
    check_a: SideCheck,
    check_b: SideCheck,
    tv_a: float,
    tv_b: float,
    bracket_a: str | None,
    bracket_b: str | None,
    league_year: int,
    tv_threshold: float = 5.0,
) -> list[dict[str, str]]:
    """
    Actionable (but simplified) ideas when salary or trade value is lopsided.
    Real trades need CBA nuance (exceptions, hard caps, STs, etc.).
    """
    out: list[dict[str, str]] = []
    surplus_a_vs_b = tv_a - tv_b
    ok_a, ok_b = check_a.ok, check_b.ok

    if not ok_a:
        out.append(_salary_suggestion(label_a, sal_a, sal_b, check_a, bracket_a, league_year))
    if not ok_b:
        out.append(_salary_suggestion(label_b, sal_b, sal_a, check_b, bracket_b, league_year))

    if surplus_a_vs_b > tv_threshold:
        bundle = _greedy_pick_labels(surplus_a_vs_b)
        pick_hint = ", ".join(bundle) if bundle else "a future first in your pick catalog"
        out.append(
            {
                "category": "value",
                "title": f"{label_a} is ahead by ~{surplus_a_vs_b:.1f} trade-value points",
                "detail": (
                    f"To tighten the gap without changing players, {label_b} could add draft assets worth roughly that margin "
                    f"(your presets suggest something like: {pick_hint}). Alternatively {label_a} could remove a pick or substitute a lower-value player."
                ),
            }
        )
    elif surplus_a_vs_b < -tv_threshold:
        gap = abs(surplus_a_vs_b)
        bundle = _greedy_pick_labels(gap)
        pick_hint = ", ".join(bundle) if bundle else "a future first in your pick catalog"
        out.append(
            {
                "category": "value",
                "title": f"{label_b} is ahead by ~{gap:.1f} trade-value points",
                "detail": (
                    f"{label_a} could add compensation such as: {pick_hint}, or {label_b} could drop picks / swap in a lower-impact contract player "
                    f"if salary rules allow."
                ),
            }
        )

    sal_gap = sal_a - sal_b
    if ok_a and ok_b and abs(sal_gap) > 15 and abs(surplus_a_vs_b) <= tv_threshold:
        out.append(
            {
                "category": "structure",
                "title": "Large salary imbalance but rule check passes",
                "detail": (
                    f"Salary differs by ~${abs(sal_gap):.1f}M. One side may want cash considerations (where allowed), pick swaps, or "
                    f"extra minimum deals to align incentives even when salary matching works on paper."
                ),
            }
        )

    if not out and ok_a and ok_b and abs(surplus_a_vs_b) <= tv_threshold:
        out.append(
            {
                "category": "general",
                "title": "Deal is close on this model",
                "detail": (
                    "Fine-tune with real cap sheets (exceptions, apron tiers, BYC, ST restrictions). "
                    "Use the pick catalog and player search to stress-test small changes."
                ),
            }
        )

    return out


def build_verdict(
    label_a: str,
    label_b: str,
    tv_a: float,
    tv_b: float,
    trade_legal: bool,
    sal_a_out: float,
    sal_b_out: float,
    band_a_label: str,
    band_b_label: str,
    rules_a: list[dict[str, Any]],
    rules_b: list[dict[str, Any]],
) -> dict[str, Any]:
    surplus = tv_a - tv_b  # positive => A gives more value than receives
    margin = abs(surplus)
    if surplus > 5:
        verdict_team = label_b
        reason = (
            f"{label_a}'s package (TV {tv_a:.1f}) exceeds {label_b} ({tv_b:.1f}) by {margin:.1f} points — "
            f"{label_b} adds more talent/value on paper."
        )
    elif surplus < -5:
        verdict_team = label_a
        reason = (
            f"{label_b}'s package (TV {tv_b:.1f}) exceeds {label_a} ({tv_a:.1f}) by {margin:.1f} points — "
            f"{label_a} adds more talent/value on paper."
        )
    else:
        verdict_team = "Roughly even"
        reason = "Trade values are close — fair territory for both sides."

    why = f"{label_a}: {_rule_names(rules_a)}. {label_b}: {_rule_names(rules_b)}."
    cap_note = (
        f"Both sides pass the salary rules for their chosen apron tier ({band_a_label} / {band_b_label}). {why} "
        f"Still not a full CBA, BYC, or multi-team validation."
        if trade_legal
        else (
            f"At least one side takes back more salary than its apron tier allows ({band_a_label} / {band_b_label}). {why} "
            f"Adjust salaries (or match-salary overrides for BYC), apron tier, or use professional cap software."
        )
    )
    return {
        "surplus_direction": "team_a" if surplus > 0 else ("team_b" if surplus < 0 else "even"),
        "surplus_magnitude": round(margin, 2),
        "verdict_team": verdict_team,
        "reason": reason,
        "salary_cap_note": cap_note,
        "salary_summary": {
            f"{label_a}_outgoing_mm": round(sal_a_out, 2),
            f"{label_b}_outgoing_mm": round(sal_b_out, 2),
        },
    }


def analyze_trade(
    pool: pd.DataFrame,
    team_a: dict[str, Any],
    team_b: dict[str, Any],
    league_year: int | None = None,
) -> dict[str, Any]:
    """
    team_* keys: label, salary_bracket (below_first_apron|first_apron|second_apron),
    players (query, team?, player_id?, match_salary_mm? for BYC/poison-pill,
    minimum_contract? for a one- or two-year minimum deal), picks (pick ids),
    cap_room_mm? (room before the trade), exceptions? (kind, amount_mm?, prior_season?).
    """
    label_a = team_a.get("label") or "Team A"
    label_b = team_b.get("label") or "Team B"
    bracket_a = team_a.get("salary_bracket") or "below_first_apron"
    bracket_b = team_b.get("salary_bracket") or "below_first_apron"
    ly = int(
        league_year
        or team_a.get("league_year")
        or team_b.get("league_year")
        or 2025
    )

    rows_a: list[dict[str, Any]] = []
    rows_b: list[dict[str, Any]] = []
    radar_players_a: list[tuple[str, list[float], str]] = []
    radar_players_b: list[tuple[str, list[float], str]] = []

    colors = list(CHART_PALETTE)

    idx = 0
    for spec in team_a.get("players") or []:
        query = spec.get("query") or spec.get("name") or ""
        team_hint = spec.get("team")
        row = find_player_row(pool, query, team_hint, spec.get("player_id"))
        d = row.to_dict()
        base_mm = float(d.get("salary_mm") or 0.0)
        mo = spec.get("match_salary_mm")
        d["aggregation_salary_mm"] = float(mo) if mo is not None else base_mm
        d["salary_mm"] = base_mm
        d["minimum_contract"] = bool(spec.get("minimum_contract"))
        d["asset_type"] = "player"
        d["side"] = label_a
        d["chart_color"] = colors[idx % len(colors)]
        d["short_label"] = str(d.get("player_name", query))[:24]
        rows_a.append(d)
        radar_players_a.append(
            (d["short_label"], radar_dimensions(row, pool), d["chart_color"])
        )
        idx += 1

    for spec in team_b.get("players") or []:
        query = spec.get("query") or spec.get("name") or ""
        team_hint = spec.get("team")
        row = find_player_row(pool, query, team_hint, spec.get("player_id"))
        d = row.to_dict()
        base_mm = float(d.get("salary_mm") or 0.0)
        mo = spec.get("match_salary_mm")
        d["aggregation_salary_mm"] = float(mo) if mo is not None else base_mm
        d["salary_mm"] = base_mm
        d["minimum_contract"] = bool(spec.get("minimum_contract"))
        d["asset_type"] = "player"
        d["side"] = label_b
        d["chart_color"] = colors[idx % len(colors)]
        d["short_label"] = str(d.get("player_name", query))[:24]
        rows_b.append(d)
        radar_players_b.append(
            (d["short_label"], radar_dimensions(row, pool), d["chart_color"])
        )
        idx += 1

    pick_rows_a: list[dict[str, Any]] = []
    for pid in team_a.get("picks") or []:
        pr = resolve_pick(pid, league_year=ly)
        pick_rows_a.append(
            {
                "asset_type": "pick",
                "player_name": pr["label"],
                "team": label_a,
                "age": None,
                "salary_mm": 0.0,
                "contract_years_remaining": None,
                "trade_value_score": pr["trade_value"],
                "pts": None,
                "ast": None,
                "reb": None,
                "net_rating": None,
                "pie": None,
                "health_score": None,
                "contract_efficiency": None,
                "talent_score": None,
                "contract_value_score": None,
                "side": label_a,
                "pick_id": pr["id"],
                "chart_color": colors[idx % len(colors)],
                "short_label": pr["label"][:28],
                "ml_value_score": None,
                "ml_pie_predicted": None,
                "trade_value_hybrid": float(pr["trade_value"]),
            }
        )
        idx += 1

    pick_rows_b: list[dict[str, Any]] = []
    for pid in team_b.get("picks") or []:
        pr = resolve_pick(pid, league_year=ly)
        pick_rows_b.append(
            {
                "asset_type": "pick",
                "player_name": pr["label"],
                "team": label_b,
                "age": None,
                "salary_mm": 0.0,
                "contract_years_remaining": None,
                "trade_value_score": pr["trade_value"],
                "pts": None,
                "ast": None,
                "reb": None,
                "net_rating": None,
                "pie": None,
                "health_score": None,
                "contract_efficiency": None,
                "talent_score": None,
                "contract_value_score": None,
                "side": label_b,
                "pick_id": pr["id"],
                "chart_color": colors[idx % len(colors)],
                "short_label": pr["label"][:28],
                "ml_value_score": None,
                "ml_pie_predicted": None,
                "trade_value_hybrid": float(pr["trade_value"]),
            }
        )
        idx += 1

    tv_a_players = sum(float(r["trade_value_score"]) for r in rows_a)
    tv_b_players = sum(float(r["trade_value_score"]) for r in rows_b)
    tv_a_picks = sum(float(r["trade_value_score"]) for r in pick_rows_a)
    tv_b_picks = sum(float(r["trade_value_score"]) for r in pick_rows_b)
    tv_a = tv_a_players + tv_a_picks
    tv_b = tv_b_players + tv_b_picks

    ml_scores_loaded = bool(
        "ml_value_score" in pool.columns and pool["ml_value_score"].notna().any()
    )

    if ml_scores_loaded:

        def _tv_ml_strict(r: dict[str, Any]) -> float:
            mv = r.get("ml_value_score")
            if mv is None:
                return float(r.get("trade_value_score", 0) or 0)
            try:
                f = float(mv)
                if np.isnan(f):
                    return float(r.get("trade_value_score", 0) or 0)
                return f
            except (TypeError, ValueError):
                return float(r.get("trade_value_score", 0) or 0)

        tv_a_ml_players = sum(_tv_ml_strict(r) for r in rows_a)
        tv_b_ml_players = sum(_tv_ml_strict(r) for r in rows_b)
        tv_a_ml = tv_a_ml_players + tv_a_picks
        tv_b_ml = tv_b_ml_players + tv_b_picks
    else:
        tv_a_ml_players = tv_b_ml_players = tv_a_ml = tv_b_ml = 0.0

    sal_a = sum(float(r["aggregation_salary_mm"]) for r in rows_a) + sum(
        float(r["salary_mm"]) for r in pick_rows_a
    )
    sal_b = sum(float(r["aggregation_salary_mm"]) for r in rows_b) + sum(
        float(r["salary_mm"]) for r in pick_rows_b
    )

    check_a, rules_a = _check_team(team_a, rows_a, rows_b, ly)
    check_b, rules_b = _check_team(team_b, rows_b, rows_a, ly)
    band_a, band_b = check_a.band, check_b.band
    trade_legal = check_a.ok and check_b.ok

    all_profile = rows_a + pick_rows_a + rows_b + pick_rows_b

    # Bar chart: players only (matches your screenshots); picks in table + totals
    bar_players = rows_a + rows_b
    bar_labels = [r["short_label"] for r in bar_players]
    bar_colors = [r["chart_color"] for r in bar_players]

    def _fv(key: str, r: dict) -> float | None:
        v = r.get(key)
        if v is None:
            return None
        return float(v)

    bar_metrics: dict[str, list[float | None]] = {
        "Trade value": [_fv("trade_value_score", r) for r in bar_players],
        "Talent": [_fv("talent_score", r) for r in bar_players],
        "Contract": [_fv("contract_value_score", r) for r in bar_players],
        "Salary ($M)": [_fv("salary_mm", r) for r in bar_players],
        "Age": [_fv("age", r) for r in bar_players],
        "PTS": [_fv("pts", r) for r in bar_players],
        "AST": [_fv("ast", r) for r in bar_players],
        "REB": [_fv("reb", r) for r in bar_players],
        "Net rating (minutes-adjusted)": [_fv("net_rating_adj", r) for r in bar_players],
    }
    if ml_scores_loaded:
        bar_metrics["ML value (0–100)"] = [_fv("ml_value_score", r) for r in bar_players]
        bar_metrics["Hybrid TV"] = [_fv("trade_value_hybrid", r) for r in bar_players]

    # Package radar: average dimensions per side (players only)
    def _avg_radar(entries: list[tuple[str, list[float], str]]) -> list[float] | None:
        if not entries:
            return None
        ar = np.mean([e[1] for e in entries], axis=0)
        return [float(x) for x in ar]

    pkg_a = _avg_radar(radar_players_a)
    pkg_b = _avg_radar(radar_players_b)

    radar_series = []
    for label, vals, col in radar_players_a:
        radar_series.append({"label": f"{label}", "data": vals, "color": col, "side": label_a})
    for label, vals, col in radar_players_b:
        radar_series.append({"label": f"{label}", "data": vals, "color": col, "side": label_b})

    if pkg_a is not None:
        radar_series.append(
            {
                "label": f"Package {label_a}",
                "data": pkg_a,
                "color": PACKAGE_COLOR_A,
                "side": label_a,
                "dashed": True,
            }
        )
    if pkg_b is not None:
        radar_series.append(
            {
                "label": f"Package {label_b}",
                "data": pkg_b,
                "color": PACKAGE_COLOR_B,
                "side": label_b,
                "dashed": True,
            }
        )

    verdict = build_verdict(
        label_a,
        label_b,
        tv_a,
        tv_b,
        trade_legal,
        sal_a,
        sal_b,
        band_a.short_label,
        band_b.short_label,
        rules_a,
        rules_b,
    )
    verdict_ml = (
        build_verdict(
            label_a,
            label_b,
            tv_a_ml,
            tv_b_ml,
            trade_legal,
            sal_a,
            sal_b,
            band_a.short_label,
            band_b.short_label,
            rules_a,
            rules_b,
        )
        if ml_scores_loaded
        else None
    )
    balance_suggestions = build_balance_suggestions(
        label_a,
        label_b,
        sal_a,
        sal_b,
        check_a,
        check_b,
        tv_a,
        tv_b,
        bracket_a,
        bracket_b,
        ly,
    )

    return {
        "team_a_label": label_a,
        "team_b_label": label_b,
        "profiles": [
            {
                "player_name": p.get("player_name"),
                "team": p.get("team"),
                "asset_type": p.get("asset_type", "player"),
                "age": p.get("age"),
                "salary_mm": p.get("salary_mm"),
                "aggregation_salary_mm": round(float(p.get("aggregation_salary_mm", p.get("salary_mm", 0)) or 0), 3)
                if p.get("asset_type") == "player"
                else None,
                "contract_years_remaining": p.get("contract_years_remaining"),
                "trade_value_score": round(float(p.get("trade_value_score", 0)), 2),
                "ml_value_score": round(float(p["ml_value_score"]), 2)
                if p.get("ml_value_score") is not None and not pd.isna(p.get("ml_value_score"))
                else None,
                "ml_pie_predicted": round(float(p["ml_pie_predicted"]), 3)
                if p.get("ml_pie_predicted") is not None and not pd.isna(p.get("ml_pie_predicted"))
                else None,
                "trade_value_hybrid": round(float(p.get("trade_value_hybrid", p.get("trade_value_score", 0))), 2)
                if p.get("trade_value_hybrid") is not None and not pd.isna(p.get("trade_value_hybrid"))
                else round(float(p.get("trade_value_score", 0)), 2),
                "talent_score": round(float(p["talent_score"]), 2) if p.get("talent_score") is not None else None,
                "contract_value_score": round(float(p["contract_value_score"]), 2)
                if p.get("contract_value_score") is not None
                else None,
                "pts": p.get("pts"),
                "ast": p.get("ast"),
                "reb": p.get("reb"),
                "net_rating": p.get("net_rating"),
                "pie": p.get("pie"),
                "health_score": p.get("health_score"),
                "contract_efficiency": p.get("contract_efficiency"),
                "side": p.get("side"),
            }
            for p in all_profile
        ],
        "salary": {
            "league_year": ly,
            "team_a_bracket": bracket_a,
            "team_b_bracket": bracket_b,
            "team_a_band": band_a.short_label,
            "team_b_band": band_b.short_label,
            "team_a_rule": band_a.rule,
            "team_b_rule": band_b.rule,
            "team_a_band_note": band_a.explanation,
            "team_b_band_note": band_b.explanation,
            "team_a_outgoing_mm": round(sal_a, 2),
            "team_b_outgoing_mm": round(sal_b, 2),
            "team_a_incoming_mm": round(sal_b, 2),
            "team_b_incoming_mm": round(sal_a, 2),
            "team_a_max_incoming_mm": round(check_a.max_incoming_mm, 2),
            "team_b_max_incoming_mm": round(check_b.max_incoming_mm, 2),
            "team_a_ok": check_a.ok,
            "team_b_ok": check_b.ok,
            "team_a_rules": rules_a,
            "team_b_rules": rules_b,
            "team_a_notes": list(check_a.notes),
            "team_b_notes": list(check_b.notes),
            "trade_legal": trade_legal,
            "disclaimer": (
                "Covers salary rules only, using the tier, cap room and exceptions you entered. It does not check "
                "no-trade clauses, recently signed players, roster limits, pick rules or payroll against a hard cap."
            ),
        },
        "meta": {
            "league_year": ly,
            "trade_value_blend": "62% talent / 38% contract value (on-court vs deal shape)",
            "ml_scores_loaded": ml_scores_loaded,
            "ml_model_note": (
                "ml_value_score is from an offline model predicting PIE (NBA.com Player Impact Estimate) from "
                "box/minutes/salary features, pulled toward replacement level for low-minute players; "
                "see artifacts/ml_metrics.json. Not live inference."
            ),
            "trade_value_hybrid_note": (
                "trade_value_hybrid = 50% heuristic trade_value_score + 50% ml_value_score when ML row exists."
            ),
        },
        "trade_value": {
            "team_a_total": round(tv_a, 2),
            "team_b_total": round(tv_b, 2),
            "team_a_from_players": round(tv_a_players, 2),
            "team_b_from_players": round(tv_b_players, 2),
            "team_a_from_picks": round(tv_a_picks, 2),
            "team_b_from_picks": round(tv_b_picks, 2),
            "surplus_for_team_a": round(tv_a - tv_b, 2),
            **(
                {
                    "team_a_total_ml": round(tv_a_ml, 2),
                    "team_b_total_ml": round(tv_b_ml, 2),
                    "team_a_from_players_ml": round(tv_a_ml_players, 2),
                    "team_b_from_players_ml": round(tv_b_ml_players, 2),
                    "surplus_for_team_a_ml": round(tv_a_ml - tv_b_ml, 2),
                }
                if ml_scores_loaded
                else {}
            ),
        },
        "charts": {
            "bar": {
                "labels": bar_labels,
                "colors": bar_colors,
                "metrics": bar_metrics,
            },
            "radar": {"labels": RADAR_LABELS, "series": radar_series},
        },
        "verdict": verdict,
        "verdict_ml": verdict_ml,
        "balance_suggestions": balance_suggestions,
    }
