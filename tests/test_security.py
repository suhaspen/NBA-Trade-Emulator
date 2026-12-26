"""What the server must not give away or do for other sites. Script injection is tested in the frontend."""

import re
import subprocess

import pytest
from fastapi.testclient import TestClient

from webapp import BASE_DIR, app, get_player_pool

from tests.trade_builder import real_pool, roster, side, simple_trade, trade

SCRIPT = '<script>alert("x")</script>'


@pytest.fixture(scope="module")
def client():
    app.dependency_overrides[get_player_pool] = real_pool
    yield TestClient(app, raise_server_exceptions=False)
    app.dependency_overrides.clear()


@pytest.mark.parametrize("origin", ["https://evil.example", "null", "http://localhost:5173.evil.example", "https://localhost:5173", "http://localhost:9999"])
def test_other_sites_cannot_read_answers(client, origin):
    for r in (
        client.get("/api/teams", headers={"Origin": origin}),
        client.post("/api/analyze", json=simple_trade(), headers={"Origin": origin}),
        client.options("/api/analyze", headers={"Origin": origin, "Access-Control-Request-Method": "POST"}),
    ):
        assert "access-control-allow-origin" not in r.headers


@pytest.mark.parametrize("origin", ["http://localhost:5173", "http://127.0.0.1:5173"])
def test_the_development_server_can(client, origin):
    r = client.get("/api/teams", headers={"Origin": origin})
    assert r.headers["access-control-allow-origin"] == origin


@pytest.mark.parametrize(
    "path",
    [
        "/webapp.py", "/data/players.csv", "/.git/config", "/.env", "/etc/passwd", "/requirements.txt",
        "/assets/../webapp.py", "/assets/%2e%2e/%2e%2e/%2e%2e/webapp.py", "/assets/..%2f..%2f..%2fwebapp.py",
        "/assets/....//....//webapp.py", "/assets//etc/passwd", "/%2e%2e/%2e%2e/etc/passwd", "/api/../webapp.py",
    ],
)  # fmt: skip
def test_files_outside_the_built_page_are_not_served(client, path):
    r = client.get(path)
    assert r.status_code in (400, 404)
    assert "import" not in r.text and "root:" not in r.text


def test_hostile_text_comes_back_only_as_json(client):
    body = trade(side(SCRIPT, roster("OKC")[:1]), side("DEN", roster("DEN")[:1]))
    answers = [
        client.post("/api/analyze", json=body),
        client.get("/api/team-cap", params={"team": SCRIPT}),
        client.post("/api/analyze", json=trade({**side("OKC"), "players": [{"query": SCRIPT}]}, side("DEN"))),
        client.post("/api/analyze", json=trade(side("OKC", picks=[SCRIPT]), side("DEN"))),
    ]
    for r in answers:
        assert r.headers["content-type"] == "application/json"


@pytest.mark.parametrize("text", ["../../etc/passwd", "/etc/passwd", "..\\..\\webapp.py", "file:///etc/passwd"])
def test_a_team_or_search_is_never_used_as_a_file_name(client, text):
    for path, name in (("/api/team-cap", "team"), ("/api/cash-and-rights", "team"), ("/api/picks", "team"), ("/api/players", "q")):
        r = client.get(path, params={name: text})
        assert r.status_code == 200 and "root:" not in r.text


def test_an_unexpected_error_does_not_show_the_code(client, monkeypatch):
    def broken(*_, **__):
        raise RuntimeError("secret detail")

    monkeypatch.setattr("webapp.analyze_trade", broken)
    r = client.post("/api/analyze", json=simple_trade())
    assert r.status_code == 500 and r.text == "Internal Server Error"


def test_only_one_route_besides_the_check_accepts_a_post():
    routes = {(m, r.path) for r in app.routes for m in getattr(r, "methods", None) or () if m not in ("GET", "HEAD")}
    assert routes == {("POST", "/api/analyze"), ("POST", "/api/reload-pool")}


def test_no_keys_or_passwords_are_in_the_repository():
    secret = re.compile(
        r"AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|sk-[A-Za-z0-9_-]{24,}|xox[abp]-[0-9A-Za-z-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY"
    )
    listed = subprocess.run(["git", "ls-files", "-z"], cwd=BASE_DIR, capture_output=True, text=True)
    if listed.returncode:
        pytest.skip("not a git checkout")
    found = []
    for name in listed.stdout.split("\0"):
        path = BASE_DIR / name
        if name and path.is_file() and path.stat().st_size < 2_000_000 and secret.search(path.read_text("utf-8", "ignore")):
            found.append(name)
    assert found == []
