"""The update command, run on pages laid out like the real site's."""

import csv
import shutil
from datetime import date

import pytest

import merge_bref_salaries
from cap_sheet import DATA
from data_update.__main__ import main, run
from data_update.compare import FILES, HOLDS_FILE, read_rows
from data_update.pages import TEAMS, Amount, PageError, amount
from tests.fake_site import FakeSite

DAY = date(2026, 12, 26)


@pytest.fixture
def world(tmp_path):
    """A site that agrees with a copy of the data, and a function that updates the copy from it."""
    data = tmp_path / "data"
    shutil.copytree(DATA, data)
    site = FakeSite(data)

    def update(apply=True, today=DAY):
        return run(site.save(tmp_path / "pages"), data, apply=apply, today=today)

    def row(file, **match):
        found = [r for r in read_rows(data / file)[1] if all(r[k] == v for k, v in match.items())]
        return found[0] if len(found) == 1 else found

    site.update, site.row, site.data = update, row, data
    return site


def test_nothing_changes_when_the_site_agrees(world):
    text, sound = world.update()
    assert sound and "No changes." in text
    for name in FILES:
        columns, rows = read_rows(world.data / name)
        before = read_rows(DATA / name)[1]
        undated = [{k: v for k, v in r.items() if k != "as_of"} for r in rows]
        assert undated == [{k: v for k, v in r.items() if k != "as_of"} for r in before], name


def test_preview_writes_nothing(world):
    world.rosters["BOS"]["CJ McCollum"] = world.rosters["ATL"].pop("CJ McCollum")
    text, _ = world.update(apply=False)
    assert "CJ McCollum: ATL to BOS" in text
    assert all((world.data / n).read_bytes() == (DATA / n).read_bytes() for n in FILES)


def test_trade_moves_the_player_and_what_depends_on_his_team(world):
    # Brunson has a trade bonus, which is paid once. Wembanyama has a new extension, which stays.
    world.rosters["PHX"]["Jalen Brunson"] = world.rosters["NYK"].pop("Jalen Brunson") + 4
    world.rosters["CHA"]["Victor Wembanyama"] = world.rosters["SAS"].pop("Victor Wembanyama")
    next(r for r in world.restrictions if r["player"] == "Victor Wembanyama")["team"] = "CHA"
    text, sound = world.update()
    assert sound, text
    brunson = world.row("players.csv", player_name="Jalen Brunson")
    assert brunson["team"] == "PHO" and float(brunson["salary_2023_24"]) == pytest.approx(41.74e6)
    assert world.row("trade_salary_terms.csv", player="Jalen Brunson") == []
    assert world.row("trade_salary_terms.csv", player="Victor Wembanyama")["team"] == "CHO"
    assert world.row("trade_restrictions.csv", player="Victor Wembanyama")["team"] == "CHA"
    assert "check that his salary includes it" in text


def test_contract_changes(world):
    world.rosters["ATL"].pop("Corey Kispert")  # waived
    world.rosters["CHI"]["Drew Peterson"] = 2.45  # signed again after being off every roster
    world.rosters["BOS"]["Dillon Mitchell"] = 2.1  # two-way to standard
    world.rosters["ATL"]["Aaron Wiggins"] = None  # standard to two-way
    text, sound = world.update()
    assert sound, text
    assert world.row("unknown_salaries.csv", player_name="Corey Kispert")["reason"].startswith("off roster: on no roster")
    assert world.row("unknown_salaries.csv", player_name="Aaron Wiggins")["reason"].startswith("two-way")
    assert world.row("unknown_salaries.csv", player_name="Drew Peterson") == []
    assert world.row("unknown_salaries.csv", player_name="Dillon Mitchell") == []
    mitchell = world.row("players.csv", player_name="Dillon Mitchell")
    assert (mitchell["salary_2023_24"], mitchell["contract_years_remaining"]) == ("2100000.0", "1.0")
    assert world.row("players.csv", player_name="Corey Kispert")["salary_2023_24"] == ""


