"""Missing, extreme and hostile input. The API must refuse it in words or answer it, and never break."""

import json

import pytest
from fastapi.testclient import TestClient

from webapp import app, get_player_pool

from tests.trade_builder import known_bug, real_pool, roster, side, simple_trade, trade

OKC, DEN = roster("OKC"), roster("DEN")


@pytest.fixture(scope="module")
def client():
    app.dependency_overrides[get_player_pool] = real_pool
    # As a browser sees it: an unhandled error is a 500, not an exception.
    yield TestClient(app, raise_server_exceptions=False)
    app.dependency_overrides.clear()


def analyze(client, body):
    """Posts a body, or JSON text for values such as NaN that ``json=`` will not send."""
    text = body if isinstance(body, (str, bytes)) else json.dumps(body)
    return client.post("/api/analyze", content=text, headers={"Content-Type": "application/json"})


def with_okc(**fields):
    body = simple_trade()
    body["team_a"].update(fields)
    return body


def assert_refused(r, *codes):
    assert r.status_code in (codes or (400, 422)), f"{r.status_code} {r.text[:300]}"
    assert r.json()["detail"]


# --- Bodies that are not a trade ---


@pytest.mark.parametrize(
    "text",
    [b"", b"{", b"[]", b"null", b'"trade"', b"\xff\xfe", b"{}", b'{"team_a": {}}', b'{"a":' * 3000, b"[" * 5000],
    ids=["empty", "cut off", "list", "null", "text", "not utf-8", "no teams", "one team", "deep object", "deep list"],
)
def test_a_body_that_is_not_a_trade_is_refused(client, text):
    assert_refused(analyze(client, text), 422, 400)


def test_a_wrong_method_is_refused(client):
    assert client.get("/api/analyze").status_code == 405
    assert client.post("/api/teams").status_code == 405


@pytest.mark.parametrize("path", ["/api/picks", "/api/team-cap", "/api/cash-and-rights"])
@pytest.mark.parametrize("year", ["x", "", "2027.5", "20 27"])
def test_a_season_that_is_not_a_year_is_refused(client, path, year):
    assert_refused(client.get(path, params={"team": "OKC", "league_year": year}), 422)


@pytest.mark.parametrize("path", ["/api/team-cap", "/api/cash-and-rights"])
def test_a_missing_team_is_refused(client, path):
    assert_refused(client.get(path), 422)


@pytest.mark.parametrize("path", ["/api/players", "/api/picks", "/api/team-cap", "/api/cash-and-rights"])
@pytest.mark.parametrize("team", ["", "  ", "XYZ", "\x00", "🏀", "<b>", "' OR 1=1", "A" * 10_000])
def test_a_strange_team_gets_an_answer(client, path, team):
    assert client.get(path, params={"team": team, "roster": True}).status_code == 200


@pytest.mark.parametrize("year", [-1, 0, 1, 1900, 2100, 99_999, 10**30])
@pytest.mark.parametrize("path", ["/api/picks", "/api/team-cap", "/api/cash-and-rights"])
def test_a_season_far_away_gets_an_answer(client, path, year):
    assert client.get(path, params={"team": "OKC", "league_year": year}).status_code == 200


# --- Player search ---


@pytest.mark.parametrize("q", ["", " ", "'", '"', "%", "_", "é", "李", "\x00", "a" * 10_000, "'; DROP TABLE players"])
def test_any_text_can_be_searched(client, q):
    assert client.get("/api/players", params={"q": q}).status_code == 200


@known_bug("the search text is read as a regular expression, so these characters crash the request.")
@pytest.mark.parametrize("q", ["(", "[a", "*", "\\", "+"])
def test_symbols_can_be_searched(client, q):
    assert client.get("/api/players", params={"q": q}).status_code == 200


@known_bug("the search text is read as a regular expression, so a dot matches every name.")
def test_a_dot_matches_only_names_with_a_dot(client):
    players = client.get("/api/players", params={"q": "."}).json()["players"]
    assert all("." in p["player_name"] for p in players)


