"""
Run API: uvicorn webapp:app --reload --host 0.0.0.0 --port 8000

React UI (dev): cd frontend && npm install && npm run dev  →  http://localhost:5173 (proxies /api to :8000)

Production UI: cd frontend && npm run build  →  serves frontend/dist/ from this app when present.

Set TRADE_EMULATOR_DATA=/path/to/players.csv to use your own merged export.
Player CSV updates are picked up when the file mtime changes (no server restart needed).
"""

from __future__ import annotations

import json
import os
from datetime import date
from pathlib import Path
from typing import Annotated, Any, Literal

import pandas as pd
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from cap_sheet import DATA, team_cap_inputs
from cash_rights import cash_used, rights_held
from cba_rules import BRACKETS, EXCEPTION_MM, RULES
from picks import OWNERSHIP_AS_OF, list_frozen_picks, list_pick_options, tracked_drafts
from season_utils import nba_season_end_calendar_year, nba_season_id, season_label
from trade_logic import MAX_TEAMS, analyze_trade, load_player_pool
from trade_rules import CONSENT, SHEET_SEASON_END, active_restrictions, load_restrictions
from trade_salary import is_one_year_minimum

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIST = BASE_DIR / "frontend" / "dist"
ML_METRICS_PATH = BASE_DIR / "artifacts" / "ml_metrics.json"

_pool_cache: dict[str, tuple[float, Any]] = {}


def _pool_path() -> Path:
    env_path = os.environ.get("TRADE_EMULATOR_DATA")
    return Path(env_path).resolve() if env_path else DATA / "players.csv"


def data_seasons() -> dict[str, str]:
    """Seasons the loaded CSV covers, from the season.json beside it; empty if not recorded."""
    path = _pool_path().with_name("season.json")
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}


def get_pool():
    path = _pool_path()
    try:
        mtime = path.stat().st_mtime
    except OSError as e:
        raise FileNotFoundError(f"Player data not found at {path}") from e
    key = str(path)
    hit = _pool_cache.get(key)
    if hit and hit[0] == mtime:
        return hit[1]
    df = load_player_pool(path)
    _pool_cache[key] = (mtime, df)
    return df


def invalidate_pool_cache() -> None:
    _pool_cache.clear()


def get_player_pool() -> pd.DataFrame:
    """
    Cached player pool for request handlers.

    Tests should replace this via ``app.dependency_overrides[get_player_pool]``.
    """
    try:
        return get_pool()
    except FileNotFoundError as e:
        raise HTTPException(500, str(e)) from e


class PlayerSpec(BaseModel):
    query: str = Field(default="", description="Name substring, e.g. 'Gilgeous'")
    team: str | None = Field(None, description="3-letter team, e.g. OKC")
    player_id: int | None = Field(
        None, description="Stable id from NBA export column player_id, if present"
    )
    match_salary_mm: float | None = Field(
        None,
        ge=0,
        le=500,
        description="Salary used for aggregation if BYC/poison pill differs from cap hit, $M",
    )
    minimum_contract: bool = Field(
        False,
        description="On a one- or two-year minimum contract, so any team can take the player on. "
        "One-year minimum deals are recognised from the salary, so this is needed only for two-year ones",
    )
    agrees_to_trade: bool = Field(False, description="A player who can veto the trade has agreed to it")
    to: str | None = Field(None, description="Label of the team that gets the player. Required with 3+ teams")


class PickSpec(BaseModel):
    id: str = Field(description="Pick id from /api/picks")
    to: str | None = Field(None, description="Label of the team that gets the pick. Required with 3+ teams")


class RightsSpec(BaseModel):
    id: str = Field(description="Draft rights id from /api/cash-and-rights")
    to: str | None = Field(None, description="Label of the team that gets the rights. Required with 3+ teams")


class CashSpec(BaseModel):
    amount_mm: float = Field(gt=0, le=100, description="Cash sent, $M")
    to: str | None = Field(None, description="Label of the team that gets the cash. Required with 3+ teams")


class ExceptionInput(BaseModel):
    kind: Literal["trade_exception", "non_taxpayer_mle", "bi_annual", "room_exception"]
    amount_mm: float | None = Field(
        None, ge=0, le=500, description="Amount left, $M. Omit for the full-season figure (not for trade exceptions)"
    )
    prior_season: bool = Field(False, description="Trade exceptions only: created in an earlier season")
    id: str | None = Field(
        None, max_length=100, description="Id from /api/team-cap. A salary rule that uses this exception names it"
    )
    expires: date | None = Field(
        None,
        description="Last day to use it, from /api/team-cap. An exception that has expired by the trade date is not used",
    )


