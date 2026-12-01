"""Unit and live-server tests for monolith HTTP static serving and WebSocket upgrade."""

from __future__ import annotations

import json
import socket
import threading
import urllib.error
import urllib.request
from pathlib import Path

from websockets.sync.client import connect

from src.config import ServerConfig
from src.network.client_thread import ClientThread, ConnectionRegistry
from src.network.http_static import build_static_http_response
from src.server import create_server


def _write_sample_dist(root: Path) -> Path:
    dist = root / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True)
    (dist / "index.html").write_text("<html><body>Parques Monolith</body></html>", encoding="utf-8")
    (dist / "favicon.svg").write_text("<svg></svg>", encoding="utf-8")
    (assets / "app-123.js").write_text("console.log('parques');", encoding="utf-8")
    return dist


def test_build_static_http_response_routes_and_traversal(tmp_path: Path) -> None:
    """Static response builder handles /, /healthz, assets, SPA fallback, 404, 405, and traversal."""
    dist = _write_sample_dist(tmp_path)
    (tmp_path / "secret.txt").write_text("do-not-leak", encoding="utf-8")

    health_resp = build_static_http_response("GET", "/healthz", dist).decode("utf-8")
    assert health_resp.startswith("HTTP/1.1 200 OK\r\n")
    assert "Content-Type: application/json; charset=utf-8\r\n" in health_resp
    assert health_resp.endswith('{"status":"ok"}')

    head_resp = build_static_http_response("HEAD", "/", dist)
    assert head_resp.startswith(b"HTTP/1.1 200 OK\r\n")
    assert head_resp.endswith(b"\r\n\r\n")

    js_resp = build_static_http_response("GET", "/assets/app-123.js", dist).decode("utf-8")
    assert "Content-Type: text/javascript; charset=utf-8\r\n" in js_resp
    assert "Cache-Control: public, max-age=31536000, immutable\r\n" in js_resp
    assert js_resp.endswith("console.log('parques');")

    spa_resp = build_static_http_response("GET", "/sala/global", dist).decode("utf-8")
    assert spa_resp.startswith("HTTP/1.1 200 OK\r\n")
    assert "Parques Monolith" in spa_resp

    missing_asset = build_static_http_response("GET", "/assets/missing.js", dist)
    assert missing_asset.startswith(b"HTTP/1.1 404 Not Found\r\n")

    traversal = build_static_http_response("GET", "/../secret.txt", dist)
    assert traversal.startswith(b"HTTP/1.1 404 Not Found\r\n")
    assert b"do-not-leak" not in traversal

    encoded_traversal = build_static_http_response("GET", "/%2e%2e/secret.txt", dist)
    assert encoded_traversal.startswith(b"HTTP/1.1 404 Not Found\r\n")
    assert b"do-not-leak" not in encoded_traversal

    method_err = build_static_http_response("POST", "/", dist)
    assert method_err.startswith(b"HTTP/1.1 405 Method Not Allowed\r\n")


def test_client_thread_serves_http_and_websocket_on_same_handler(tmp_path: Path) -> None:
    """ClientThread responds to plain HTTP GET without registering and upgrades WebSocket cleanly."""
    dist = _write_sample_dist(tmp_path)
    registry = ConnectionRegistry()
    disconnected: list[str] = []

    srv_http, cli_http = socket.socketpair()
    srv_http.settimeout(2.0)
    cli_http.settimeout(2.0)
    t_http = ClientThread(
        sock=srv_http,
        registry=registry,
        on_message=lambda _sid, _msg: None,
        on_disconnect=disconnected.append,
        socket_id="http-req",
        ping_interval=None,
        static_dir=dist,
    )
    t_http.start()
    try:
        cli_http.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
        raw = bytearray()
        while True:
            chunk = cli_http.recv(4096)
            if not chunk:
                break
            raw.extend(chunk)
        text = raw.decode("utf-8")
        assert text.startswith("HTTP/1.1 200 OK\r\n")
        assert "Parques Monolith" in text
        t_http.join(timeout=2.0)
        assert not t_http.is_alive()
        assert registry.active_ids() == []
        assert disconnected == []
    finally:
        cli_http.close()
        registry.close_all()


def test_live_monolith_server_serves_http_healthz_and_ws_on_single_port(tmp_path: Path) -> None:
    """ParquesServer serves static assets, /healthz, and /ws WebSockets on one port."""
    dist = _write_sample_dist(tmp_path)
    server = create_server(
        ServerConfig(
            host="127.0.0.1",
            port=0,
            db_path=tmp_path / "monolith.db",
            static_dir=dist,
        ),
        ping_interval=None,
        close_timeout=0.1,
    )
    server.start()
    try:
        base_http = f"http://127.0.0.1:{server.port}"
        with urllib.request.urlopen(f"{base_http}/", timeout=2.0) as resp:
            assert resp.status == 200
            assert "Parques Monolith" in resp.read().decode("utf-8")

        with urllib.request.urlopen(f"{base_http}/healthz", timeout=2.0) as resp:
            assert resp.status == 200
            assert json.loads(resp.read().decode("utf-8")) == {"status": "ok"}

        with urllib.request.urlopen(f"{base_http}/assets/app-123.js", timeout=2.0) as resp:
            assert resp.status == 200
            assert "text/javascript" in resp.headers.get("Content-Type", "")
            assert "console.log('parques');" in resp.read().decode("utf-8")

        try:
            urllib.request.urlopen(f"{base_http}/assets/missing.js", timeout=2.0)
            raise AssertionError("Expected 404 for missing asset")
        except urllib.error.HTTPError as exc:
            assert exc.code == 404

        with connect(f"ws://127.0.0.1:{server.port}/ws", open_timeout=2.0, close_timeout=0.2) as ws:
            ws.send(
                json.dumps(
                    {
                        "event": "auth.register",
                        "request_id": "mono-reg",
                        "payload": {"username": "mono_user", "password": "secret123"},
                    }
                )
            )
            reply = json.loads(ws.recv(timeout=2.0))
            assert reply["event"] == "auth.registered"
    finally:
        server.shutdown()
