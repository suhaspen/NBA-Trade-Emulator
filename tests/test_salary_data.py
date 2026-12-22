"""Contract parsing and name matching (synthetic pages; no network)."""

import json

import pandas as pd
import pytest

from salary_data import merge_file, merge_salaries_into_players, parse_team_contracts, split_suffix


def _page(rows, waived=(), notes=()) -> str:
    """Same markup as a team contract page: (name, this season, next season) rows."""

    def tr(row, cls=""):
        name, y1, y2 = row
        return (
            f"<tr class='{cls}'><th data-stat='player'>{name}</th><td data-stat='age_today'>25</td>"
            f"<td data-stat='y1'>{y1}</td><td data-stat='y2'>{y2}</td></tr>"
        )

    note_rows = "".join(
        f"<tr><th data-stat='player'>{n}</th><td data-stat='notes'>{text}</td></tr>" for n, text in notes
    )
    return (
        "<html><body><table><thead><tr><th data-stat='player'>Player</th><th data-stat='age_today'>Age</th>"
        "<th data-stat='y1'>2026-27</th><th data-stat='y2'>2027-28</th></tr></thead><tbody>"
        + "".join(tr(r) for r in rows)
        + "<tr class='thead'><td colspan='4'></td></tr>"
        + "".join(tr(r, "partial_table") for r in waived)
        + "</tbody><tfoot><tr><th data-stat='player'>Team Totals</th><td data-stat='y1'>$99</td></tr></tfoot></table>"
        + f"<!-- <table><tbody>{note_rows}</tbody></table> --></body></html>"
    )


def _merge(players, **pages):
    contracts = pd.concat(
        [parse_team_contracts(p, team, "2026-27") for team, p in pages.items()], ignore_index=True
    )
    stats = pd.DataFrame(players, columns=["player_name", "team"])
    merged, unknown = merge_salaries_into_players(stats, contracts)
    return merged["salary_2023_24"].tolist(), dict(zip(unknown["player_name"], unknown["reason"]))


def test_split_suffix():
    assert split_suffix("jimmy butler iii") == ("jimmy butler", "iii")
    assert split_suffix("ivica zubac") == ("ivica zubac", "")


def test_parse_team_page():
    page = _page(
        [("Al One", "$3,000,000", "$3,100,000"), ("Bo Two", "", "")],
        waived=[("Cy Three", "$2,000,000", "")],
        notes=[("Bo Two", "Signed two-way contract July 5, 2026.")],
    )
    df = parse_team_contracts(page, "AAA", "2026-27").set_index("player_name_sal")
    assert list(df.index) == ["Al One", "Bo Two", "Cy Three"], "totals row must be skipped"
    assert df.loc["Al One", "salary_2023_24"] == 3_000_000
    assert df.loc["Al One", "contract_years_remaining"] == 2
    assert df.loc["Bo Two", "status"] == "two-way contract"
    assert df["active"].tolist() == [True, True, False]


def test_missing_season_raises_instead_of_using_another_year():
    with pytest.raises(ValueError, match="no 2025-26 salaries"):
        parse_team_contracts(_page([("Al One", "$1", "")]), "AAA", "2025-26")


def test_blocked_page_raises():
    with pytest.raises(RuntimeError, match="No contracts table"):
        parse_team_contracts("<html><body>Rate limited</body></html>", "AAA", "2026-27")


@pytest.mark.parametrize(
    ("stats_name", "contract_name"),
    [
        ("Jimmy Butler III", "Jimmy Butler"),  # suffix only in the stats
        ("GG Jackson", "GG Jackson II"),  # suffix only in the contracts
        ("Ronald Holland II", "Ron Holland"),  # suffix and nickname
        ("Luka Dončić", "Luka Doncic"),
        ("A.J. Green", "AJ Green"),
    ],
)
def test_name_variants_match(stats_name, contract_name):
    salaries, unknown = _merge([(stats_name, "AAA")], AAA=_page([(contract_name, "$2,500,000", "")]))
    assert salaries == [2_500_000.0]
    assert unknown == {}


def test_different_suffixes_do_not_match():
    salaries, unknown = _merge([("Al One Jr.", "AAA")], AAA=_page([("Al One III", "$9,000,000", "")]))
    assert pd.isna(salaries[0])
    assert unknown == {"Al One Jr.": "not on any team contract page"}


def test_one_contract_is_not_given_to_two_players():
    salaries, unknown = _merge(
        [("Al One", "AAA"), ("Al One Jr.", "BBB")], AAA=_page([("Al One", "$9,000,000", "")])
    )
    assert salaries[0] == 9_000_000.0
    assert pd.isna(salaries[1])
    assert list(unknown) == ["Al One Jr."]


def test_namesakes_are_split_by_team():
    salaries, _ = _merge(
        [("Al One", "AAA"), ("Al One", "BBB")],
        AAA=_page([("Al One", "$9,000,000", "")]),
        BBB=_page([("Al One", "$2,000,000", "")]),
    )
    assert salaries == [9_000_000.0, 2_000_000.0]


def test_money_owed_by_a_former_team_is_ignored():
    """Bradley Beal: PHO still pays $19.4M, but trading him from LAC moves $6.4M."""
    salaries, _ = _merge(
        [("Al One", "BBB")],
        AAA=_page([("Bo Two", "$1,000,000", "")], waived=[("Al One", "$19,400,000", "")]),
        BBB=_page([("Al One", "$6,400,000", "")]),
    )
    assert salaries == [6_400_000.0]


def test_reasons_for_unknown_salaries():
    page = _page(
        [("Bo Two", "", "")],
        waived=[("Cy Three", "$2,000,000", "")],
        notes=[("Bo Two", "Signed two-way contract July 5, 2026.")],
    )
    salaries, unknown = _merge([("Bo Two", "AAA"), ("Cy Three", "AAA"), ("Di Four", "AAA")], AAA=page)
    assert pd.Series(salaries).isna().all()
    assert unknown == {
        "Bo Two": "two-way contract, no salary listed",
        "Cy Three": "no active contract (waived or expired)",
        "Di Four": "not on any team contract page",
    }


def test_merge_file_writes_blanks_reasons_and_season(tmp_path, monkeypatch, capsys):
    csv = tmp_path / "players.csv"
    csv.write_text("player_name,team\nAl One III,AAA\nBo Two,AAA\n", encoding="utf-8")
    monkeypatch.setattr(
        "salary_data.fetch_bref_contracts_html", lambda url: _page([("Al One", "$3,000,000", "$3,100,000")])
    )

    merge_file(csv, season_id="2026-27")

    out = pd.read_csv(csv)
    assert out["salary_2023_24"].isna().tolist() == [False, True]
    assert out["contract_years_remaining"].iloc[0] == 2
    assert pd.read_csv(tmp_path / "unknown_salaries.csv")["player_name"].tolist() == ["Bo Two"]
    assert json.loads((tmp_path / "season.json").read_text())["salary_season"] == "2026-27"
    assert "1/2 players" in capsys.readouterr().out
