"""
Parse Basketball-Reference team contract pages and merge salaries into players.csv.

Source: ``/contracts/<TEAM>.html``, one page per team. The league-wide
``/contracts/players.html`` table is not used because it cannot give a team's cap hit for
a player paid by two teams: it repeats the combined figure on both rows (Bradley Beal
shows $25.8M under both PHO and LAC, while LAC owes $6.4M). The team pages split the
money, separate waived players from the roster, and say who is on a two-way deal.

A salary is only ever copied from the page. A player without one stays blank, with the
reason reported, because the app treats blank as unknown rather than $0.

Read https://www.sports-reference.com/data_use.html before refreshing or republishing.
"""

from __future__ import annotations

import json
import re
import time
import unicodedata
from pathlib import Path

import pandas as pd
from lxml import html as lxml_html

from season_utils import nba_season_id

TEAM_CONTRACTS_URL = "https://www.basketball-reference.com/contracts/{team}.html"
# Sports Reference allows 10 requests per minute.
SECONDS_BETWEEN_REQUESTS = 6.5

_SUFFIX_RE = re.compile(r" (jr|sr|ii|iii|iv|v)$")

# NBA.com name -> Basketball-Reference name, where they differ by more than a suffix.
NAME_ALIASES: dict[str, str] = {
    "ronald holland": "ron holland",
}

DATA_SEASON_FILE = "season.json"

CONTRACT_COLUMNS = [
    "player_name_sal",
    "team_sal",
    "active",
    "salary_2023_24",
    "contract_years_remaining",
    "status",
]


def normalize_name(name: str) -> str:
    if not isinstance(name, str):
        return ""
    nfkd = unicodedata.normalize("NFKD", name)
    ascii_name = nfkd.encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z ]", "", ascii_name.lower()).strip()


def split_suffix(name_key: str) -> tuple[str, str]:
    """'jimmy butler iii' -> ('jimmy butler', 'iii'); suffix is '' when there is none."""
    m = _SUFFIX_RE.search(name_key)
    return (name_key[: m.start()], m.group(1)) if m else (name_key, "")


def record_data_season(csv_path: str | Path, **seasons: str) -> None:
    """Note which season a CSV holds, so the app can label it instead of assuming today's."""
    path = Path(csv_path).with_name(DATA_SEASON_FILE)
    current = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    path.write_text(json.dumps({**current, **seasons}, indent=2) + "\n", encoding="utf-8")


def _clean_salary(text: str) -> float | None:
    digits = text.replace("$", "").replace(",", "").strip()
    return float(digits) if re.fullmatch(r"\d+(\.\d+)?", digits) else None


def _contract_status(notes: str) -> str:
    """Why a roster row might carry no salary, from the page's transaction notes."""
    low = notes.lower()
    if "two-way contract" in low:
        return "two-way contract"
    if "10-day contract" in low:
        return "10-day contract"
    return "standard contract"


def parse_team_contracts(page_html: str, team: str, season_id: str) -> pd.DataFrame:
    """
    One row per player on a team contract page (see CONTRACT_COLUMNS).

    ``active`` is False for waived players and expired deals, whose money still counts
    for the team but who cannot be traded.
    """
    # Some tables ship inside HTML comments.
    doc = lxml_html.fromstring(page_html.replace("<!--", "").replace("-->", ""))
    tables = [
        t
        for t in doc.xpath("//table[.//td[@data-stat='y1']]")
        if t.xpath(".//tbody//th[@data-stat='player']")
    ]
    if not tables:
        raise RuntimeError(f"No contracts table on the {team} page: layout change or blocked response.")
    table = tables[0]

    seasons = {
        th.get("data-stat"): th.text_content().strip()
        for th in table.xpath(".//thead//th[starts-with(@data-stat, 'y')]")
    }
    if season_id not in seasons.values():
        # Falling back to another column would label one season's pay as another's.
        raise ValueError(f"{team} page has no {season_id} salaries (found {sorted(seasons.values())}).")

    notes: dict[str, str] = {}
    for td in doc.xpath("//td[@data-stat='notes']"):
        name = td.getparent().xpath("./th[@data-stat='player']")
        if name:
            notes[name[0].text_content().strip()] = td.text_content()

    rows = []
    for tr in table.xpath(".//tbody/tr[th[@data-stat='player']]"):
        name = tr.xpath("./th[@data-stat='player']")[0].text_content().strip()
        if not name or name == "Player":
            continue
        by_season = {
            seasons[td.get("data-stat")]: _clean_salary(td.text_content())
            for td in tr.xpath("./td")
            if td.get("data-stat") in seasons
        }
        rows.append(
            {
                "player_name_sal": name,
                "team_sal": team,
                "active": "partial_table" not in (tr.get("class") or "").split(),
                "salary_2023_24": by_season.get(season_id),
                "contract_years_remaining": sum(v is not None for v in by_season.values()),
                "status": _contract_status(notes.get(name, "")),
            }
        )
    return pd.DataFrame(rows, columns=CONTRACT_COLUMNS)


def _match_contract(name: str, team: str, contracts: pd.DataFrame) -> pd.Series | None:
    """
    The one active contract for a player, or None if there is none or it is ambiguous.

    Exact names win. Otherwise the generational suffix may be missing on either side
    ("Jimmy Butler III" / "Jimmy Butler"), but two different suffixes never match.
    """
    key = normalize_name(name)
    base, suffix = split_suffix(key)
    base = NAME_ALIASES.get(base, base)

    hits = contracts[contracts["name_key"] == key]
    if hits.empty:
        same_base = contracts["name_base"] == base
        compatible = contracts["name_suffix"].isin(["", suffix]) if suffix else True
        hits = contracts[same_base & compatible]
    if len(hits) > 1:
        hits = hits[hits["team_sal"] == team]
    return hits.iloc[0] if len(hits) == 1 else None


