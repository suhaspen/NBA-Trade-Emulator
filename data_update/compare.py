"""
Work out what the app's data files should say, given what jjnba.com says now.

Nothing here writes to data/. ``Update`` holds the new rows of each file, a list of changes to show,
and a list of things only a person can settle.

What stays as it is:

- a figure the site shows rounded, when the file's exact one rounds to the same thing
- a row from another source, until its date passes, because the site leaves some players out
- a figure listed in data/update_holds.csv: the site is believed to be wrong there. The hold ends by
  itself once the site shows anything other than what it showed when the hold was made
"""

from __future__ import annotations

import csv
import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

from cba_rules import EXCEPTION_MM
from data_update.pages import (
    RESTRICTIONS,
    SITE,
    TRADE_EXCEPTIONS,
    TRANSACTIONS,
    Amount,
    League,
    RosterSpot,
    day,
    plain,
)
from picks import normalize_team
from salary_data import NAME_ALIASES, normalize_name, split_suffix

FILES = [
    "players.csv",
    "absent_players.csv",
    "unknown_salaries.csv",
    "team_caps.csv",
    "trade_exceptions.csv",
    "trade_restrictions.csv",
    "trade_salary_terms.csv",
]
HOLDS_FILE = "update_holds.csv"
# players.csv and the files matched to it write three teams the Basketball-Reference way.
PLAYER_FILE_CODES = {"BKN": "BRK", "CHA": "CHO", "PHX": "PHO"}
TWO_WAY_REASON = "two-way contract, no salary listed"
# A player on a new two-way deal cannot be traded for 30 days.
TWO_WAY_DAYS = 30

Row = dict[str, str]