# --- Players in a trade ---


@pytest.mark.parametrize("spec", [{}, {"query": ""}, {"query": "  "}, {"player_id": 0}, {"player_id": -1}, {"player_id": 10**30}])
def test_a_player_who_is_not_named_is_refused(client, spec):
    assert_refused(analyze(client, with_okc(players=[spec])), 400)


@pytest.mark.parametrize("query", ["Nobody At All", "Shai  Gilgeous", "<script>", "a" * 5000])
def test_a_name_that_matches_no_one_is_refused(client, query):
    assert_refused(analyze(client, with_okc(players=[{"query": query}])), 400)


@known_bug("a name with no Latin letters is cut down to nothing, which matches the first player on the team.")
@pytest.mark.parametrize("query", ["李", "!!!", "...", "(((", "\x00"])
def test_a_name_with_no_latin_letters_does_not_pick_someone_else(client, query):
    assert_refused(analyze(client, with_okc(players=[{"query": query}])), 400)


@pytest.mark.parametrize("query", ["jokic", "Jokić", "JOKIC", "nikola jokic", "Jokić "])
def test_accents_and_case_do_not_matter(client, query):
    body = trade(side("OKC", OKC[:1]), {**side("DEN"), "players": [{"query": query}]})
    assert "Nikola Jokić" in [p["player_name"] for p in analyze(client, body).json()["profiles"]]


@pytest.mark.parametrize(
    "players",
    [[{"player_id": OKC[0]}] * 2, [{"player_id": DEN[0]}], [{"player_id": OKC[0], "to": "OKC"}], [{"player_id": OKC[0], "to": "BOS"}]],
    ids=["twice", "sent by both teams", "to his own team", "to a team that is not in the trade"],
)
def test_an_impossible_player_is_refused(client, players):
    assert_refused(analyze(client, with_okc(players=players)), 400)


def test_more_than_twenty_players_are_refused(client):
    assert_refused(analyze(client, with_okc(players=[{"player_id": i} for i in range(1, 22)])), 422)


# --- Numbers ---

NUMBERS = {
    "first_apron_room_mm": lambda v: {"first_apron_room_mm": v},
    "cap_room_mm": lambda v: {"cap_room_mm": v},
    "exception": lambda v: {"exceptions": [{"kind": "trade_exception", "amount_mm": v}]},
    "cash": lambda v: {"cash": [{"amount_mm": v}]},
    "match_salary_mm": lambda v: {"players": [{"player_id": OKC[0], "match_salary_mm": v}]},
}


@pytest.mark.parametrize("name", [n for n in NUMBERS if n != "match_salary_mm"])
@pytest.mark.parametrize("value", [1e9, -1e9, 1e308, "ten", "", [], {}, "1,5"])
def test_an_amount_out_of_range_or_not_a_number_is_refused(client, name, value):
    assert_refused(analyze(client, with_okc(**NUMBERS[name](value))), 422)


@known_bug("NaN and infinity are refused, but building the refusal fails, so the answer is a 500 with no reason.")
@pytest.mark.parametrize("name", NUMBERS)
@pytest.mark.parametrize("value", ["NaN", "Infinity", "-Infinity", "1e400"])
def test_a_number_that_is_not_finite_is_refused(client, name, value):
    text = json.dumps(with_okc(**NUMBERS[name]("HERE"))).replace('"HERE"', value)
    assert_refused(analyze(client, text))


@known_bug("a matching salary has no limits, so a negative one is used and lowers the other team's incoming salary.")
@pytest.mark.parametrize("value", [-0.01, -50, 1e9, 1e308])
def test_a_matching_salary_that_cannot_be_right_is_refused(client, value):
    assert_refused(analyze(client, with_okc(**NUMBERS["match_salary_mm"](value))))


@pytest.mark.parametrize("size", [-1, 22, 1.5, "many"])
def test_a_roster_size_that_cannot_be_right_is_refused(client, size):
    assert_refused(analyze(client, with_okc(standard_players=size)), 422)