class SideInput(BaseModel):
    label: str = "Team A"
    salary_bracket: Literal["auto", "below_first_apron", "first_apron", "second_apron"] = Field(
        "below_first_apron", description="Tier after the trade; auto works it out from first_apron_room_mm"
    )
    first_apron_room_mm: float | None = Field(
        None, ge=-500, le=500, description="Room under the first apron before the trade, $M; negative if over"
    )
    hard_cap: Literal["first", "second"] | None = Field(
        None, description="Apron the team is hard-capped at. Checked only with first_apron_room_mm"
    )
    players: list[PlayerSpec] = Field(default_factory=list, max_length=20)
    picks: list[str | PickSpec] = Field(default_factory=list, max_length=40)
    draft_rights: list[RightsSpec] = Field(default_factory=list, max_length=40)
    cash: list[CashSpec] = Field(default_factory=list, max_length=MAX_TEAMS - 1)
    league_year: int | None = Field(None, description="Season end year")
    cap_room_mm: float | None = Field(None, ge=0, le=500, description="Cap room before the trade, $M")
    exceptions: list[ExceptionInput] = Field(default_factory=list, max_length=8)
    standard_players: int | None = Field(
        None, ge=0, le=21, description="Players on standard contracts before the trade. Omit to use the cap sheet"
    )


class TradeRequest(BaseModel):
    team_a: SideInput
    team_b: SideInput
    more_teams: list[SideInput] = Field(
        default_factory=list, max_length=MAX_TEAMS - 2, description="Third team onward, each with its own label"
    )
    league_year: int = Field(
        default_factory=nba_season_end_calendar_year,
        description="Calendar year the season ends; drives pick TV decay and salary matching",
    )
    trade_date: date | None = Field(
        None, description="Day of the trade, for signing, consent, deadline and exception expiry rules. Omit for today"
    )


app = FastAPI(title="NBA Trade Emulator")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(RequestValidationError)
def refuse(_request: Request, error: RequestValidationError) -> JSONResponse:
    """FastAPI's own answer without the values sent: NaN and infinity cannot be written as JSON."""
    reasons = [{k: v for k, v in e.items() if k != "input"} for e in error.errors()]
    return JSONResponse({"detail": jsonable_encoder(reasons)}, status_code=422)


assets_dir = FRONTEND_DIST / "assets"
if assets_dir.is_dir():
    app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="react_assets")


NO_BUILD_MESSAGE = """\
UI not built.

The API is running, but there is no frontend build to serve at this path.
Build it once:

    cd frontend && npm install && npm run build

Or use the Vite dev server during development, which proxies /api to this port:

    cd frontend && npm run dev        # http://localhost:5173

The /api/* routes are unaffected and available now — try /api/health.
"""


@app.get("/")
def index():
    """Serve the built React app, or explain how to build it."""
    react_index = FRONTEND_DIST / "index.html"
    if not react_index.is_file():
        # 503 rather than 500: the service is fine, an artifact is just absent.
        return PlainTextResponse(NO_BUILD_MESSAGE, status_code=503)
    return FileResponse(react_index)


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/season-config")
def season_config():
    """Season by the calendar, plus the season the bundled player data is actually from."""
    data = data_seasons()
    return {
        "nba_season_id": nba_season_id(),
        "league_year_end": nba_season_end_calendar_year(),
        "league_year_id": season_label(nba_season_end_calendar_year()),
        "stats_season": data.get("stats_season"),
        "salary_season": data.get("salary_season"),
    }


@app.post("/api/reload-pool")
def reload_pool():
    """Clear in-memory cache so the next request re-reads the CSV from disk."""
    invalidate_pool_cache()
    return {"ok": True, "path": str(_pool_path())}


@app.get("/api/cba-brackets")
def api_cba_brackets():
    return {
        "brackets": [
            {
                "id": k,
                "short_label": v.short_label,
                "rule": v.rule,
                "explanation": v.explanation,
            }
            for k, v in BRACKETS.items()
        ],
        "exceptions": [
            {"id": k, "label": RULES[k].name, "rule": RULES[k].text, "season_amounts_mm": amounts}
            for k, amounts in EXCEPTION_MM.items()
        ],
    }


@app.get("/api/ml-metrics")
def api_ml_metrics():
    """Offline training summary (written by ``python -m ml.train_predict_pie``)."""
    if not ML_METRICS_PATH.is_file():
        return {
            "available": False,
            "detail": "Run training to create artifacts/ml_metrics.json (see README).",
        }
    return {"available": True, "metrics": json.loads(ML_METRICS_PATH.read_text(encoding="utf-8"))}


@app.get("/api/picks")
def api_picks(league_year: int | None = None, team: str | None = None):
    """
    Picks still available; with ``team``, the firsts it holds, and under ``frozen`` those it may not trade.

    ``drafts`` lists the drafts whose firsts are tracked for that team, so one with no pick means it has none.
    """
    y = league_year if league_year is not None else nba_season_end_calendar_year()
    return {
        "picks": list_pick_options(league_year=y, team=team),
        "frozen": list_frozen_picks(y, team),
        "drafts": tracked_drafts(y, team),
        "as_of": OWNERSHIP_AS_OF.isoformat(),
    }