def read_rows(path: Path) -> tuple[list[str], list[Row]]:
    with path.open(encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        return list(reader.fieldnames or []), list(reader)


def write_rows(path: Path, columns: list[str], rows: list[Row]) -> None:
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, columns, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def person(name: str) -> tuple[str, str]:
    """(name, suffix) to match a player across sources, such as ('jimmybutler', 'iii')."""
    base, suffix = split_suffix(normalize_name(name.replace("-", " ")))
    return plain(NAME_ALIASES.get(base, base)), suffix


def same_person(a: str, b: str) -> bool:
    (x, i), (y, j) = person(a), person(b)
    return x == y and (i == j or not i or not j)


def _mm(value: float, places: int = 6) -> str:
    return str(round(value, places))


@dataclass
class Update:
    columns: dict[str, list[str]]
    rows: dict[str, list[Row]]
    changes: dict[str, list[str]] = field(default_factory=dict)
    by_hand: list[str] = field(default_factory=list)

    def note(self, section: str, text: str) -> None:
        self.changes.setdefault(section, []).append(text)

    def write(self, folder: Path) -> None:
        for name in FILES:
            write_rows(folder / name, self.columns[name], self.rows[name])


class Comparison:
    def __init__(self, folder: Path, league: League, season_end: int, today: date):
        tables = {name: read_rows(folder / name) for name in FILES}
        self.out = Update({n: t[0] for n, t in tables.items()}, {n: t[1] for n, t in tables.items()})
        holds = folder / HOLDS_FILE
        self.holds = read_rows(holds)[1] if holds.is_file() else []
        self.league, self.season_end, self.today = league, season_end, today
        self.as_of = league.updated.isoformat()

    def settle(self, file: str, team: str, player: str, column: str, ours: str, shown: Amount | None, places: int = 6) -> str:
        """The figure to keep in the file: ours, unless the site clearly shows something else."""
        if (shown is None and not ours) or (shown and ours and shown.same(float(ours))):
            return ours
        for h in self.holds:
            who = same_person(h["player"], player) if h["player"] else not player
            if h["file"] == file and h["column"] == column and who and h["team"] in ("", team):
                if shown and shown.same(float(h["theirs"])):
                    return ours
                now = f"${shown.mm:g}M" if shown else "nothing"
                self.out.by_hand.append(
                    f"{player or team}: {file} held {column} at {ours or 'blank'} while the site showed "
                    f"${float(h['theirs']):g}M. It now shows {now}, which is used. Delete the row in {HOLDS_FILE}."
                )
        return _mm(shown.mm, places) if shown else ""

    def run(self) -> Update:
        self.rosters()
        self.cap_sheet()
        self.trade_exceptions()
        self.restrictions()
        return self.out

    # Rosters and salaries

    def rosters(self) -> None:
        out, spots = self.out, [(t, s) for t, page in self.league.teams.items() for s in page.players]
        by_id = {s.player_id: (t, s) for t, s in spots if s.player_id}
        by_name: dict[str, list[tuple[str, RosterSpot]]] = {}
        for team, spot in spots:
            by_name.setdefault(person(spot.name)[0], []).append((team, spot))
        reasons = out.rows["unknown_salaries.csv"]
        found: set[int] = set()
        for file in ("players.csv", "absent_players.csv"):
            for row in out.rows[file]:
                name, code = row["player_name"], row["team"]
                if row["player_id"] in by_id:
                    hits = [by_id[row["player_id"]]]
                else:
                    hits = [h for h in by_name.get(person(name)[0], []) if same_person(h[1].name, name)]
                if len(hits) > 1:
                    hits = [h for h in hits if h[0] == normalize_team(code)]
                    if len(hits) != 1:
                        out.by_hand.append(f"{name} ({code}): more than one player on the site has this name.")
                        continue
                known = next((r for r in reasons if r["player_name"] == name and r["team"] == code), None)
                if not hits:
                    self._off_roster(row, known)
                    continue
                found.add(id(hits[0][1]))
                self._on_roster(file, row, known, *hits[0])
        missing = [f"{s.name} ({t})" for t, s in spots if id(s) not in found]
        if missing:
            out.by_hand.append(
                f"On a roster but without stats here, so not in the app ({len(missing)}): "
                + ", ".join(sorted(missing)) + "."
            )

    def _off_roster(self, row: Row, known: Row | None) -> None:
        if known and known["reason"].startswith("off roster"):
            return
        if known:
            self.out.rows["unknown_salaries.csv"].remove(known)
        self._unknown(row, f"off roster: on no roster on {self.as_of} (jjnba.com)")
        row["salary_2023_24"] = row["contract_years_remaining"] = ""
        self.out.note("Rosters", f"{row['player_name']} ({row['team']}) is on no roster, so the app leaves him out")

    def _unknown(self, row: Row, reason: str) -> None:
        rows = self.out.rows["unknown_salaries.csv"]
        new = {"player_name": row["player_name"], "team": row["team"], "reason": reason}
        after = [i for i, r in enumerate(rows) if r["team"] <= row["team"]]
        rows.insert(after[-1] + 1 if after else 0, new)

    def _on_roster(self, file: str, row: Row, known: Row | None, team: str, spot: RosterSpot) -> None:
        out, name, old_team = self.out, row["player_name"], row["team"]
        moved = normalize_team(old_team) != team
        if moved:
            row["team"] = PLAYER_FILE_CODES.get(team, team)
            out.note("Rosters", f"{name}: {old_team} to {row['team']}")
        if known and known["reason"].startswith("off roster"):
            out.note("Rosters", f"{name} is back on a roster ({row['team']})")
        was_two_way = bool(known and known["reason"].startswith("two-way")) or row.get("contract_type") == "two-way"

        old = row["salary_2023_24"]
        if spot.salary is None:
            row["salary_2023_24"] = row["contract_years_remaining"] = ""
            if not was_two_way:
                out.note("Rosters", f"{name} ({row['team']}) is now on a two-way contract")
        else:
            ours = _mm(float(old) / 1e6) if old else ""
            new = self.settle("players.csv", team, name, "salary", ours, spot.salary)
            if new != ours:
                row["salary_2023_24"] = str(round(float(new) * 1e6, 1))
                row["contract_years_remaining"] = str(float(spot.seasons))
                out.note("Salaries", f"{name} ({row['team']}): {_dollars(ours)} to {_dollars(new)}")
        two_way = spot.salary is None
        if known and (moved or not two_way or not was_two_way):
            out.rows["unknown_salaries.csv"].remove(known)
            known = None
        if "contract_type" in row:
            row["contract_type"] = "two-way" if two_way else "standard"
            row["as_of"] = self.as_of
        elif two_way and not known:
            self._unknown(row, TWO_WAY_REASON)
        self._salary_terms(name, team, moved, row["salary_2023_24"])

    def _salary_terms(self, name: str, team: str, moved: bool, salary: str) -> None:
        rows = self.out.rows["trade_salary_terms.csv"]
        for r in [r for r in rows if int(r["season_end"]) == self.season_end and same_person(r["player"], name)]:
            if moved and r["kind"] == "trade_bonus":
                rows.remove(r)
                self.out.note("Trade bonuses", f"{name}: removed, because a bonus is paid once and he has been traded")
                self.out.by_hand.append(f"{name} had a trade bonus and moved: check that his salary includes it.")
                continue
            if moved:
                r["team"] = PLAYER_FILE_CODES.get(team, team)
            first, *later = r["seasons_mm"].split(";")
            if first and salary and abs(float(first) - float(salary) / 1e6) > 0.01:
                r["seasons_mm"] = ";".join([_mm(float(salary) / 1e6), *later])
                self.out.by_hand.append(f"{name}: his salary changed, so check the rest of his row in trade_salary_terms.csv.")

    # Cap sheet

    def cap_sheet(self) -> None:
        file, lg = "team_caps.csv", self.league
        for row in self.out.rows[file]:
            team = row["team"]
            if int(row["season_end"]) != self.season_end:
                continue
            kind, mid_level, bi_annual = lg.mid_level[team]
            room = lg.teams[team].cap_room_mm if kind == "room" else 0.0
            shown = {
                "apron_salary_mm": lg.apron_salary[team],
                "cap_room_mm": Amount(room, 1e-6) if room > 0 else None,
                # The taxpayer mid-level cannot be used to trade for a player.
                "non_taxpayer_mle_mm": self._full(mid_level, "non_taxpayer_mle") if kind == "non-taxpayer" else None,
                "bi_annual_mm": self._full(bi_annual, "bi_annual"),
                "room_exception_mm": self._full(mid_level, "room_exception") if kind == "room" else None,
            }
            new = {}
            for column, value in shown.items():
                places = 3 if column in ("apron_salary_mm", "cap_room_mm") else 6
                if value and places == 3:
                    value = Amount(value.mm, 0.001)
                new[column] = self.settle(file, team, "", column, row[column], value, places)
            new["hard_cap"] = lg.hard_cap[team]
            new["standard_players"] = str(lg.teams[team].standard)
            self._apply("Cap sheet", team, row, new)

    def _full(self, shown: Amount | None, kind: str) -> Amount | None:
        """An exception shown rounded that matches its full amount is that amount."""
        full = EXCEPTION_MM[kind].get(self.season_end)
        return Amount(full, shown.step) if shown and full and shown.same(full) else shown

    def _apply(self, section: str, who: str, row: Row, new: Row) -> None:
        """Update one row, dating it, and drop its doubt if that was about figures that changed."""
        changed = [f"{c.removesuffix('_mm').replace('_', ' ')} {row[c] or 'none'} to {v or 'none'}" for c, v in new.items() if row[c] != v]
        if changed:
            text = f"{who}: {', '.join(changed)}"
            if row["check"]:
                text += f". Dropped the old note: “{row['check']}”"
                row["check"] = ""
            self.out.note(section, text)
            row.update(new)
        row["as_of"] = max(row["as_of"], self.as_of)

    # Trade exceptions

    def trade_exceptions(self) -> None:
        file, section = "trade_exceptions.csv", "Trade exceptions"
        old, rows = self.out.rows[file], []
        for team, player, value, expires in self.league.trade_exceptions:
            if expires < self.today:
                continue
            row = next((r for r in old if r["team"] == team and same_person(r["player"], player)), None)
            if row is None:
                row = {"team": team, "player": player, "amount_mm": _mm(value.mm), "expires": expires.isoformat(),
                       "as_of": self.as_of, "source": TRADE_EXCEPTIONS, "check": ""}  # fmt: skip
                self.out.note(section, f"{team}: new, {player}, ${value.mm:.2f}M to {expires}")
            else:
                old.remove(row)
                amount = self.settle(file, team, player, "amount_mm", row["amount_mm"], value)
                self._apply(section, f"{team}, {player}", row, {"amount_mm": amount, "expires": expires.isoformat()})
            rows.append(row)
        for r in old:
            why = "expired" if date.fromisoformat(r["expires"]) < self.today else "no longer listed: used up or given up"
            self.out.note(section, f"{r['team']}: removed, {r['player']} ({why})")
        rows.sort(key=lambda r: (r["team"], -float(r["amount_mm"])))
        self.out.rows[file] = rows

    # Trade restrictions

    def _listed_restrictions(self) -> list[Row]:
        """The site's restrictions as rows of our file."""
        rows = []

        def add(player: str, team: str, kind: str, ends: date | None, source: str, check: str = "") -> None:
            rows.append({"player": player, "team": team, "kind": kind, "ends": ends.isoformat() if ends else "",
                         "barred_team": "", "as_of": self.as_of, "source": source, "check": check})  # fmt: skip

        for team, player, tradeable, other in self.league.restrictions:
            text, before = other.lower(), len(rows)
            combine = day(other) if "combined" in text else None
            if combine:
                add(player, team, "recently_traded", combine, RESTRICTIONS)
            # For a traded player the site can repeat that date, a day off, as when he is tradeable.
            if tradeable and not (combine and abs((combine - tradeable).days) <= 1):
                add(player, team, "signed", tradeable, RESTRICTIONS)
            for words, kind in (("veto", "one_year_veto"), ("no-trade", "no_trade_clause"), ("poison pill", "poison_pill")):
                if words in text:
                    add(player, team, kind, None, RESTRICTIONS)
            left = re.sub(r"can.t be combined.*?\d+/\d+/\d+|1-year veto|no-trade clause|poison pill|[\s,;.·|&+]|and", "", text)
            if left or len(rows) == before:
                self.out.by_hand.append(f"{player} ({team}): the restriction “{other}” was not understood.")
        for team, player, signed in self.league.two_way_signings:
            ends = signed + timedelta(days=TWO_WAY_DAYS)
            listed = any(same_person(r["player"], player) and r["kind"] == "signed" for r in rows)
            on_team = any(same_person(s.name, player) for s in self.league.teams[team].players)
            if not listed and on_team:
                note = f"Worked out as {TWO_WAY_DAYS} days from his two-way signing on {signed.day} {signed:%B}"
                add(player, team, "signed", ends, TRANSACTIONS, note)
        return [r for r in rows if not r["ends"] or date.fromisoformat(r["ends"]) > self.today]

    def restrictions(self) -> None:
        section = "Trade restrictions"
        old, rows = self.out.rows["trade_restrictions.csv"], []
        teams = {person(s.name): t for t, page in self.league.teams.items() for s in page.players}
        offers = [r["player"] for r in old if r["kind"] == "matched_offer"]
        for new in self._listed_restrictions():
            who = f"{new['player']} ({new['team']})"
            if new["kind"] == "one_year_veto" and any(same_person(p, new["player"]) for p in offers):
                continue  # The site shows a matched offer sheet as a veto. Our row also bars a team.
            row = next((r for r in old if r["kind"] == new["kind"] and same_person(r["player"], new["player"])), None)
            if row is None:
                rows.append(new)
                self.out.note(section, f"{who}: new, {_restriction(new)}")
                continue
            old.remove(row)
            self._apply(section, row["player"], row, {"team": new["team"], "ends": new["ends"]})
            row["source"] = new["source"]
            rows.append(row)
        for r in old:
            who, team = f"{r['player']} ({r['team']})", teams.get(person(r["player"]))
            if r["ends"] and date.fromisoformat(r["ends"]) <= self.today:
                self.out.note(section, f"{who}: removed, {_restriction(r)} has passed")
            elif r["source"].startswith(SITE):
                self.out.note(section, f"{who}: removed, {_restriction(r)} is no longer listed")
            else:
                rows.append(r)
                if team != r["team"]:
                    where = f"is now on {team}" if team else "is on no roster"
                    self.out.by_hand.append(f"{who} {where}, but {_restriction(r)} from {r['source']} is still listed.")
        rows.sort(key=lambda r: (r["team"], r["player"], r["kind"]))
        self.out.rows["trade_restrictions.csv"] = rows


def _restriction(row: Row) -> str:
    return row["kind"].replace("_", " ") + (f" until {row['ends']}" if row["ends"] else "")


def _dollars(mm: str) -> str:
    return f"${float(mm):.2f}M" if mm else "unknown"


def compare(folder: Path, league: League, season_end: int, today: date) -> Update:
    return Comparison(folder, league, season_end, today).run()
