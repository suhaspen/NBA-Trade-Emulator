from __future__ import annotations

import os
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from datetime import date
from pathlib import Path
from string import ascii_lowercase
from typing import Any

import numpy as np
import pandas as pd

from cap_sheet import DATA, team_cap_inputs
from cash_rights import resolve_rights
from cba_rules import (
    APRONS_MM,
    CUSHION_MM,
    RULES,
    CapException,
    Route,
    SideCheck,
    apply_hard_cap,
    check_side,
    make_exception,
    min_outgoing_mm,
    tier_after,
)
from picks import OWNERSHIP_AS_OF, normalize_team, resolve_pick, suggest_picks
from trade_rules import _day, cash_hard_caps, check_trade_rules
from trade_salary import BONUS_SOURCE, is_one_year_minimum, load_terms, trade_bonus_mm
from value_stats import (
    MINIMUM_SALARY_MM,
    NET_RATING_PRIOR_MINUTES,
    ROUGH_IMPACT,
    absent_players,
    adjusted_net_rating,
    adjusted_pie,
    impact_for_minutes,
    require_value_columns,
    shrink_to_replacement,
    total_minutes,
    worth_mm,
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
# One per team in the trade, so this also sets how many teams a trade can have.
PACKAGE_COLORS = ["#0891b2", "#4f46e5", "#d97706", "#059669", "#e11d48", "#7c3aed", "#65a30d", "#0284c7"]
MAX_TEAMS = len(PACKAGE_COLORS)
# A gap in trade value smaller than this is treated as even.
EVEN_MARGIN = 5.0

# Players offered to fix a salary problem are small additions: a modest salary, and a trade value that
# would not tip an even trade by itself. The salary limit is a judgement call, about a mid-level deal.
MAX_FIXES = 3
MAX_FIX_SALARY_MM = 15.0

# Contract surplus counts up to this much either way, so one extreme deal does not squeeze
# everyone else's contract score together.
MAX_SURPLUS_MM = 50.0
# Young players go on to do more than their rating so far suggests. Each year under GROWTH_ENDS_AT adds
# this many points of impact when valuing a player. See ml/growth_test.py.
GROWTH_PER_YEAR, GROWTH_ENDS_AT, MAX_GROWTH_YEARS = 0.3, 24.0, 5.0
# The most a contract can add to or take off a player's value. Overpaying hurts more because it
# uses up cap room, while a bargain still needs minutes to matter. Both are judgement calls.
MAX_CONTRACT_BONUS = 0.15
MAX_CONTRACT_PENALTY = 0.25
# Value rises faster than talent: teams pay far more for one star than for several role players,
# and give bench players away for little. Chosen with PICK_SCALE on real trades, see backtest/values.py.
VALUE_CURVE = 2.5
# Impact points per point scored above average per 36 minutes. The impact estimate gives scoring little
# credit beyond PIE, and well-known scorers sat far below where expert lists and a fan's picks between 30 pairs of players put them.
# A judgement call: past seasons have no points on file, so it cannot be tested on what came next.
SCORING_CREDIT, SCORING_PRIOR_MINUTES = 0.1, 300.0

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
    return Path(env).resolve() if env else DATA / "ml_player_scores.csv"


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


def _impact_by_player(df: pd.DataFrame) -> pd.Series:
    """Ratings from ml/player_impact.py, NaN for anyone not in the file."""
    path = DATA / "player_impact.csv"
    if "player_id" not in df.columns or not path.is_file():
        return pd.Series(np.nan, index=df.index)
    ratings = pd.read_csv(path).set_index("player_id")["impact"]
    return pd.to_numeric(df["player_id"], errors="coerce").map(ratings)


def scoring_credit(df: pd.DataFrame, minutes: pd.Series) -> pd.Series:
    """Impact points added for scoring more than average per 36 minutes, or taken off for less.

    Teams and fans pay for scoring beyond what the impact estimate gives it. Averages over few
    minutes are pulled toward the league's.
    """
    per_36 = _safe_series(df, "pts") / _safe_series(df, "min_per_game").clip(lower=1.0) * 36.0
    played = minutes.fillna(0.0)
    if played.sum() <= 0:
        return pd.Series(0.0, index=df.index)
    above = per_36.fillna(0.0) - float(np.average(per_36.fillna(0.0), weights=played))
    return SCORING_CREDIT * above * played / (played + SCORING_PRIOR_MINUTES)


def load_forecasts() -> pd.DataFrame | None:
    """Experimental forecasts from ml/forecast_current.py, by player_id; None if missing.

    Shown beside a trade only. Nothing here may feed a value, total or verdict.
    """
    env = os.environ.get("TRADE_EMULATOR_FORECASTS")
    path = Path(env) if env else DATA / "player_forecasts.csv"
    if not path.is_file():
        return None
    df = pd.read_csv(path)
    return df.set_index("nba_id") if "nba_id" in df.columns else None


def _forecast(forecasts: pd.DataFrame | None, player_id: Any) -> dict[str, Any] | None:
    """One player's forecast seasons, or None if there is no forecast for him."""
    if forecasts is None or player_id is None or pd.isna(player_id) or int(player_id) not in forecasts.index:
        return None
    row = forecasts.loc[int(player_id)]
    years = sorted(int(c.removeprefix("forecast_")) for c in row.index if c.startswith("forecast_"))
    seasons = [
        {
            "season": f"{y - 1}-{y % 100:02d}",
            "rating": _finite_or_none(row[f"forecast_{y}"]),
            "chance_of_regular_role": _finite_or_none(row.get(f"plays_{y}")),
        }
        for y in years
    ]
    if all(s["rating"] is None for s in seasons):
        return None
    start = int(row["starts_from"])
    return {"starts_from": f"{start - 1}-{start % 100:02d}", "seasons": seasons}


def age_multiplier(age: pd.Series) -> pd.Series:
    """+15% at 22 or younger, then 1.8 points less for each year."""
    return (1.15 - (age - 22) * 0.018).clip(0.55, 1.15)


def enrich_player_pool(raw: pd.DataFrame) -> pd.DataFrame:
    """
    Add salary_mm, health, age curve, impact, contract_surplus_mm, trade_value_score.

    ``salary_mm`` is NaN when the salary is unknown. Nobody plays for $0, so a blank or
    non-positive cell means the contract was never found, not that the player is free.
    """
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

    sal = _safe_series(df, "salary_2023_24", np.nan)
    df["salary_mm"] = sal.where(sal > 0) / 1_000_000.0

    gp = _safe_series(df, "games_played", 0.0)
    df["health_score"] = (gp / 82.0).clip(0, 1)

    age = _safe_series(df, "age", 26.0)
    df["age_multiplier"] = age_multiplier(age)

    rough = (
        ROUGH_IMPACT["base"]
        + ROUGH_IMPACT["pie_adj"] * df["pie_adj"]
        + ROUGH_IMPACT["net_rating_adj"] * df["net_rating_adj"]
    )
    df["impact"] = _impact_by_player(df).fillna(rough)
    rating = df["impact"] + scoring_credit(df, minutes)
    df["worth_mm"] = worth_mm(rating, _safe_series(df, "min_per_game"), df["salary_mm"])
    # Part-season pay below the minimum is priced as a minimum deal. Unknown salaries stay
    # NaN here and take the pool median below, i.e. a neutral contract.
    surplus = df["worth_mm"] - df["salary_mm"].clip(lower=MINIMUM_SALARY_MM)
    med = float(surplus.median(skipna=True)) if surplus.notna().any() else 0.0
    df["contract_surplus_mm"] = surplus.fillna(med)

    def _norm(s: pd.Series) -> pd.Series:
        lo, hi = float(s.min()), float(s.max())
        if hi - lo < 1e-9:
            return pd.Series(0.5, index=s.index)
        return (s - lo) / (hi - lo)

    # On-court value vs contract / durability — reported separately + blended
    role_impact = impact_for_minutes(rating, _safe_series(df, "min_per_game"))
    talent_comp = _norm(role_impact)
    tmax = float(talent_comp.max()) or 1.0
    df["talent_score"] = (100.0 * talent_comp / tmax).clip(0, 100)

    # 50 is a fair contract; each $1M of surplus moves it by one point.
    surplus_mm = df["contract_surplus_mm"].clip(-MAX_SURPLUS_MM, MAX_SURPLUS_MM)
    df["contract_value_score"] = 50.0 + surplus_mm * 50.0 / MAX_SURPLUS_MM

    # A contract scales what a player is worth on court; it cannot replace it.
    share = surplus_mm / MAX_SURPLUS_MM
    contract_factor = 1.0 + MAX_CONTRACT_BONUS * share.clip(lower=0.0) + MAX_CONTRACT_PENALTY * share.clip(upper=0.0)
    # Impact points still to come, on the talent scale of 0 to 100.
    per_point = 100.0 / ((float(role_impact.max()) - float(role_impact.min())) or 1.0)
    growth = GROWTH_PER_YEAR * (GROWTH_ENDS_AT - age).clip(0.0, MAX_GROWTH_YEARS) * per_point
    aged = (df["talent_score"] + growth) * df["age_multiplier"]
    value = (aged / (float(aged.max()) or 1.0)) ** VALUE_CURVE * contract_factor
    df["trade_value_score"] = (100.0 * value / (float(value.max()) or 1.0)).clip(0, 100)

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
    path = Path(csv_path) if csv_path else DATA / "players.csv"
    if not path.exists():
        raise FileNotFoundError(
            f"Player data not found at {path}. Add a CSV (see data/players.csv) or set TRADE_EMULATOR_DATA."
        )
    raw = pd.read_csv(path)
    if "player_name" not in raw.columns:
        raise ValueError("CSV must include player_name column")
    if {"player_id", "team", "games_played"} <= set(raw.columns):
        raw = pd.concat([raw, absent_players(raw, path)], ignore_index=True)
    note = path.with_name("unknown_salaries.csv")
    return drop_off_roster(mark_two_way(enrich_player_pool(raw), note), note)


def _noted_players(pool: pd.DataFrame, unknown_path: Path, reason_prefix: str) -> pd.Series:
    """True for pool rows that unknown_salaries.csv lists with a reason starting this way."""
    if not unknown_path.is_file():
        return pd.Series(False, index=pool.index)
    u = pd.read_csv(unknown_path)
    u = u[u["reason"].astype(str).str.startswith(reason_prefix)]
    found = set(zip(u["player_name"], u["team"]))
    return pd.Series([k in found for k in zip(pool["player_name"], pool["team"])], index=pool.index, dtype=bool)


def drop_off_roster(pool: pd.DataFrame, unknown_path: Path) -> pd.DataFrame:
    """Leave out players who are no longer under contract, since a team cannot trade them."""
    return pool[~_noted_players(pool, unknown_path, "off roster")].reset_index(drop=True)


def mark_two_way(pool: pd.DataFrame, unknown_path: Path) -> pd.DataFrame:
    """Flag players that merge_bref_salaries.py found on a two-way contract."""
    pool = pool.copy()
    two_way = _noted_players(pool, unknown_path, "two-way")
    if "contract_type" in pool.columns:
        two_way |= pool["contract_type"].eq("two-way")
    pool["two_way"] = two_way & pool["salary_mm"].isna()
    return pool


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
        if not nk:  # Nothing left to search for, which would match everyone.
            raise ValueError(f"Player not found: {query!r}")
        work["_nk"] = work["player_name"].apply(normalize_name)
        mask = work["_nk"].str.contains(re.escape(nk), case=False, na=False, regex=True)
        sub = work.loc[mask].drop(columns=["_nk"], errors="ignore")
    else:
        sub = pool.loc[mask]
    if sub.empty:
        raise ValueError(f"Player not found: {query!r}")
    if team_hint and "team" in sub.columns:
        tm = sub["team"].map(_team_key) == _team_key(team_hint)
        if tm.any():
            sub = sub.loc[tm]
    return sub.iloc[0]


def _team_key(label: Any) -> str:
    """Team code for comparing teams, so BKN and BRK match; other labels compare as typed."""
    text = str(label or "").strip().upper()
    return normalize_team(text) or text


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
    contract_val = _norm100(float(player_row["contract_surplus_mm"]), pool["contract_surplus_mm"])
    longevity_raw = float(player_row["age_multiplier"]) * float(player_row["health_score"])
    pool_long = pool["age_multiplier"] * pool["health_score"]
    longevity = _norm100(longevity_raw, pool_long)
    return [scoring, playmaking, defense, efficiency, contract_val, longevity]


def _finite_or_none(value: Any) -> float | None:
    """Float, or None for missing/NaN, so unknown values survive JSON encoding."""
    if value is None or pd.isna(value):
        return None
    return float(value)


def _rounded(value: Any) -> float | None:
    known = _finite_or_none(value)
    return None if known is None else round(known, 2)


def _apply_salary(row: dict[str, Any], match_salary_mm: float | None) -> None:
    """Set cap hit and matching salary on a resolved player; None means unknown."""
    base_mm = _finite_or_none(row.get("salary_mm"))
    row["salary_mm"] = base_mm
    # A two-way contract has no cap hit, so it needs no matching salary or exception:
    # https://www.hoopsrumors.com/2023/08/hoops-rumors-glossary-two-way-contract.html
    row["two_way"] = base_mm is None and bool(row.get("two_way"))
    default_mm = 0.0 if row["two_way"] else base_mm
    row["aggregation_salary_mm"] = float(match_salary_mm) if match_salary_mm is not None else default_mm
    if base_mm is None:
        # Contract length comes from the same source row, so it is unknown too.
        row["contract_years_remaining"] = None


def _apply_trade_terms(row: dict[str, Any], own_figure: bool, league_year: int, day: date) -> None:
    """
    Set what the player counts for on the team getting him, which can differ from the team sending him.

    ``trade_bonus_mm`` is kept apart because the player can give it up. A salary typed in by the
    caller (``own_figure``) is used for both teams as it is.
    """
    row["incoming_salary_mm"], row["trade_bonus_mm"] = row["aggregation_salary_mm"], 0.0
    terms = load_terms().get((league_year, normalize_name(str(row["player_name"]))))
    if own_figure or terms is None or row["salary_mm"] is None:
        return
    if terms["kind"] == "new_extension":
        row["incoming_salary_mm"] = float(terms["incoming_mm"])
    else:
        row["trade_bonus_mm"] = trade_bonus_mm(terms, day)
    row["salary_terms_check"] = terms["check"]


def _text_or_none(value: Any) -> str | None:
    return value if isinstance(value, str) else None


def _unknown_salary_names(rows: list[dict[str, Any]]) -> list[str]:
    return [str(r["player_name"]) for r in rows if r["aggregation_salary_mm"] is None]


def _resolve_held_pick(pick_id: str, team: str, league_year: int, day: date | None) -> dict[str, Any]:
    """Resolve a pick, rejecting a real pick offered by an NBA team that does not hold it."""
    pick = resolve_pick(pick_id, league_year=league_year, today=day)
    code = normalize_team(team)
    if pick["holder"] and code and pick["holder"] != code:
        raise ValueError(f"{team} does not hold pick {pick_id!r}; {pick['holder']} does.")
    return pick


def _pick_tip(team: str, bundle: list[dict[str, Any]]) -> str:
    """One or two sentences on the picks ``team`` could add to cover a trade-value gap."""
    if normalize_team(team) is None:
        return (
            f"{team} could add draft picks worth roughly that margin. "
            "Use an NBA team code as the side label to see which picks that team can trade."
        )
    if not bundle:
        return (
            f"No first-round pick {team} can clearly trade fits this gap. Consider a second-round "
            "pick, a swap or a player instead (this app does not track who owns seconds)."
        )
    names = ", ".join(p["label"] for p in bundle)
    total = sum(p["trade_value"] for p in bundle)
    return (
        f"{team} could add: {names} (~{total:.1f} points; pick ownership as of "
        f"{OWNERSHIP_AS_OF.isoformat()})."
    )


def _salary_suggestion(
    label: str,
    outgoing_mm: float,
    incoming_mm: float,
    check: SideCheck,
    bracket: str | None,
    league_year: int,
) -> dict[str, str]:
    """Explain why one side fails salary matching and what would fix it."""
    if check.routes[0].rule == "hard_cap":
        added, room = check.routes[0].salary_mm, check.routes[0].limit_mm or 0.0
        return {
            "category": "salary",
            "title": f"{label} would go over its hard cap",
            "detail": (
                f"{label} adds ${added:.1f}M in this trade but has only ${room:.1f}M of room under its hard cap. "
                f"Send {_advice(added - room)} more or take back that much less."
            ),
        }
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
        f"but ${incoming_mm:.1f}M is coming in ({_about(over)} over). "
        f"Take back {_advice(over)} less or send {_advice(more_out)} more. "
        "Cap room or an exception could also cover it, if entered."
    )
    if not check.band.can_aggregate:
        detail += " Each incoming player must also fit under one outgoing player's salary."
    return {
        "category": "salary",
        "title": f"{label} takes back too much salary ({check.band.short_label})",
        "detail": detail,
    }


