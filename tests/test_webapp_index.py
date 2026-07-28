"""GET / serves the React build, or explains how to produce it."""

import pytest
from fastapi.testclient import TestClient

import webapp
from webapp import app


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


def test_index_503_when_build_missing(monkeypatch, tmp_path, client):
    """A fresh clone with no `npm run build` gets a readable 503, not a 500 or a traceback."""
    monkeypatch.setattr(webapp, "FRONTEND_DIST", tmp_path / "dist")
    r = client.get("/")

    assert r.status_code == 503
    assert r.headers["content-type"].startswith("text/plain")
    assert "npm run build" in r.text
    assert "frontend" in r.text
    # Must not read as a server fault, and must point at the API still being up.
    assert "/api/health" in r.text


def test_index_200_when_build_present(monkeypatch, tmp_path, client):
    """With a build on disk, the index file itself is served."""
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>built</title>", encoding="utf-8")
    monkeypatch.setattr(webapp, "FRONTEND_DIST", dist)

    r = client.get("/")
    assert r.status_code == 200
    assert "built" in r.text


def test_index_503_when_dist_exists_but_index_missing(monkeypatch, tmp_path, client):
    """A partial/interrupted build directory is still treated as unbuilt."""
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    monkeypatch.setattr(webapp, "FRONTEND_DIST", dist)

    r = client.get("/")
    assert r.status_code == 503
    assert "npm run build" in r.text


def test_api_routes_unaffected_when_build_missing(monkeypatch, tmp_path, client):
    """The 503 is scoped to the UI; the API keeps serving."""
    monkeypatch.setattr(webapp, "FRONTEND_DIST", tmp_path / "dist")
    assert client.get("/api/health").status_code == 200
    assert client.get("/").status_code == 503