def merge_salaries_into_players(
    players: pd.DataFrame, contracts: pd.DataFrame
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """
    Fill salary and contract length on stats rows.

    Returns the players and a table of those left unknown, with the reason.
    """
    contracts = contracts.copy()
    contracts["name_key"] = contracts["player_name_sal"].map(normalize_name)
    split = contracts["name_key"].map(split_suffix)
    contracts["name_base"] = split.str[0]
    contracts["name_suffix"] = split.str[1]
    active = contracts[contracts["active"]]
    inactive = contracts[~contracts["active"]]

    out = players.copy()
    names = out["player_name"].astype(str)
    teams = out["team"].astype(str).str.upper()
    hits = [_match_contract(n, t, active) for n, t in zip(names, teams)]

    # Two stats rows claiming one contract means at least one match is wrong: exact name wins.
    claims: dict[object, list[int]] = {}
    for i, hit in enumerate(hits):
        if hit is not None:
            claims.setdefault(hit.name, []).append(i)
    for rows in claims.values():
        if len(rows) > 1:
            exact = [i for i in rows if normalize_name(names.iloc[i]) == hits[i]["name_key"]]
            keep = exact[0] if len(exact) == 1 else None
            for i in rows:
                if i != keep:
                    hits[i] = None

    salaries, years, unknown = [], [], []
    for name, team, hit in zip(names, teams, hits):
        salary = hit["salary_2023_24"] if hit is not None else None
        if salary is not None and pd.notna(salary) and salary > 0:
            salaries.append(float(salary))
            years.append(float(hit["contract_years_remaining"]))
            continue
        if hit is not None:
            reason = f"{hit['status']}, no salary listed"
        elif _match_contract(name, team, inactive) is not None:
            reason = "no active contract (waived or expired)"
        else:
            reason = "not on any team contract page"
        salaries.append(None)
        years.append(None)
        unknown.append({"player_name": name, "team": team, "reason": reason})

    out["salary_2023_24"] = pd.Series(salaries, index=out.index, dtype="float64")
    out["contract_years_remaining"] = pd.Series(years, index=out.index, dtype="float64")
    return out, pd.DataFrame(unknown, columns=["player_name", "team", "reason"])


def fetch_bref_contracts_html(url: str) -> str:
    """Download raw HTML (prefer curl_cffi TLS impersonation)."""
    last_err: Exception | None = None
    try:
        from curl_cffi import requests as curl_requests

        r = curl_requests.get(url, impersonate="chrome131", timeout=90)
        if r.status_code == 200:
            return r.text
        last_err = RuntimeError(f"curl_cffi HTTP {r.status_code}")
    except ImportError:
        last_err = ImportError("curl_cffi not installed")
    except Exception as e:
        last_err = e

    import requests

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": "https://www.basketball-reference.com/",
    }
    r = requests.get(url, headers=headers, timeout=90)
    if r.status_code != 200:
        raise RuntimeError(
            f"Could not fetch contracts ({r.status_code}). "
            f"Install curl_cffi (pip install curl-cffi) for better compatibility. "
            f"Previous error: {last_err}"
        ) from last_err
    # BRef sends UTF-8 without declaring it; requests would otherwise guess Latin-1.
    r.encoding = "utf-8"
    return r.text


def load_team_contracts(
    teams: list[str], season_id: str, html_dir: str | Path | None = None
) -> pd.DataFrame:
    """Every team's contracts, downloaded, or read from ``<html_dir>/<TEAM>.html``."""
    frames = []
    for i, team in enumerate(teams):
        if html_dir is not None:
            page = (Path(html_dir) / f"{team}.html").read_text(encoding="utf-8")
        else:
            if i:
                time.sleep(SECONDS_BETWEEN_REQUESTS)
            page = fetch_bref_contracts_html(TEAM_CONTRACTS_URL.format(team=team))
        frames.append(parse_team_contracts(page, team, season_id))
    return pd.concat(frames, ignore_index=True)


def merge_file(
    players_path: str | Path,
    out_path: str | Path | None = None,
    season_id: str | None = None,
    html_dir: str | Path | None = None,
    unknown_path: str | Path | None = None,
) -> Path:
    """Fetch BRef contracts, merge into players CSV, write, and report unknown salaries."""
    season_id = season_id or nba_season_id()
    players_path = Path(players_path)
    out_path = Path(out_path) if out_path else players_path
    unknown_path = Path(unknown_path) if unknown_path else out_path.with_name("unknown_salaries.csv")

    players = pd.read_csv(players_path)
    teams = sorted(players["team"].dropna().astype(str).str.upper().unique())
    contracts = load_team_contracts(teams, season_id, html_dir)
    merged, unknown = merge_salaries_into_players(players, contracts)
    merged.to_csv(out_path, index=False)
    unknown.to_csv(unknown_path, index=False)
    record_data_season(out_path, salary_season=season_id)

    print(f"Merged salaries: {len(merged) - len(unknown)}/{len(merged)} players ({season_id})")
    print(f"Unknown salaries: {len(unknown)}")
    for reason, group in unknown.groupby("reason"):
        print(f"  {reason}: {', '.join(group['player_name'])}")
    print(f"Wrote {out_path.resolve()} and {unknown_path.resolve()}")
    return out_path