def _about(amount_mm: float) -> str:
    """An approximate amount that never rounds a real gap to nothing."""
    return f"~${amount_mm:.1f}M" if amount_mm >= 0.05 else "less than $0.1M"


def _advice(amount_mm: float) -> str:
    """How much to change, never rounded down to nothing."""
    return f"~${max(amount_mm, 0.1):.1f}M"


def _tier(side: dict[str, Any], added_mm: float, league_year: int) -> tuple[str, str | None, bool]:
    """
    Tier after the trade, a note on how it was worked out when the caller left it to us, and
    whether it was only assumed.
    """
    chosen = side.get("salary_bracket") or "below_first_apron"
    if chosen != "auto":
        return chosen, None, False
    room = side.get("first_apron_room_mm")
    if room is None:
        return "below_first_apron", "Tier: assumed below the first apron, because no apron room was entered.", True
    left = room - added_mm
    where = f"${abs(left):.1f}M {'under' if left >= 0 else 'over'} the first apron"
    note = f"Tier: about {where} after this trade, from the room entered."
    return tier_after(room, added_mm, league_year), note, False


def _apron_salary_mm(side: dict[str, Any], added_mm: float, league_year: int) -> float | None:
    """
    Salary counted against the aprons once ``added_mm`` is added, from the room ``_tier`` works from.

    None without that room, or for a season whose apron is not published.
    """
    room = side.get("first_apron_room_mm")
    if room is None or league_year not in APRONS_MM:
        return None
    return round(APRONS_MM[league_year][0] - room + added_mm, 3)