def test_absent_player_moves_too(world):
    world.rosters["MIA"]["Jimmy Butler"] = world.rosters["GSW"].pop("Jimmy Butler III")
    assert world.update()[1]
    assert world.row("absent_players.csv", player_name="Jimmy Butler III")["team"] == "MIA"


def test_cap_sheet(world):
    world.caps["POR"].update(apron_salary_mm="200.5", non_taxpayer_mle_mm="3.25", hard_cap="second", standard_players="14")
    world.caps["ORL"]["apron_salary_mm"] = "219.0"
    text, sound = world.update()
    assert sound, text
    por = world.row("team_caps.csv", team="POR")
    assert [por[c] for c in ("apron_salary_mm", "non_taxpayer_mle_mm", "hard_cap", "standard_players")] == ["200.5", "3.25", "second", "14"]
    assert por["bi_annual_mm"] == "5.477"  # shown as $5.48M
    # Orlando's note was about being $0.1M from the second apron.
    assert world.row("team_caps.csv", team="ORL")["check"] == "" and "Dropped the old note" in text


def test_exceptions_are_added_reduced_and_removed(world):
    keep = [r for r in world.exceptions if r["player"] != "Lonzo Ball"]
    next(r for r in keep if r["player"] == "Max Strus")["amount_mm"] = "4.5"
    world.exceptions = [*keep, {"team": "LAL", "player": "New Man", "amount_mm": "6.25", "expires": "2027-12-20"}]
    text, sound = world.update(today=date(2027, 1, 10))
    assert sound, text
    assert world.row("trade_exceptions.csv", player="Lonzo Ball") == []
    assert world.row("trade_exceptions.csv", player="Trae Young") == []  # ran out on 9 January
    assert world.row("trade_exceptions.csv", player="Max Strus")["amount_mm"] == "4.5"
    assert world.row("trade_exceptions.csv", player="New Man")["team"] == "LAL"


def test_restrictions(world):
    world.restrictions = [r for r in world.restrictions if r["player"] not in ("Al Horford", "Cam Thomas")]
    world.restrictions.append({"player": "CJ McCollum", "team": "ATL", "kind": "signed", "ends": "2027-06-01"})
    world.signings.append(("ATL", "RayJ Dennis", "2027-01-08"))
    text, sound = world.update(today=date(2027, 1, 10))
    assert sound, text
    names = {(r["player"], r["kind"]) for r in read_rows(world.data / "trade_restrictions.csv")[1]}
    assert {("CJ McCollum", "signed"), ("Spencer Jones", "matched_offer")} <= names
    assert not {("Al Horford", "one_year_veto"), ("Cam Thomas", "signed"), ("Neemias Queta", "signed")} & names
    # Rows from other sources stay until their date: Mitchell's was 8 January, Larsson's is 22 March.
    assert ("Pelle Larsson", "signed") in names and ("Donovan Mitchell", "signed") not in names
    assert world.row("trade_restrictions.csv", player="RayJ Dennis")["ends"] == "2027-02-07"


def test_matched_offer_shown_as_a_veto_is_not_doubled_and_unknown_wording_is_reported(world):
    world.restrictions.append({"player": "Spencer Jones", "team": "DEN", "kind": "one_year_veto", "ends": ""})
    world.restrictions.append({"player": "CJ McCollum", "team": "ATL", "kind": "something_new", "ends": ""})
    text, _ = world.update()
    assert "Spencer Jones" not in text and "CJ McCollum (ATL): the restriction “” was not understood" in text


def _hold(world, theirs):
    with (world.data / HOLDS_FILE).open("w", newline="") as f:
        out = csv.writer(f)
        out.writerow(["file", "team", "player", "column", "theirs", "reason"])
        out.writerow(["players.csv", "ATL", "Aaron Wiggins", "salary", theirs, "two better sources"])


