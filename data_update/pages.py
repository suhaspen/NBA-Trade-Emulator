"""
Download and read the jjnba.com pages the update uses.

The site's cap data is free to reuse with credit (CC BY 4.0). It has no download or API, so this
reads the tables on its pages. Columns are found by their heading, and anything unexpected raises
``PageError`` rather than being skipped, because a half-read page would look like real changes.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urljoin, urlparse
from urllib.robotparser import RobotFileParser

from lxml import html as lxml_html

from salary_data import normalize_name

SITE = "https://jjnba.com/"
HARD_CAP = SITE + "cba/hard-cap/"
MID_LEVEL = SITE + "cba/exceptions/"
TRADE_EXCEPTIONS = SITE + "cba/trade-exceptions/"
RESTRICTIONS = SITE + "cba/trade-restrictions/"
TRANSACTIONS = SITE + "transactions/"
LEAGUE_PAGES = [HARD_CAP, MID_LEVEL, TRADE_EXCEPTIONS, RESTRICTIONS, TRANSACTIONS]
SECONDS_BETWEEN_REQUESTS = 2

# Last word of the team's name, which also ends its page address.
TEAMS = {
    "hawks": "ATL", "celtics": "BOS", "nets": "BKN", "hornets": "CHA", "bulls": "CHI", "cavaliers": "CLE",
    "mavericks": "DAL", "nuggets": "DEN", "pistons": "DET", "warriors": "GSW", "rockets": "HOU", "pacers": "IND",
    "clippers": "LAC", "lakers": "LAL", "grizzlies": "MEM", "heat": "MIA", "bucks": "MIL", "timberwolves": "MIN",
    "pelicans": "NOP", "knicks": "NYK", "thunder": "OKC", "magic": "ORL", "76ers": "PHI", "suns": "PHX",
    "blazers": "POR", "kings": "SAC", "spurs": "SAS", "raptors": "TOR", "jazz": "UTA", "wizards": "WAS",
}  # fmt: skip


class PageError(RuntimeError):
    """A page is missing, or no longer looks the way this module expects."""


@dataclass(frozen=True)
class Amount:
    """A dollar figure in $M, and how finely the page showed it (``$2.41M`` is to the nearest 0.01)."""

    mm: float
    step: float

    def same(self, mm: float) -> bool:
        return abs(self.mm - mm) <= self.step / 2 + 1e-9


@dataclass
class Cell:
    text: str
    links: list[str] = field(default_factory=list)
    images: list[str] = field(default_factory=list)


@dataclass
class Table:
    heading: str
    columns: list[str]
    rows: list[dict[str, Cell]]


@dataclass(frozen=True)
class RosterSpot:
    name: str
    salary: Amount | None  # None for a two-way contract
    seasons: int  # seasons with a salary, this one included
    player_id: str = ""  # NBA.com id, from the address of his photo


@dataclass
class TeamPage:
    standard: int
    players: list[RosterSpot]
    cap_room_mm: float  # cap minus salaries, below zero for most teams


@dataclass
class League:
    """Everything read from the site, keyed by team code."""

    updated: date
    apron_salary: dict[str, Amount]
    hard_cap: dict[str, str]
    mid_level: dict[str, tuple[str, Amount | None, Amount | None]]  # type, mid-level left, bi-annual left
    trade_exceptions: list[tuple[str, str, Amount, date]]
    restrictions: list[tuple[str, str, date | None, str]]  # team, player, tradeable from, other
    two_way_signings: list[tuple[str, str, date]]
    teams: dict[str, TeamPage]


def amount(text: str) -> Amount | None:
    """The first dollar figure in ``text``, or None if it is a dash or blank."""
    m = re.search(r"\$([\d,]+)(?:\.(\d+))?\s*([MK]?)", text)
    if not m:
        if text.strip(" -–—"):
            raise PageError(f"Expected a dollar amount, found {text!r}.")
        return None
    unit = {"M": 1.0, "K": 1e-3, "": 1e-6}[m[3]]
    decimals = m[2] or ""
    return Amount(float(f"{m[1].replace(',', '')}.{decimals or 0}") * unit, unit * 10 ** -len(decimals))


def day(text: str) -> date | None:
    m = re.search(r"\b(\d{1,2}/\d{1,2}/\d{2})\b", text)
    return datetime.strptime(m[1], "%m/%d/%y").date() if m else None


def team_code(cell: Cell) -> str:
    for link in cell.links:
        if "/team/" in link and (code := TEAMS.get(link.rstrip("/").split("-")[-1])):
            return code
    for word in re.findall(r"[a-z0-9]+", cell.text.lower()):
        if word in TEAMS:
            return TEAMS[word]
    raise PageError(f"No team in {cell.text!r}.")


def _text(node) -> str:
    return " ".join(" ".join(node.itertext()).split())


def read_tables(page: str) -> list[Table]:
    """Every table on the page, with the last heading before it."""
    tables, heading = [], ""
    for node in lxml_html.fromstring(page).iter("h1", "h2", "h3", "h4", "table"):
        if node.tag != "table":
            if not any(a.tag == "table" for a in node.iterancestors()):
                heading = _text(node)
            continue
        head = node.xpath("./thead/tr[last()]/*") or node.xpath(".//tr[1]/*")
        columns = [_text(c).strip("↕▲▼↑↓ ") for c in head]
        rows = []
        for tr in node.xpath("./tbody/tr") or node.xpath(".//tr")[1:]:
            cells = [Cell(_text(td), td.xpath(".//a/@href"), td.xpath(".//img/@src")) for td in tr.xpath("./td|./th")]
            if len(cells) == len(columns):
                rows.append(dict(zip(columns, cells)))
        caption = node.xpath("./caption")
        tables.append(Table(_text(caption[0]) if caption else heading, columns, rows))
    return tables


def _table(page: str, url: str, *columns: str) -> Table:
    found = [t for t in read_tables(page) if set(columns) <= set(t.columns)]
    if len(found) != 1 or not found[0].rows:
        raise PageError(f"{url}: expected one table with the columns {', '.join(columns)}, found {len(found)}.")
    return found[0]


def updated_on(page: str, url: str) -> date:
    m = re.search(r"Updated\s+(\d+/\d+/\d+)", _text(lxml_html.fromstring(page)))
    if not m:
        raise PageError(f"{url} has no 'Updated' date.")
    return day(m[1])


def player_name(cell: Cell) -> str:
    """The name in a player cell, without the team and position some tables add below it."""
    for link in cell.links:
        if "/player/" in link:
            # The address has no accents or punctuation, so use it only to find where the name ends.
            words = link.rstrip("/").split("/")[-1].count("-") + 1
            slug = re.sub(r"[^a-z0-9]", "", link.rstrip("/").split("/")[-1])
            for n in range(1, words + 3):
                name = " ".join(cell.text.split()[:n])
                if plain(name) == slug:
                    return name
    return cell.text


def plain(name: str) -> str:
    """Letters only, without accents, for comparing names."""
    return normalize_name(name).replace(" ", "")


def read_hard_cap(page: str) -> tuple[dict[str, Amount], dict[str, str]]:
    apron, caps = {}, {}
    for row in _table(page, HARD_CAP, "Team", "Hard Cap", "Apron Salary").rows:
        code, text = team_code(row["Team"]), row["Hard Cap"].text.lower()
        apron[code] = amount(row["Apron Salary"].text)
        capped = "hard capped" in text and "not hard capped" not in text
        if capped and not re.search("1st|2nd", text):
            raise PageError(f"{HARD_CAP}: cannot tell which hard cap {text!r} is.")
        caps[code] = ("first" if "1st" in text else "second") if capped else ""
    return apron, caps


def read_mid_level(page: str) -> dict[str, tuple[str, Amount | None, Amount | None]]:
    out = {}
    for row in _table(page, MID_LEVEL, "Team", "Mid-Level Type", "Mid-Level Left", "Bi-Annual Left").rows:
        kind = row["Mid-Level Type"].text.lower()
        if kind not in {"non-taxpayer", "taxpayer", "room", "none"}:
            raise PageError(f"{MID_LEVEL}: unknown mid-level type {kind!r}.")
        left = [amount(row[c].text) for c in ("Mid-Level Left", "Bi-Annual Left")]
        out[team_code(row["Team"])] = (kind, *left)
    return out


def read_trade_exceptions(page: str) -> list[tuple[str, str, Amount, date]]:
    rows = _table(page, TRADE_EXCEPTIONS, "Team", "Created By", "Value", "Expires").rows
    return [
        (team_code(r["Team"]), player_name(r["Created By"]), amount(r["Value"].text), day(r["Expires"].text))
        for r in rows
    ]


def read_restrictions(page: str) -> list[tuple[str, str, date | None, str]]:
    rows = _table(page, RESTRICTIONS, "Player", "Team", "Tradeable From", "Other").rows
    return [
        (team_code(r["Team"]), player_name(r["Player"]), day(r["Tradeable From"].text), r["Other"].text.strip(" -–—"))
        for r in rows
    ]


def read_two_way_signings(page: str) -> list[tuple[str, str, date]]:
    out = []
    for r in _table(page, TRANSACTIONS, "Date", "Type", "Team", "Transaction").rows:
        if r["Type"].text == "Two-Way" and (m := re.search(r"(?i)\bsigned (.+?) to a two-way", r["Transaction"].text)):
            out.append((team_code(r["Team"]), m[1], day(r["Date"].text)))
    return out


def read_team(page: str, url: str, season_id: str) -> TeamPage:
    tables = [t for t in read_tables(page) if "active roster" in t.heading.lower() and season_id in t.columns]
    count = re.search(r"(\d+)/15", tables[0].heading) if len(tables) == 1 else None
    if not count:
        raise PageError(f"{url}: expected one active roster table for {season_id} with a count such as 15/15.")
    seasons = [c for c in tables[0].columns if re.fullmatch(r"\d{4}-\d\d", c)]
    players = []
    for row in tables[0].rows:
        name, pay = player_name(row["Player"]), row[season_id].text
        if not name or name.lower().startswith("total"):
            continue
        two_way = "two-way" in pay.lower()
        salary = None if two_way else amount(pay)
        if salary is None and not two_way:
            raise PageError(f"{url}: no salary for {name}.")
        # "UFA / $16.8M" is what he could cost as a free agent, not a season under contract.
        paid = sum(row[s].text.startswith("$") for s in seasons)
        photo = next((m[1] for i in row["Player"].images if (m := re.search(r"/(\d+)\.png$", i))), "")
        players.append(RosterSpot(name, salary, paid, photo))
    summary = _table(page, url, "CAP", season_id)
    lines = {r["CAP"].text.lower(): amount(r[season_id].text) for r in summary.rows if "$" in r[season_id].text}
    if not {"salary cap", "active salary"} <= set(lines):
        raise PageError(f"{url}: the summary table has no salary cap or active salary.")
    dead = lines["dead money"].mm if "dead money" in lines else 0.0
    return TeamPage(int(count[1]), players, lines["salary cap"].mm - lines["active salary"].mm - dead)


def _file_name(url: str) -> str:
    return urlparse(url).path.strip("/").replace("/", "_") + ".html"


class Pages:
    """Pages by address: from ``folder`` if given, otherwise from the site, saved to ``save_to`` if given."""

    def __init__(self, folder: Path | None = None, save_to: Path | None = None):
        self.folder, self.save_to = folder, save_to
        self.rules: RobotFileParser | None = None
        self.session = None

    def _download(self, url: str) -> str:
        import requests

        if self.session is None:
            self.session = requests.Session()
            self.rules = RobotFileParser()
            robots = self.session.get(urljoin(SITE, "robots.txt"), timeout=30)
            self.rules.parse(robots.text.splitlines() if robots.ok else [])
        else:
            time.sleep(SECONDS_BETWEEN_REQUESTS)
        if not self.rules.can_fetch("*", url):
            raise PageError(f"{SITE}robots.txt does not allow {url}.")
        reply = self.session.get(url, timeout=30)
        if not reply.ok:
            raise PageError(f"{url} answered {reply.status_code}.")
        reply.encoding = "utf-8"
        return reply.text

    def get(self, url: str) -> str:
        if self.folder:
            path = self.folder / _file_name(url)
            if not path.is_file():
                raise PageError(f"{path} is missing: save {url} there.")
            return path.read_text(encoding="utf-8")
        page = self._download(url)
        if self.save_to:
            self.save_to.mkdir(parents=True, exist_ok=True)
            (self.save_to / _file_name(url)).write_text(page, encoding="utf-8")
        return page


def read_league(pages: Pages, season_id: str) -> League:
    html = {url: pages.get(url) for url in LEAGUE_PAGES}
    dates = [updated_on(html[url], url) for url in LEAGUE_PAGES]
    apron, hard_cap = read_hard_cap(html[HARD_CAP])
    # The menu links to every team's page.
    links = lxml_html.fromstring(html[HARD_CAP]).xpath("//a[starts-with(@href, '/team/')]/@href")
    addresses = {team_code(Cell("", [x])): urljoin(SITE, x) for x in links}
    mid_level = read_mid_level(html[MID_LEVEL])
    for name, found in (("hard cap", apron), ("mid-level", mid_level), ("team page", addresses)):
        if set(found) != set(TEAMS.values()):
            raise PageError(f"The {name} list has {len(found)} teams, not 30.")
    teams = {}
    for code, url in sorted(addresses.items()):
        page = pages.get(url)
        dates.append(updated_on(page, url))
        teams[code] = read_team(page, url, season_id)
    return League(
        updated=min(dates),
        apron_salary=apron,
        hard_cap=hard_cap,
        mid_level=mid_level,
        trade_exceptions=read_trade_exceptions(html[TRADE_EXCEPTIONS]),
        restrictions=read_restrictions(html[RESTRICTIONS]),
        two_way_signings=read_two_way_signings(html[TRANSACTIONS]),
        teams=teams,
    )