def _added_mm(sent: list[dict[str, Any]], received: list[dict[str, Any]], with_bonuses: bool = False) -> float:
    """
    Known salary a team adds, for its apron position.

    This counts what players are paid this season, not the average used to match a new extension.
    """
    bonuses = sum(r["trade_bonus_mm"] for r in received) if with_bonuses else 0.0
    got, gone = (sum(r["aggregation_salary_mm"] or 0.0 for r in rows) for rows in (received, sent))
    return got - gone + bonuses


def _exceptions_used(check: SideCheck, exceptions: list[CapException]) -> list[int | None]:
    """
    For each route, the position of the exception it used; None if it used none.

    A route's limit is its exception's amount, plus the cushion a trade exception gets below the
    first apron. Equal exceptions are used in the order given.
    """
    left = list(enumerate(exceptions))

    def used(route: Route) -> int | None:
        for i, (position, e) in enumerate(left):
            cushion = CUSHION_MM if e.kind == "trade_exception" and check.band.expanded else 0.0
            if e.rule == route.rule and route.limit_mm == e.amount_mm + cushion:
                del left[i]
                return position
        return None

    return [used(route) for route in check.routes]


def _exception_state(spec: dict[str, Any], day: date, decided: bool, used: bool, block: str | None) -> dict[str, Any]:
    """Whether the trade uses an exception the caller sent, could use it, or cannot and why."""
    if _expired(spec, day):
        state, reason = "blocked", f"Expires {_day(spec['expires'])}, before the trade on {_day(day)}."
    elif not decided:
        # The tier and the routes are not certain either.
        state, reason = None, "Not decided, because a salary is not on file."
    elif block:
        state, reason = "blocked", block
    else:
        state, reason = "used" if used else "available", None
    return {"id": spec.get("id"), "kind": spec["kind"], "state": state, "reason": reason}


def _expired(spec: dict[str, Any], day: date) -> bool:
    """An exception can still be used on the day it expires."""
    return spec.get("expires") is not None and spec["expires"] < day