def test_a_hold_keeps_our_figure_until_the_site_changes_its_own(world):
    world.rosters["ATL"]["Aaron Wiggins"] = 8.83
    _hold(world, "8.83")
    assert "Wiggins" not in world.update()[0]
    _hold(world, "8.7")
    text, _ = world.update()
    assert "$9.03M to $8.83M" in text and f"Delete the row in {HOLDS_FILE}" in text


def _too_many_gone(site):
    for team in ("ATL", "BOS", "BKN"):
        site.rosters[team] = {"Nobody Known": 2.0}


@pytest.mark.parametrize(
    "spoil, message",
    [
        (lambda s: s.caps["CLE"].update(apron_salary_mm="215"), "over its own hard cap"),
        (lambda s: setattr(s, "updated", "12/1/26"), "older than the cap sheet"),
        (_too_many_gone, "probably misread"),
    ],
    ids=["hard cap", "old page", "rosters gone"],
)
def test_an_update_that_cannot_be_right_is_not_written(world, spoil, message):
    spoil(world)
    text, sound = world.update()
    assert not sound and message in text
    assert all((world.data / n).read_bytes() == (DATA / n).read_bytes() for n in FILES)


def test_a_changed_page_stops_the_update(world):
    pages = world.save(world.data.parent / "pages")
    path = pages.folder / "cba_hard-cap.html"
    path.write_text(path.read_text().replace("Apron Salary", "Apron Total"))
    with pytest.raises(PageError, match="Apron Salary"):
        run(pages, world.data, today=DAY)
    path.unlink()
    with pytest.raises(PageError, match="missing"):
        run(pages, world.data, today=DAY)


def test_amounts():
    assert amount("$2.41M") == Amount(2.41, 0.01) and amount("—") is None
    assert amount("$944,000").mm == pytest.approx(0.944)
    assert amount("$2.41M").same(2.4123) and not amount("$2.41M").same(2.42)
    with pytest.raises(PageError):
        amount("unknown")
    assert len(set(TEAMS.values())) == 30


def command(monkeypatch, capsys, *args):
    """Run ``python -m data_update`` with these arguments. Returns what it printed and how it ended."""
    monkeypatch.setattr("sys.argv", ["data_update", *map(str, args)])
    try:
        main()
        end = None
    except SystemExit as e:
        end = e.code
    return capsys.readouterr().out, end


def test_the_command_previews_unless_told_to_write(world, tmp_path, monkeypatch, capsys):
    pages = tmp_path / "pages"
    world.save(pages)
    before = {n: (DATA / n).read_bytes() for n in FILES}
    out, end = command(monkeypatch, capsys, "--pages", pages)
    assert end is None
    assert "Nothing written: this is a preview. Add --apply to write it." in out
    assert {n: (DATA / n).read_bytes() for n in FILES} == before


def test_the_command_fails_when_a_page_is_missing(tmp_path, monkeypatch, capsys):
    out, end = command(monkeypatch, capsys, "--pages", tmp_path)
    assert out == ""
    assert end.startswith("Nothing written. ") and "is missing" in end


def test_the_command_fails_when_the_update_cannot_be_right(world, tmp_path, monkeypatch, capsys):
    world.updated = "1/1/26"
    pages = tmp_path / "pages"
    world.save(pages)
    out, end = command(monkeypatch, capsys, "--pages", pages)
    assert "Cannot be written" in out and "older than the cap sheet" in out
    assert "Nothing written." in end


def test_salary_command_passes_its_options_on(monkeypatch):
    calls = []
    monkeypatch.setattr(merge_bref_salaries, "merge_file", lambda *a: calls.append(a))
    monkeypatch.setattr("sys.argv", ["x", "--players", "a.csv", "--out", "b.csv", "--season", "2025-26", "--html-dir", "pages"])
    merge_bref_salaries.main()
    assert calls == [("a.csv", "b.csv", "2025-26", "pages")]
