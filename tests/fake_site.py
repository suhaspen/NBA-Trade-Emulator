"""Pages laid out like jjnba.com's, built from the app's own data files."""

import re
from datetime import date
from html import escape
from pathlib import Path

from data_update import pages as pg
from data_update.compare import read_rows
from picks import normalize_team

SEASONS = ["2026-27", "2027-28", "2028-29", "2029-30", "2030-31"]
CAP = 164.961
NICKNAMES = {code: name for name, code in pg.TEAMS.items()}


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", pg.normalize_name(name.replace("-", " "))).strip("-")


def team_link(code: str, note: str = "") -> str:
    return f'<div><img src="/logos/1.svg"><span>City {NICKNAMES[code].title()}</span></div><span>{note}</span>'


def player_link(name: str, note: str = "") -> str:
    return f'<a href="/player/{_slug(name)}/">{escape(name)}</a><span>{note}</span>'


def _short(day: str) -> str:
    d = date.fromisoformat(day)
    return f"{d.month}/{d.day}/{d:%y}"


def _table(columns: list[str], rows: list[list[str]]) -> str:
    head = "".join(f"<th>{c}<span>↕</span></th>" for c in columns)
    body = "".join("<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in rows)
    return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"


class FakeSite:
    """Edit ``rosters``, ``caps``, ``exceptions`` or ``restrictions``, then ``save``."""

    def __init__(self, data: Path):
        self.updated = "12/25/26"
        self.caps = {r["team"]: r for r in read_rows(data / "team_caps.csv")[1]}
        self.exceptions = read_rows(data / "trade_exceptions.csv")[1]
        self.restrictions = [
            r for r in read_rows(data / "trade_restrictions.csv")[1] if r["source"] == pg.RESTRICTIONS
        ]
        self.signings = [("TOR", "Tyreke Key", "2026-12-19"), ("WAS", "John Ukomadu", "2026-12-08")]
        unknown = {(r["player_name"], r["team"]): r["reason"] for r in read_rows(data / "unknown_salaries.csv")[1]}
        # team -> {player: salary in $M, or None if two-way}
        self.rosters: dict[str, dict[str, float | None]] = {t: {} for t in self.caps}
        listed = {}
        for file in ("absent_players.csv", "players.csv"):
            for r in read_rows(data / file)[1]:
                listed[r["player_id"]] = r
        for r in listed.values():
            if not unknown.get((r["player_name"], r["team"]), "").startswith("off roster"):
                pay = r["salary_2023_24"]
                self.rosters[normalize_team(r["team"])][r["player_name"]] = float(pay) / 1e6 if pay else None
        self.rosters["TOR"]["Tyreke Key"] = self.rosters["WAS"]["John Ukomadu"] = None

    def _restriction_rows(self) -> list[list[str]]:
        words = {"one_year_veto": "1-year veto", "no_trade_clause": "No-trade clause", "poison_pill": "Poison Pill"}
        rows = []
        for r in self.restrictions:
            other = words.get(r["kind"], "—")
            if r["kind"] == "recently_traded":
                other = f"Can't be combined with other players in a trade until {_short(r['ends'])}"
            start = _short(r["ends"]) if r["kind"] == "signed" else "—"
            rows.append([player_link(r["player"], "Celtics, C"), team_link(r["team"]), "G", start, "9", other])
        return rows

    def _team_page(self, code: str) -> str:
        roster = [
            ["G", player_link(n), "25", *(["Two-Way"] + ["—"] * 4 if mm is None else [f"${mm:.2f}M", "UFA / $9.9M", "—", "—", "—"]), ""]
            for n, mm in self.rosters[code].items()
        ]
        room = self.caps[code]["cap_room_mm"]
        active = CAP - float(room) if room else CAP + 20
        rows = [["Salary Cap", f"${CAP * 1e6:,.0f}"], ["Active Salary", f"${active * 1e6:,.0f}"], ["Dead Money", "—"]]
        return (
            f"<h2>Active Roster<span>{self.caps[code]['standard_players']}/15 + 3/3</span></h2>"
            + _table(["Pos", "Player", "Age", *SEASONS, "Notes"], roster)
            + "<h2>Cap Holds</h2>"
            + _table(["Pos", "Player", "Age", *SEASONS, "Notes"], [["G", player_link("David West"), "46", "$2.45M", "", "", "", "", ""]])
            + "<h2>Summary</h2>"
            + _table(["CAP", *SEASONS], [r + ["—"] * 4 for r in rows])
        )

    def html(self) -> dict[str, str]:
        hard, mid = [], []
        for code, r in self.caps.items():
            cap = {"first": "Hard Capped — 1st Apron", "second": "Hard Capped — 2nd Apron", "": "Not Hard Capped"}[r["hard_cap"]]
            hard.append([team_link(code), "$0.3M", cap, "$1", f"${float(r['apron_salary_mm']) * 1e6:,.0f}", "$1", "Room"])
            left = r["room_exception_mm"] or r["non_taxpayer_mle_mm"]
            kind = "Room" if r["room_exception_mm"] else "Non-taxpayer" if left else "None"

            def shown(mm: str) -> str:
                return "—" if not mm else f"${float(mm):.2f}M" if float(mm) >= 1 else f"${float(mm) * 1e6:,.0f}"

            mid.append([team_link(code, f"({kind})"), kind, shown(left), shown(r["bi_annual_mm"]), "—"])
        value = [
            [team_link(r["team"], f"{r['player']}, expires"), r["player"], f"${float(r['amount_mm']) * 1e6:,.0f}", _short(r["expires"]), "9 days"]
            for r in self.exceptions
        ]
        moves = [
            [f"{_short(d)} Two-Way", "Two-Way", team_link(t), f"<span>{team_link(t)}</span>Signed {player_link(n)} to a two-way deal"]
            for t, n, d in self.signings
        ] + [["12/24/26 Waive", "Waive", team_link("CHI"), "Waived Drew Peterson"]]
        out = {
            pg.HARD_CAP: _table(
                ["Team", "Room", "Hard Cap", "Hard Cap Line", "Apron Salary", "Room Under Hard Cap", "Position"], hard
            ),
            pg.MID_LEVEL: _table(["Team", "Mid-Level Type", "Mid-Level Left", "Bi-Annual Left", "Hard Cap"], mid),
            pg.TRADE_EXCEPTIONS: _table(["Team", "Created By", "Value", "Expires", "Time Left"], value),
            pg.RESTRICTIONS: _table(["Player", "Team", "Pos", "Tradeable From", "Days Left", "Other"], self._restriction_rows()),
            pg.TRANSACTIONS: _table(["Date", "Type", "Team", "Transaction"], moves),
            **{f"{pg.SITE}team/city-{NICKNAMES[c]}/": self._team_page(c) for c in self.caps},
        }
        menu = "".join(f'<a href="/team/city-{n}/">City</a>' for n in NICKNAMES.values())
        return {
            url: f"<html><body><h1>Tracker</h1><p>Updated {self.updated} · 2026-27 season</p>{menu}{body}</body></html>"
            for url, body in out.items()
        }

    def save(self, folder: Path) -> pg.Pages:
        folder.mkdir(exist_ok=True)
        for url, page in self.html().items():
            (folder / pg._file_name(url)).write_text(page, encoding="utf-8")
        return pg.Pages(folder)