@pytest.mark.parametrize("amount", [0, -1])
def test_cash_must_be_above_zero(client, amount):
    assert_refused(analyze(client, with_okc(cash=[{"amount_mm": amount}])), 422)


# --- Choices ---


@known_bug("an unknown tier is quietly read as below the first apron, the most generous one, and no assumption is shown.")
@pytest.mark.parametrize("tier", ["", "AUTO", "second apron", "third_apron"])
def test_an_unknown_tier_is_refused(client, tier):
    assert_refused(analyze(client, with_okc(salary_bracket=tier)))


@pytest.mark.parametrize("fields", [{"hard_cap": "third"}, {"exceptions": [{"kind": "magic", "amount_mm": 5}]}, {"salary_bracket": None}])
def test_an_unknown_choice_is_refused(client, fields):
    assert_refused(analyze(client, with_okc(**fields)), 422)


def test_more_than_eight_exceptions_are_refused(client):
    many = [{"kind": "trade_exception", "amount_mm": 1}] * 9
    assert_refused(analyze(client, with_okc(exceptions=many)), 422)


@pytest.mark.parametrize("day", ["2026-02-30", "2026-13-01", "tomorrow", "", "26/12/2026", True])
def test_a_day_that_does_not_exist_is_refused(client, day):
    assert_refused(analyze(client, simple_trade(trade_date=day)), 422)


@pytest.mark.parametrize("day", ["0001-01-01", "1999-12-31", "2028-02-29", "9999-12-31"])
def test_a_day_the_data_does_not_cover_is_said_to_be_unchecked(client, day):
    checks = analyze(client, simple_trade(trade_date=day)).json()["trade_rules"]["team_a"]
    assert ("Player restrictions", "unchecked") in [(c["rule"], c["status"]) for c in checks]


@pytest.mark.parametrize("year", [-1, 1900, 2100, 99_999])
def test_a_season_without_aprons_says_so(client, year):
    salary = analyze(client, simple_trade(league_year=year)).json()["salary"]
    assert salary["first_apron_mm"] is None and salary["team_a_apron_after_mm"] is None


@pytest.mark.parametrize(
    "fields",
    [{"picks": ["nope"]}, {"picks": ["DEN_2031_1st"]}, {"draft_rights": [{"id": "nope"}]}, {"cash": [{"amount_mm": 1, "to": "OKC"}]}],
    ids=["unknown pick", "another team's pick", "unknown rights", "cash to itself"],
)
def test_an_asset_the_team_cannot_send_is_refused(client, fields):
    assert_refused(analyze(client, with_okc(**fields)), 400)


@pytest.mark.parametrize("label", ["DEN", "den ", "Den"])
def test_the_same_team_twice_is_refused(client, label):
    assert_refused(analyze(client, with_okc(label=label)), 400)


@pytest.mark.parametrize("label", ["", " ", "🏀", "My team", "x" * 1000])
def test_a_made_up_team_can_trade_but_its_figures_are_unchecked(client, label):
    data = analyze(client, trade(side(label, OKC[:1]), side("DEN", DEN[:2]))).json()
    assert ("Roster size", "unchecked") in [(c["rule"], c["status"]) for c in data["trade_rules"]["team_a"]]


def test_an_empty_trade_is_never_simply_allowed(client):
    assert analyze(client, trade(side("OKC"), side("DEN"))).json()["trade_rules"]["status"] == "conditional"


def test_with_three_teams_each_asset_needs_a_destination_and_each_team_a_part(client):
    a, b, c = side("OKC", OKC[:1]), side("DEN", DEN[:1], to="OKC"), side("BOS")
    assert_refused(analyze(client, trade(a, b, c)), 400)
    a = side("OKC", OKC[:1], to="DEN")
    r = analyze(client, trade(a, b, c))
    assert_refused(r, 400)
    assert "BOS" in r.json()["detail"]


def test_unknown_fields_are_ignored_so_newer_links_still_open(client):
    body = with_okc(something_new=1)
    body["another"] = {"x": 1}
    assert analyze(client, body).status_code == 200