def _check_team(
    side: dict[str, Any],
    sent: list[dict[str, Any]],
    received: list[dict[str, Any]],
    league_year: int,
    day: date,
    with_bonuses: bool = False,
) -> tuple[SideCheck, list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Run the salary rules for one team on ``day``. Describe each rule its verdict rests on, and
    the state of each exception sent.

    Players whose salary is unknown are left out, so the caller must treat the result as undecided.
    ``with_bonuses`` adds the trade bonuses of the players coming in.
    """
    decided = not _unknown_salary_names(sent + received)
    sent = [r for r in sent if r["aggregation_salary_mm"] is not None]
    received = [r for r in received if r["aggregation_salary_mm"] is not None]
    specs = side.get("exceptions") or []
    exceptions = [
        make_exception(e["kind"], e.get("amount_mm"), league_year, bool(e.get("prior_season"))) for e in specs
    ]
    live = [i for i, e in enumerate(specs) if not _expired(e, day)]
    check = check_side(
        [float(r["aggregation_salary_mm"]) for r in sent],
        [r["incoming_salary_mm"] + (r["trade_bonus_mm"] if with_bonuses else 0.0) for r in received],
        side.get("salary_bracket"),
        league_year,
        cap_room_mm=side.get("cap_room_mm"),
        exceptions=[exceptions[i] for i in live],
        minimum={i for i, r in enumerate(received) if r["minimum_contract"]},
    )
    if side.get("hard_cap") and side.get("first_apron_room_mm") is not None:
        added_mm = _added_mm(sent, received, with_bonuses)
        check = apply_hard_cap(
            check, len(received), added_mm, side["first_apron_room_mm"], side["hard_cap"], league_year
        )
    # Positions in specs, which still has the expired ones.
    used = [None if i is None else live[i] for i in _exceptions_used(check, [exceptions[i] for i in live])]
    blocks = dict(zip(live, check.exception_blocks, strict=True))
    states = [_exception_state(e, day, decided, i in used, blocks.get(i)) for i, e in enumerate(specs)]
    rules = []
    for route, position in zip(check.routes, used, strict=True):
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
                "exception_id": None if position is None else specs[position].get("id"),
            }
        )
    return check, rules, states


def _rule_side(
    side: dict[str, Any],
    label: str,
    sent: list[dict[str, Any]],
    picks: list[tuple[str, str]],
    check: SideCheck,
    league_year: int,
    bonus_check: dict[str, str] | None = None,
) -> dict[str, Any]:
    """What the non-salary rules need to know about one team."""
    size = side.get("standard_players")
    if size is None:
        size = (team_cap_inputs(label, league_year) or {}).get("standard_players")
    salaried = [r for r in sent if r["aggregation_salary_mm"]]
    return {
        "label": label,
        "salary_checks": [bonus_check] if bonus_check else [],
        "players": sent,
        "picks": picks,
        "standard_players": size,
        "combines": len(salaried) > 1 and any(r.rule in ("aggregated_tpe", "expanded_tpe") for r in check.routes),
    }


def _rule_names(rules: list[dict[str, Any]]) -> str:
    return " + ".join(dict.fromkeys(r["name"].lower() for r in rules))


@dataclass
class _Side:
    """One team in the trade: what it was asked to send, what it gets, and how it fares."""

    key: str  # "team_a", "team_b", ... in the order given; prefixes this team's fields in the result
    label: str
    spec: dict[str, Any]
    players: list[dict[str, Any]] = field(default_factory=list)
    picks: list[dict[str, Any]] = field(default_factory=list)
    got_players: list[dict[str, Any]] = field(default_factory=list)
    got_picks: list[dict[str, Any]] = field(default_factory=list)
    # Cash and draft rights. Kept apart because they carry no salary and no trade value.
    extras: list[dict[str, Any]] = field(default_factory=list)
    got_extras: list[dict[str, Any]] = field(default_factory=list)
    radar: list[list[float]] = field(default_factory=list)
    # Filled in by _check_salaries.
    check: SideCheck | None = None
    ok: bool | None = None
    rules: list[dict[str, Any]] = field(default_factory=list)
    exceptions: list[dict[str, Any]] = field(default_factory=list)
    tier_note: str | None = None
    tier_assumed: bool = False
    tier_chosen: bool = False
    # Salary counted against the aprons. None when not known.
    apron_before_mm: float | None = None
    apron_after_mm: float | None = None
    # Set when the trade only works for this team if a player gives up his trade bonus.
    bonus_check: dict[str, str] | None = None

    @property
    def outgoing_mm(self) -> float:
        """Known salaries only."""
        return sum(r["aggregation_salary_mm"] or 0.0 for r in self.players)

    @property
    def incoming_mm(self) -> float:
        """What the players coming in count for when matching salary, before any trade bonus."""
        return sum(r["incoming_salary_mm"] or 0.0 for r in self.got_players)

    @property
    def unknown_salaries(self) -> list[str]:
        return _unknown_salary_names(self.players)

    @property
    def hard_cap_after(self) -> str | None:
        """The strictest hard cap the team is under if the trade happens, as far as is known."""
        caps = {self.spec.get("hard_cap"), *(r["hard_cap"] for r in self.rules)}
        cash_mm = sum(r["amount_mm"] for r in self.extras if r["asset_type"] == "cash")
        if cash_hard_caps(cash_mm, self.spec["salary_bracket"] == "second_apron"):
            caps.add("second")
        # Rules name the apron in full ("first apron"); requests send only "first".
        return next((cap for cap in ("first", "second") if caps & {cap, f"{cap} apron"}), None)


def _build_sides(teams: list[dict[str, Any]]) -> list[_Side]:
    if len(teams) > MAX_TEAMS:
        raise ValueError(f"A trade can have at most {MAX_TEAMS} teams.")
    sides = [
        _Side(f"team_{ascii_lowercase[i]}", team.get("label") or f"Team {ascii_lowercase[i].upper()}", team)
        for i, team in enumerate(teams)
    ]
    seen: set[str] = set()
    for side in sides:
        key = _team_key(side.label)
        # Two unnamed sides can still be told apart, but destinations need distinct names.
        if key in seen and (len(sides) > 2 or normalize_team(key)):
            raise ValueError(f"{side.label} is in this trade twice.")
        seen.add(key)
    return sides


def _destination(sides: list[_Side], sender: _Side, to: str | None, what: str) -> _Side:
    """The team an asset goes to. With two teams it can only be the other one."""
    others = [s for s in sides if s is not sender]
    if not to:
        if len(others) == 1:
            return others[0]
        raise ValueError(f"Choose which team gets {what} from {sender.label}.")
    hit = next((s for s in others if _team_key(s.label) == _team_key(to)), None)
    if hit is None:
        raise ValueError(f"{what} cannot go from {sender.label} to {to}: choose another team in this trade.")
    return hit


def _asset_row(kind: str, name: str, side: _Side, to: _Side, color: str, **fields: Any) -> dict[str, Any]:
    """A result row for anything but a player. ``fields`` fills in what this kind of asset has."""
    unused = (
        "age", "contract_years_remaining", "pts", "ast", "reb", "net_rating", "pie", "health_score",
        "contract_surplus_mm", "talent_score", "contract_value_score", "ml_value_score", "ml_pie_predicted",
    )  # fmt: skip
    return {
        **dict.fromkeys(unused),
        "asset_type": kind,
        "player_name": name,
        "team": side.label,
        "salary_mm": None,
        "trade_value_score": None,
        "trade_value_hybrid": None,
        "side": side.label,
        "to": to.label,
        "chart_color": color,
        "short_label": name[:28],
        **fields,
    }


def _add_players(sides: list[_Side], pool: pd.DataFrame, league_year: int, day: date) -> None:
    """Resolve every player and hand him to the team that gets him."""
    sent_by: dict[Any, str] = {}
    count = 0
    for side in sides:
        for spec in side.spec.get("players") or []:
            query = spec.get("query") or spec.get("name") or ""
            # A shared name most likely means the player on the team sending him.
            row = find_player_row(pool, query, spec.get("team") or side.label, spec.get("player_id"))
            name = str(row["player_name"])
            if row.name in sent_by:
                who = sent_by[row.name]
                raise ValueError(
                    f"{name} is listed twice by {who}."
                    if who == side.label
                    else f"{name} cannot be sent by both {who} and {side.label}."
                )
            sent_by[row.name] = side.label
            to = _destination(sides, side, spec.get("to"), name)
            d = row.to_dict()
            _apply_salary(d, spec.get("match_salary_mm"))
            _apply_trade_terms(d, spec.get("match_salary_mm") is not None, league_year, day)
            d.update(
                minimum_contract=bool(spec.get("minimum_contract"))
                or is_one_year_minimum(d["salary_mm"], d["contract_years_remaining"], league_year),
                agrees_to_trade=bool(spec.get("agrees_to_trade")),
                asset_type="player",
                side=side.label,
                to=to.label,
                chart_color=CHART_PALETTE[count % len(CHART_PALETTE)],
                short_label=name[:24],
            )
            side.players.append(d)
            side.radar.append(radar_dimensions(row, pool))
            to.got_players.append(d)
            count += 1


def _add_picks(sides: list[_Side], league_year: int, day: date | None) -> None:
    count = sum(len(s.players) for s in sides)
    for side in sides:
        held: set[str] = set()
        for item in side.spec.get("picks") or []:
            pick_id, to_label = (item["id"], item.get("to")) if isinstance(item, dict) else (item, None)
            pick = _resolve_held_pick(pick_id, side.label, league_year, day)
            if pick["holder"]:
                if pick_id in held:
                    raise ValueError(f"{side.label} is sending {pick['label']} twice.")
                held.add(pick_id)
            to = _destination(sides, side, to_label, pick["label"])
            row = _asset_row(
                "pick",
                pick["label"],
                side,
                to,
                CHART_PALETTE[count % len(CHART_PALETTE)],
                pick_id=pick["id"],
                salary_mm=0.0,
                trade_value_score=pick["trade_value"],
                trade_value_hybrid=float(pick["trade_value"]),
            )
            side.picks.append(row)
            to.got_picks.append(row)
            count += 1


def _add_extras(sides: list[_Side]) -> None:
    """Hand over cash and draft rights."""
    for side in sides:
        rows = []
        held: set[str] = set()
        for item in side.spec.get("draft_rights") or []:
            rights = resolve_rights(item["id"], side.label)
            if rights["id"] in held:
                raise ValueError(f"{side.label} is sending {rights['label']} twice.")
            held.add(rights["id"])
            to = _destination(sides, side, item.get("to"), rights["label"])
            rows.append((to, "rights", rights["label"], {"draft_year": rights["draft_year"]}))
        for item in side.spec.get("cash") or []:
            amount = float(item["amount_mm"])
            if not 0 < amount < float("inf"):
                raise ValueError(f"{side.label}: enter a cash amount above zero.")
            name = f"${amount:.3f}".rstrip("0").rstrip(".") + "M in cash"
            rows.append((_destination(sides, side, item.get("to"), name), "cash", name, {"amount_mm": amount}))
        for to, kind, name, fields in rows:
            row = _asset_row(kind, name, side, to, "#94a3b8", **fields)
            side.extras.append(row)
            to.got_extras.append(row)


def _bonus_check(side: _Side, league_year: int, day: date) -> dict[str, str] | None:
    """A condition if the team can match salary only when trade bonuses are given up."""
    paid = [r for r in side.got_players if r["trade_bonus_mm"] >= 0.005]
    if not paid or _unknown_salary_names(side.players + side.got_players):
        return None

    def fits(with_bonuses: bool) -> bool:
        added = _added_mm(side.players, side.got_players, with_bonuses)
        spec = {**side.spec, "salary_bracket": _tier(side.spec, added, league_year)[0]}
        return _check_team(spec, side.players, side.got_players, league_year, day, with_bonuses)[0].ok

    if fits(True) or not fits(False):
        return None
    names = " and ".join(f"{r['player_name']} (about ${r['trade_bonus_mm']:.1f}M)" for r in paid)
    doubts = "".join(f" Check: {r['salary_terms_check']}." for r in paid if r["salary_terms_check"])
    return {
        "rule": "Trade bonus",
        "status": "condition",
        "detail": f"{side.label} can fit this trade only if some or all of the trade bonus is given up by {names}.{doubts}",
        "source": BONUS_SOURCE,
    }


def _check_salaries(sides: list[_Side], league_year: int, day: date) -> bool | None:
    """Run every team's salary rules. None if any team is undecided and none fails."""
    for side in sides:
        added = _added_mm(side.players, side.got_players)
        bracket, side.tier_note, side.tier_assumed = _tier(side.spec, added, league_year)
        # Read before the tier replaces "auto". A tier left out counts as chosen, as _tier uses its default.
        side.tier_chosen = side.spec.get("salary_bracket") != "auto"
        side.apron_before_mm = _apron_salary_mm(side.spec, 0.0, league_year)
        side.bonus_check = _bonus_check(side, league_year, day)
        side.spec = {**side.spec, "salary_bracket": bracket}
        side.check, side.rules, side.exceptions = _check_team(
            side.spec, side.players, side.got_players, league_year, day
        )
        side.ok = side.check.ok
        side.apron_after_mm = _apron_salary_mm(side.spec, added, league_year)
        if _unknown_salary_names(side.players + side.got_players):
            # The check ran on known salaries only, so it decides nothing.
            side.ok, side.rules, side.apron_after_mm = None, [], None
            if not side.tier_assumed and not side.tier_chosen:
                # Nor is the tier known, or what it rules out.
                side.tier_note, side.check = None, replace(side.check, notes=())
    results = {s.ok for s in sides}
    return False if False in results else None if None in results else True


def _value(rows: list[dict[str, Any]], column: str = "trade_value_score") -> float:
    """Total value of some players or picks, using trade_value_score where ``column`` is missing."""
    total = 0.0
    for r in rows:
        v = _finite_or_none(r.get(column))
        total += float(r["trade_value_score"]) if v is None else v
    return total


def _net_value(side: _Side, column: str = "trade_value_score") -> float:
    """Trade value the team gets minus what it sends."""
    return _value(side.got_players + side.got_picks, column) - _value(side.players + side.picks, column)


def _unknown_names(sides: list[_Side]) -> list[str]:
    return [name for s in sides for name in s.unknown_salaries]


def build_balance_suggestions(
    sides: list[_Side], league_year: int, pick_day: date | None = None
) -> list[dict[str, Any]]:
    """
    Actionable (but simplified) ideas when salary or trade value is lopsided.
    Real trades need CBA nuance (exceptions, hard caps, STs, etc.).

    An idea that names exact picks also has an ``action`` a client can apply. ``pick_day`` is the day
    that decides which drafts are over, as when the trade's own picks were resolved.
    """
    out: list[dict[str, Any]] = []
    unknown = _unknown_names(sides)
    if unknown:
        out.append(
            {
                "category": "salary",
                "title": "Salary check not possible" if all(s.ok is None for s in sides) else "Salary check incomplete",
                "detail": (
                    f"No salary on file for {', '.join(unknown)}. The totals shown leave them out, so "
                    f"{', '.join(s.label for s in sides if s.ok is None)} can be neither passed nor failed."
                ),
            }
        )
    for s in sides:
        if s.ok is False:
            bracket = s.spec["salary_bracket"]
            out.append(_salary_suggestion(s.label, s.outgoing_mm, s.incoming_mm, s.check, bracket, league_year))

    net = {s.key: _net_value(s) for s in sides}
    ahead, behind = max(sides, key=lambda s: net[s.key]), min(sides, key=lambda s: net[s.key])
    gap = min(net[ahead.key], -net[behind.key])
    lopsided = max(net[ahead.key], -net[behind.key]) > EVEN_MARGIN
    if lopsided:
        sent = [r["pick_id"] for r in ahead.picks]
        bundle = suggest_picks(ahead.label, gap, league_year=league_year, already_sent=sent, today=pick_day)
        action = {"kind": "add_picks", "from": ahead.label, "to": behind.label, "pick_ids": [p["id"] for p in bundle]}
        give = "" if len(sides) == 2 else f" to {behind.label}, which loses the most value"
        out.append(
            {
                "category": "value",
                "title": f"{ahead.label} comes out ahead by ~{net[ahead.key]:.1f} trade-value points",
                "detail": (
                    f"{_pick_tip(ahead.label, bundle)} Alternatively {ahead.label} could send a "
                    f"better player{give}, or {behind.label} could keep a pick or send a lower-value player, "
                    "if the salary rules allow."
                ),
                **({"action": action} if bundle else {}),
            }
        )
    if all(s.ok for s in sides) and not lopsided:
        shift = max(abs(s.outgoing_mm - s.incoming_mm) for s in sides)
        if shift > 15:
            out.append(
                {
                    "category": "structure",
                    "title": "Large salary imbalance but rule check passes",
                    "detail": (
                        f"One team's salary changes by ~${shift:.1f}M. It may want cash considerations (where allowed), "
                        "pick swaps, or extra minimum deals to align incentives even when salary matching works on paper."
                    ),
                }
            )
        else:
            out.append(
                {
                    "category": "general",
                    "title": "The trade is close to even",
                    "detail": (
                        "Nothing has to change to balance it. Add or take out a player or a pick, and the "
                        "answer updates."
                    ),
                }
            )
    return out


def _conditions(result: dict[str, Any]) -> list[str]:
    """What must still happen for the trade to be allowed, from an ``analyze_trade`` result."""
    rules = result["trade_rules"]
    checks = [*rules["general"], *(c for t in result["teams"] for c in rules[t["key"]])]
    return [c["detail"] for c in checks if c["status"] == "condition"]


def _fix_suggestion(row: pd.Series, sender: str, to: str, before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """Describe one confirmed addition, using the full check of the trade with it and without it."""
    name, salary = str(row["player_name"]), float(row["salary_mm"])
    known, steps = _conditions(before), _conditions(after)
    new = [d for d in steps if d not in known]
    if not steps:
        detail = "The trade then passes the rules checked."
    elif new:
        detail = f"The trade then passes the salary rules, on a condition: {' '.join(new)}"
    else:
        detail = "The trade then passes the salary rules."
    if len(steps) > len(new):
        detail += " The conditions it already has still apply."
    # The size in the verdict is the largest change of any team, which can be a loss.
    nets = {t["label"]: after["trade_value"][f"{t['key']}_net"] for t in after["teams"]}
    winner = after["verdict"]["verdict_team"]
    if winner in nets:
        detail += f" Trade value would favor {winner} by {nets[winner]:.1f} points."
    else:
        detail += " Trade value would be roughly even."
    return {
        "category": "salary_fix",
        "title": f"{sender} also sends {to} {name} (${salary:.1f}M)",
        "detail": detail,
        "action": {
            "kind": "add_players",
            "from": sender,
            "to": to,
            "players": [{"player_id": int(row["player_id"]), "player_name": name}],
        },
    }


def suggest_salary_fixes(
    pool: pd.DataFrame,
    teams: list[dict[str, Any]],
    sides: list[_Side],
    result: dict[str, Any],
    league_year: int,
    trade_date: date | None,
) -> list[dict[str, Any]]:
    """
    Up to MAX_FIXES players the team over its salary limit could each add to make the trade work.

    Every one is confirmed by running ``analyze_trade`` on the whole trade with him in it. Those that
    pass outright come before those that pass on a condition, then smaller salaries first. Empty if
    nothing works.
    """
    failing = [i for i, s in enumerate(sides) if s.ok is False]
    # One more player changes only what his team sends and another gets. That cannot help a second
    # failing team or fill in an unknown salary.
    if len(failing) != 1 or any(s.ok is None for s in sides):
        return []
    # Nor can it undo a missed deadline.
    if "player_id" not in pool.columns or any(c["status"] == "fail" for c in result["trade_rules"]["general"]):
        return []
    index = failing[0]
    sender = sides[index]
    sent = {r.get("player_id") for s in sides for r in s.players}
    small = pool[
        (pool["team"].map(_team_key) == _team_key(sender.label))
        & pool["player_id"].notna()
        & ~pool["player_id"].isin(sent)
        & (pool["salary_mm"] <= MAX_FIX_SALARY_MM)
        & (pool["trade_value_score"] <= EVEN_MARGIN)
    ].sort_values(["salary_mm", "trade_value_score"])

    found: dict[str, list[dict[str, Any]]] = {"allowed": [], "conditional": []}
    for _, row in small.iterrows():
        best: tuple[str, dict[str, Any]] | None = None
        for to in (s.label for s in sides if s is not sender):
            player = {"player_id": int(row["player_id"]), "to": to}
            spec = {**teams[index], "players": [*(teams[index].get("players") or []), player]}
            team_a, team_b, *more = [*teams[:index], spec, *teams[index + 1 :]]
            try:
                after = analyze_trade(pool, team_a, team_b, league_year, trade_date, more, salary_fixes=False)
            except ValueError:
                # With one more player there can be too many combinations to check, so it cannot be confirmed.
                break
            status = after["trade_rules"]["status"]
            if status in found and (best is None or (status, best[0]) == ("allowed", "conditional")):
                best = status, _fix_suggestion(row, sender.label, to, result, after)
            # Who gets him makes no difference to his own team's salary check.
            if status == "allowed" or after["salary"][f"{sender.key}_ok"] is False:
                break
        if best:
            found[best[0]].append(best[1])
        if len(found["allowed"]) == MAX_FIXES:
            break
    return [*found["allowed"], *found["conditional"]][:MAX_FIXES]


def build_verdict(sides: list[_Side], trade_legal: bool | None, column: str = "trade_value_score") -> dict[str, Any]:
    net = {s.key: _net_value(s, column) for s in sides}
    best = max(sides, key=lambda s: net[s.key])
    margin = max(abs(v) for v in net.values())
    if margin <= EVEN_MARGIN:
        verdict_team = "Roughly even"
        reason = (
            "The trade values are close, so neither team comes out clearly ahead."
            if len(sides) == 2
            else f"Every team gets back within {EVEN_MARGIN:.0f} points of the trade value it sends."
        )
    elif len(sides) == 2:
        verdict_team = best.label
        other = next(s for s in sides if s is not best)
        reason = (
            f"{best.label} gets {_value(other.players + other.picks, column):.1f} in trade value and sends "
            f"{_value(best.players + best.picks, column):.1f}, so it comes out {margin:.1f} points ahead."
        )
    else:
        verdict_team = best.label
        ranked = sorted(sides, key=lambda s: -net[s.key])
        nets = ", ".join(f"{s.label} {round(net[s.key], 1) + 0.0:+.1f}" for s in ranked)
        reason = f"Trade value received minus value sent: {nets}."

    bands = " / ".join(s.check.band.short_label for s in sides)
    why = " ".join(f"{s.label}: {_rule_names(s.rules)}." for s in sides if s.rules)
    if trade_legal is None:
        cap_note = f"Salary check not possible: salary unknown for {', '.join(_unknown_names(sides))}."
    elif trade_legal:
        cap_note = (
            f"{'Both sides' if len(sides) == 2 else 'All teams'} pass the salary rules for their apron tier "
            f"({bands}). {why} Still not a full CBA or BYC validation."
        )
    else:
        cap_note = (
            f"{', '.join(s.label for s in sides if s.ok is False)} would take back more salary than the rules allow "
            f"({bands}). {why} "
            "Adjust salaries (or match-salary overrides for BYC), apron tier, or use professional cap software."
        )
    if any(s.extras for s in sides):
        reason += " Cash and draft rights are not given a trade value."
    direction = {}
    if len(sides) == 2:  # the side that gives up more value than it gets
        a = net["team_a"]
        direction = {"surplus_direction": "team_a" if a < 0 else ("team_b" if a > 0 else "even")}
    return {
        **direction,
        "surplus_magnitude": round(margin, 2),
        "verdict_team": verdict_team,
        "reason": reason,
        "salary_cap_note": cap_note,
        "salary_summary": {f"{s.label}_outgoing_mm": round(s.outgoing_mm, 2) for s in sides},
    }


def _charts(sides: list[_Side], ml_scores_loaded: bool) -> dict[str, Any]:
    # Bar chart: players only; picks count in the table and totals.
    players = [r for s in sides for r in s.players]
    columns = {
        "Trade value": "trade_value_score",
        "Talent": "talent_score",
        "Contract": "contract_value_score",
        "Salary ($M)": "salary_mm",
        "Age": "age",
        "PTS": "pts",
        "AST": "ast",
        "REB": "reb",
        "Net rating (minutes-adjusted)": "net_rating_adj",
    }
    if ml_scores_loaded:
        columns |= {"ML value (0–100)": "ml_value_score", "Hybrid TV": "trade_value_hybrid"}

    radar = [
        {"label": r["short_label"], "data": dims, "color": r["chart_color"], "side": s.label}
        for s in sides
        for r, dims in zip(s.players, s.radar, strict=True)
    ]
    # What each team sends, averaged over its players.
    radar += [
        {
            "label": f"Package {s.label}",
            "data": [float(x) for x in np.mean(s.radar, axis=0)],
            "color": color,
            "side": s.label,
            "dashed": True,
        }
        for s, color in zip(sides, PACKAGE_COLORS)
        if s.radar
    ]
    return {
        "bar": {
            "labels": [r["short_label"] for r in players],
            "colors": [r["chart_color"] for r in players],
            "metrics": {name: [_finite_or_none(r.get(c)) for r in players] for name, c in columns.items()},
        },
        "radar": {"labels": RADAR_LABELS, "series": radar},
    }


def _salary_fields(side: _Side) -> dict[str, Any]:
    band, k = side.check.band, side.key
    return {
        f"{k}_bracket": side.spec["salary_bracket"],
        f"{k}_band": band.short_label,
        f"{k}_rule": band.rule,
        f"{k}_band_note": band.explanation,
        f"{k}_outgoing_mm": round(side.outgoing_mm, 2),
        f"{k}_incoming_mm": round(side.incoming_mm, 2),
        # The limit follows from what the team sends, so it is only known if that is.
        f"{k}_max_incoming_mm": None if side.unknown_salaries else round(side.check.max_incoming_mm, 2),
        f"{k}_unknown_salaries": side.unknown_salaries,
        f"{k}_apron_before_mm": side.apron_before_mm,
        f"{k}_apron_after_mm": side.apron_after_mm,
        f"{k}_tier_assumed": side.tier_assumed,
        f"{k}_tier_chosen": side.tier_chosen,
        f"{k}_hard_cap_before": side.spec.get("hard_cap"),
        f"{k}_hard_cap_after": side.hard_cap_after,
        f"{k}_ok": side.ok,
        f"{k}_rules": side.rules,
        f"{k}_exceptions": side.exceptions,
        f"{k}_notes": [*filter(None, [side.tier_note]), *side.check.notes],
    }


def _value_fields(side: _Side, ml_scores_loaded: bool) -> dict[str, float]:
    k = side.key
    out = {
        f"{k}_total": _value(side.players + side.picks),
        f"{k}_from_players": _value(side.players),
        f"{k}_from_picks": _value(side.picks),
        f"{k}_net": _net_value(side),
    }
    if ml_scores_loaded:
        ml = "ml_value_score"
        out |= {
            f"{k}_total_ml": _value(side.players + side.picks, ml),
            f"{k}_from_players_ml": _value(side.players, ml),
            f"{k}_net_ml": _net_value(side, ml),
        }
    return {name: round(v, 2) for name, v in out.items()}


def analyze_trade(
    pool: pd.DataFrame,
    team_a: dict[str, Any],
    team_b: dict[str, Any],
    league_year: int | None = None,
    trade_date: date | None = None,
    more_teams: Sequence[dict[str, Any]] = (),
    salary_fixes: bool = True,
) -> dict[str, Any]:
    """
    ``trade_date`` (today if omitted) decides which signing, consent and deadline rules apply, and
    which exceptions have expired.
    ``more_teams`` holds the third team onward. The result names teams team_a, team_b, team_c and
    so on, and lists them under ``teams``.
    ``salary_fixes`` adds players who would fix a failed salary check to ``balance_suggestions``. Each one
    offered takes another run of this function.

    team_* keys: label, salary_bracket (auto|below_first_apron|first_apron|second_apron),
    players (query, team?, player_id?, to?, match_salary_mm? for BYC/poison-pill,
    minimum_contract? for a one- or two-year minimum deal, agrees_to_trade? for a player
    who can veto it), picks (pick ids, or dicts with id and to?), cash (amount_mm, to?),
    draft_rights (id from cash_rights.py, to?), standard_players? (roster size
    before the trade), first_apron_room_mm? and hard_cap? (first|second), cap_room_mm? (all before
    the trade), exceptions? (kind, amount_mm?, prior_season?, id?,
    expires? as a date).

    ``to`` is the label of the team that gets the asset. It is required with three or more teams.
    """
    teams = [team_a, team_b, *more_teams]
    ly = int(league_year or next((t["league_year"] for t in teams if t.get("league_year")), 2025))
    day = trade_date or date.today()
    # A trade set in the future cannot use picks from drafts held before it.
    pick_day = trade_date if trade_date and trade_date > date.today() else None

    sides = _build_sides(teams)
    _add_players(sides, pool, ly, day)
    _add_picks(sides, ly, pick_day)
    _add_extras(sides)
    if len(sides) > 2:
        for s in sides:
            if not (s.players or s.picks or s.extras or s.got_players or s.got_picks or s.got_extras):
                raise ValueError(f"{s.label} neither sends nor gets anything. Add an asset or remove the team.")

    trade_legal = _check_salaries(sides, ly, day)
    trade_rules = check_trade_rules(
        [
            {
                **_rule_side(
                    s.spec, s.label, s.players, [(r["pick_id"], r["to"]) for r in s.picks], s.check, ly, s.bonus_check
                ),
                "cash": [(r["amount_mm"], r["to"]) for r in s.extras if r["asset_type"] == "cash"],
                "rights": [(r["draft_year"], r["to"]) for r in s.extras if r["asset_type"] == "rights"],
                "over_second_apron": s.spec["salary_bracket"] == "second_apron",
                "salary_known": s.ok is not None,
                "hard_cap": s.spec.get("hard_cap"),
            }
            for s in sides
        ],
        league_year=ly,
        trade_date=trade_date,
        salary_ok=trade_legal,
    )

    ml_scores_loaded = bool("ml_value_score" in pool.columns and pool["ml_value_score"].notna().any())
    all_profile = [r for s in sides for r in s.players + s.picks + s.extras]
    values = {name: v for s in sides for name, v in _value_fields(s, ml_scores_loaded).items()}
    if len(sides) == 2:
        values["surplus_for_team_a"] = -values["team_a_net"]
        if ml_scores_loaded:
            values["surplus_for_team_a_ml"] = -values["team_a_net_ml"]
    forecasts = load_forecasts()
    first_apron, second_apron = APRONS_MM.get(ly, (None, None))

    result = {
        "teams": [{"key": s.key, "label": s.label} for s in sides],
        **{f"{s.key}_label": s.label for s in sides},
        "profiles": [
            {
                "player_name": p.get("player_name"),
                "team": p.get("team"),
                "asset_type": p.get("asset_type", "player"),
                "age": p.get("age"),
                "salary_mm": p.get("salary_mm"),
                "aggregation_salary_mm": round(p["aggregation_salary_mm"], 3)
                if p.get("aggregation_salary_mm") is not None
                else None,
                # Set only where the team getting him counts him differently.
                "incoming_salary_mm": round(p["incoming_salary_mm"], 3)
                if p.get("incoming_salary_mm") != p.get("aggregation_salary_mm")
                else None,
                "trade_bonus_mm": round(p["trade_bonus_mm"], 2) if p.get("trade_bonus_mm") else None,
                "two_way": bool(p.get("two_way")),
                "stats_season": _text_or_none(p.get("stats_season")),
                "forecast": _forecast(forecasts, p.get("player_id")),
                "salary_known": p.get("asset_type") != "player" or p.get("salary_mm") is not None,
                "contract_years_remaining": p.get("contract_years_remaining"),
                "trade_value_score": _rounded(p.get("trade_value_score")),
                "ml_value_score": round(float(p["ml_value_score"]), 2)
                if p.get("ml_value_score") is not None and not pd.isna(p.get("ml_value_score"))
                else None,
                "ml_pie_predicted": round(float(p["ml_pie_predicted"]), 3)
                if p.get("ml_pie_predicted") is not None and not pd.isna(p.get("ml_pie_predicted"))
                else None,
                "trade_value_hybrid": _rounded(p.get("trade_value_hybrid")),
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
                "impact": _finite_or_none(p.get("impact")),
                "worth_mm": _finite_or_none(p.get("worth_mm")),
                "contract_surplus_mm": _finite_or_none(p.get("contract_surplus_mm")),
                "side": p.get("side"),
                "to": p.get("to"),
            }
            for p in all_profile
        ],
        "salary": {
            "league_year": ly,
            "first_apron_mm": first_apron,
            "second_apron_mm": second_apron,
            **{name: v for s in sides for name, v in _salary_fields(s).items()},
            "trade_legal": trade_legal,
            "disclaimer": (
                "This part covers salary only, using the apron room, cap room and exceptions entered. Those start from public "
                "estimates, so check them before relying on a close result."
            ),
        },
        "trade_rules": trade_rules,
        "meta": {
            "league_year": ly,
            "trade_value_blend": "talent, adjusted for age and contract (+15% to -25%), with stars counting extra",
            "ml_scores_loaded": ml_scores_loaded,
            "ml_model_note": (
                "This model predicts a player's share of what happens on the court (NBA.com's Player Impact "
                "Estimate) from his box score, minutes and salary. Players with few minutes are pulled toward the "
                "level of a replacement. The scores were worked out in advance."
            ),
            "forecast_note": (
                "Experimental, and not part of any value or verdict above. Impact in points per 100 possessions, "
                "where 0 is average. In tests on past seasons the typical miss was about 1.8 points, so small "
                "differences mean little. Players on strong teams may still look too good."
            ),
            "trade_value_hybrid_note": (
                "trade_value_hybrid = 50% heuristic trade_value_score + 50% ml_value_score when ML row exists."
            ),
        },
        "trade_value": values,
        "charts": _charts(sides, ml_scores_loaded),
        "verdict": build_verdict(sides, trade_legal),
        "verdict_ml": build_verdict(sides, trade_legal, "ml_value_score") if ml_scores_loaded else None,
        "balance_suggestions": build_balance_suggestions(sides, ly, pick_day),
    }
    if salary_fixes and trade_legal is False:
        result["balance_suggestions"] += suggest_salary_fixes(pool, teams, sides, result, ly, trade_date)
    return result
