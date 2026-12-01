"""Live E2E integration verification of ParquesServer across US1-US5 over real WebSockets."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from websockets.sync.client import ClientConnection, connect

from src.config import ServerConfig
from src.server import create_server


def _recv_until(
    ws: ClientConnection,
    predicate: Any,
    *,
    timeout: float = 3.0,
) -> dict[str, Any]:
    while True:
        msg = json.loads(ws.recv(timeout=timeout))
        if predicate(msg):
            return msg


def test_e2e_live_server_us1_to_us5_over_websockets(tmp_path: Path) -> None:
    """Exercises real server wiring: auth, room state on login, Berkeley sync, initial roll, bot, and stats."""
    db_path = tmp_path / "e2e_parques.db"
    server = create_server(
        ServerConfig(
            host="127.0.0.1",
            port=0,
            db_path=db_path,
            turn_timeout_seconds=10.0,
            berkeley_timeout_ms=500,
        ),
        ping_interval=None,
        close_timeout=0.1,
    )
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    try:
        with connect(url, open_timeout=2.0, close_timeout=0.2) as ws1:
            # 1. Register + Login player 1
            ws1.send(
                json.dumps(
                    {
                        "event": "auth.register",
                        "request_id": "reg-1",
                        "payload": {"username": "ana_e2e", "password": "secret123"},
                    }
                )
            )
            assert (
                json.loads(ws1.recv(timeout=2.0))["event"] == "auth.registered"
            )
            ws1.send(
                json.dumps(
                    {
                        "event": "auth.login",
                        "request_id": "log-1",
                        "payload": {"username": "ana_e2e", "password": "secret123"},
                    }
                )
            )
            auth1 = json.loads(ws1.recv(timeout=2.0))
            assert auth1["event"] == "auth.authenticated"
            tok1 = auth1["payload"]["session_token"]

            # Join + select color + add bot
            ws1.send(
                json.dumps(
                    {
                        "event": "room.join",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            assert (
                json.loads(ws1.recv(timeout=2.0))["event"] == "room.state_updated"
            )

            # 2. Second client logs in and immediately receives current room state
            with connect(url, open_timeout=2.0, close_timeout=0.2) as ws2:
                ws2.send(
                    json.dumps(
                        {
                            "event": "auth.register",
                            "payload": {
                                "username": "luis_e2e",
                                "password": "secret123",
                            },
                        }
                    )
                )
                assert (
                    json.loads(ws2.recv(timeout=2.0))["event"]
                    == "auth.registered"
                )
                ws2.send(
                    json.dumps(
                        {
                            "event": "auth.login",
                            "payload": {
                                "username": "luis_e2e",
                                "password": "secret123",
                            },
                        }
                    )
                )
                auth2 = json.loads(ws2.recv(timeout=2.0))
                assert auth2["event"] == "auth.authenticated"
                tok2 = auth2["payload"]["session_token"]
                ws2.send(
                    json.dumps(
                        {
                            "event": "room.join",
                            "session_token": tok2,
                            "room_id": "global",
                            "payload": {},
                        }
                    )
                )
                room_sync = _recv_until(
                    ws2, lambda m: m["event"] == "room.state_updated"
                )
                assert [
                    p["display_name"]
                    for p in room_sync["payload"]["participants"]
                ] == ["ana_e2e", "luis_e2e"]
                ws2.send(
                    json.dumps(
                        {
                            "event": "room.leave",
                            "session_token": tok2,
                            "room_id": "global",
                            "payload": {},
                        }
                    )
                )
                _recv_until(ws1, lambda m: m["event"] == "room.state_updated")

            # 3. Query stats for zero-history user before match
            ws1.send(
                json.dumps(
                    {
                        "event": "stats.query",
                        "session_token": tok1,
                        "payload": {},
                    }
                )
            )
            stats_msg = _recv_until(
                ws1, lambda m: m["event"] == "stats.response"
            )
            assert stats_msg["delivery"] == "unicast"
            assert stats_msg["payload"]["target_probability"]["has_history"] is False

            # 4. Select color, add Bot, start match, complete Berkeley sync & initial roll
            ws1.send(
                json.dumps(
                    {
                        "event": "room.select_color",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {"color": "RED"},
                    }
                )
            )
            _recv_until(ws1, lambda m: m["event"] == "room.state_updated")

            ws1.send(
                json.dumps(
                    {
                        "event": "room.add_bot",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            _recv_until(ws1, lambda m: m["event"] == "room.state_updated")

            ws1.send(
                json.dumps(
                    {
                        "event": "room.start_match",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            sync_req = _recv_until(
                ws1, lambda m: m["event"] == "time.sync_request"
            )
            ws1.send(
                json.dumps(
                    {
                        "event": "time.sync_client_time",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {
                            "sync_id": sync_req["payload"]["sync_id"],
                            "client_time_ms": sync_req["payload"]["server_t0_ms"],
                        },
                    }
                )
            )
            started = _recv_until(ws1, lambda m: m["event"] == "match.started")
            assert started["payload"]["phase"] == "INITIAL_ROLL"
    finally:
        server.shutdown()