@app.get("/api/team-cap")
def api_team_cap(team: str, league_year: int | None = None):
    """What one team can use in a trade, from the cap sheet; ``available`` is false if not covered."""
    y = league_year if league_year is not None else nba_season_end_calendar_year()
    row = team_cap_inputs(team, y)
    return {"available": row is not None, **(row or {})}


@app.get("/api/cash-and-rights")
def api_cash_and_rights(team: str, league_year: int | None = None):
    """Draft rights one team holds, and the cash it can still move; ``cash`` is null if not covered."""
    y = league_year if league_year is not None else nba_season_end_calendar_year()
    used = cash_used(team, y)
    return {
        "draft_rights": [{"id": r["id"], "label": r["label"]} for r in rights_held(team)],
        "cash": used
        and {
            "can_send_mm": round(used["limit_mm"] - used["sent_mm"], 3),
            "can_receive_mm": round(used["limit_mm"] - used["received_mm"], 3),
            "as_of": used["as_of"],
        },
    }


@app.get("/api/teams")
def api_teams(pool: Annotated[pd.DataFrame, Depends(get_player_pool)]):
    """Distinct 3-letter team codes from the loaded player pool (sorted)."""
    codes = sorted({str(x).strip().upper() for x in pool["team"].dropna().unique() if str(x).strip()})
    return {"teams": codes}


@app.get("/api/players")
def api_players(
    pool: Annotated[pd.DataFrame, Depends(get_player_pool)],
    q: str = "",
    team: str | None = None,
    roster: bool = False,
):
    df = pool
    if team:
        df = df[df["team"].astype(str).str.upper() == team.strip().upper()]
    if q:
        mask = df["player_name"].astype(str).str.contains(q.strip(), case=False, na=False, regex=False)
        df = df.loc[mask]
    if team and roster:
        # Full franchise list for trade UI (small N per team); name order for scanning
        rows = df.sort_values("player_name", ascending=True, na_position="last").head(200)
    else:
        rows = df.sort_values("trade_value_score", ascending=False).head(120)
    out = []
    sheet, today = load_restrictions() or {}, date.today()
    for _, r in rows.iterrows():
        age, years = r.get("age"), r.get("contract_years_remaining")
        entry = {
            "player_name": r["player_name"],
            "team": r["team"],
            "trade_value_score": round(float(r["trade_value_score"]), 2),
            "talent_score": round(float(r.get("talent_score", 0)), 2),
            "contract_value_score": round(float(r.get("contract_value_score", 0)), 2),
            # null = unknown, so clients cannot mistake a missing contract for $0
            "salary_mm": round(float(r["salary_mm"]), 2) if pd.notna(r["salary_mm"]) else None,
            "age": int(age) if pd.notna(age) else None,
            # The pool stores an unknown length as 0; a contract's last season counts as 1. The length comes
            # from the same source as the salary, so without one it is unknown too, as in /api/analyze.
            "contract_years_remaining": int(years) if pd.notna(r["salary_mm"]) and years >= 1 else None,
        }
        for limit in active_restrictions(str(r["player_name"]), today, sheet):
            if limit["kind"] == "signed":
                entry["no_trade_before"] = limit["ends"]
            elif limit["kind"] in CONSENT:
                entry["can_veto"] = True
        if r.get("two_way"):
            entry["two_way"] = True
        if is_one_year_minimum(r["salary_mm"], r.get("contract_years_remaining"), SHEET_SEASON_END):
            entry["one_year_minimum"] = True
        if isinstance(r.get("stats_season"), str):
            entry["stats_season"] = r["stats_season"]
        if "player_id" in r.index and pd.notna(r["player_id"]):
            entry["player_id"] = int(r["player_id"])
        if "ml_value_score" in r.index and pd.notna(r["ml_value_score"]):
            entry["ml_value_score"] = round(float(r["ml_value_score"]), 2)
        if "ml_pie_predicted" in r.index and pd.notna(r["ml_pie_predicted"]):
            entry["ml_pie_predicted"] = round(float(r["ml_pie_predicted"]), 3)
        if "trade_value_hybrid" in r.index and pd.notna(r["trade_value_hybrid"]):
            entry["trade_value_hybrid"] = round(float(r["trade_value_hybrid"]), 2)
        out.append(entry)
    return {"players": out}


@app.post("/api/analyze")
def api_analyze(
    body: TradeRequest,
    pool: Annotated[pd.DataFrame, Depends(get_player_pool)],
):
    team_a, team_b, *more = (t.model_dump() for t in (body.team_a, body.team_b, *body.more_teams))
    try:
        return analyze_trade(
            pool, team_a, team_b, league_year=body.league_year, trade_date=body.trade_date, more_teams=more
        )
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
