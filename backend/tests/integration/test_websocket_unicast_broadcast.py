"""Integration tests for TCP WebSocket server, unicast/broadcast, and Global Exception Handler (T013)."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

import pytest
from websockets.sync.client import connect

from src.config import ServerConfig
from src.domain.enums import ErrorCode
from src.domain.exceptions import DomainError
from src.network.client_thread import ConnectionRegistry
from src.network.dispatcher import EventDispatcher
from src.server import ParquesServer


def _start_test_server(
    dispatcher: EventDispatcher, registry: ConnectionRegistry
) -> ParquesServer:
    config = ServerConfig(host="127.0.0.1", port=0)
    server = ParquesServer(
        config=config,
        dispatcher=dispatcher,
        registry=registry,
        ping_interval=None,
        close_timeout=0.1,
    )
    server.start()
    return server


def test_unicast_vs_broadcast_routing_over_real_sockets() -> None:
    """Unicast reaches only the requester while broadcast reaches all connected clients."""
    registry = ConnectionRegistry()
    dispatcher = EventDispatcher(registry)

    def handle_login(
        socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        disp.send_unicast(
            socket_id=socket_id,
            event="auth.authenticated",
            payload={
                "session_token": "tok_1",
                "user_id": "u1",
                "username": envelope["payload"]["username"],
            },
            request_id=envelope.get("request_id"),
        )

    def handle_join(
        socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        disp.send_broadcast(
            event="room.state_updated",
            payload={
                "status": "WAITING",
                "locked": False,
                "host_user_id": "u1",
                "participants": [
                    {
                        "participant_id": "u1",
                        "display_name": "ana_01",
                        "is_bot": False,
                        "color": "RED",
                        "connection_status": "CONNECTED",
                    }
                ],
            },
            request_id=envelope.get("request_id"),
        )

    dispatcher.register_handler("auth.login", handle_login)
    dispatcher.register_handler("room.join", handle_join)

    server = _start_test_server(dispatcher, registry)
    url = f"ws://127.0.0.1:{server.port}"
    try:
        with connect(url, open_timeout=2.0, close_timeout=0.2) as ws1, connect(
            url, open_timeout=2.0, close_timeout=0.2
        ) as ws2:
            ws1.send(
                json.dumps(
                    {
                        "event": "auth.login",
                        "request_id": "req-u1",
                        "payload": {"username": "ana_01", "password": "secret123"},
                    }
                )
            )
            unicast_msg = json.loads(ws1.recv(timeout=2.0))
            assert unicast_msg["event"] == "auth.authenticated"
            assert unicast_msg["delivery"] == "unicast"
            assert unicast_msg["request_id"] == "req-u1"

            ws1.send(
                json.dumps(
                    {
                        "event": "room.join",
                        "request_id": "req-b1",
                        "session_token": "tok_1",
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            b1 = json.loads(ws1.recv(timeout=2.0))
            b2 = json.loads(ws2.recv(timeout=2.0))

            for msg in (b1, b2):
                assert msg["event"] == "room.state_updated"
                assert msg["delivery"] == "broadcast"
                assert msg["room_id"] == "global"
                assert msg["request_id"] == "req-b1"
    finally:
        server.shutdown()


def test_global_exception_handler_keeps_connection_open(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """DomainError, schema errors, and unexpected exceptions return unicast server.error without closing socket."""
    registry = ConnectionRegistry()
    dispatcher = EventDispatcher(registry)

    def handle_domain_error(
        _socket_id: str, _envelope: dict[str, Any], _disp: EventDispatcher
    ) -> None:
        raise DomainError(
            ErrorCode.NOT_YOUR_TURN,
            "No es tu turno en este momento.",
            related_event="match.roll_dice",
        )

    def handle_unexpected_crash(
        _socket_id: str, _envelope: dict[str, Any], _disp: EventDispatcher
    ) -> None:
        raise RuntimeError("SECRET_DB_CONN=/internal/secret/parques.db")

    def handle_login(
        socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        disp.send_unicast(
            socket_id=socket_id,
            event="auth.authenticated",
            payload={
                "session_token": "tok_ok",
                "user_id": "u1",
                "username": envelope["payload"]["username"],
            },
            request_id=envelope.get("request_id"),
        )

    dispatcher.register_handler("match.roll_dice", handle_domain_error)
    dispatcher.register_handler("match.roll_initial", handle_unexpected_crash)
    dispatcher.register_handler("auth.login", handle_login)

    server = _start_test_server(dispatcher, registry)
    url = f"ws://127.0.0.1:{server.port}"
    caplog.set_level(logging.ERROR)
    try:
        with connect(url, open_timeout=2.0, close_timeout=0.2) as ws:
            # 1. DomainError -> unicast server.error with exact code and request_id
            ws.send(
                json.dumps(
                    {
                        "event": "match.roll_dice",
                        "request_id": "req-domain",
                        "session_token": "tok_1",
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            err_domain = json.loads(ws.recv(timeout=2.0))
            assert err_domain["event"] == "server.error"
            assert err_domain["delivery"] == "unicast"
            assert err_domain["request_id"] == "req-domain"
            assert err_domain["payload"]["code"] == "NOT_YOUR_TURN"
            assert err_domain["payload"]["related_event"] == "match.roll_dice"

            # 2. Schema validation failure -> unicast server.error INVALID_PAYLOAD
            ws.send(
                json.dumps(
                    {
                        "event": "room.select_color",
                        "request_id": "req-schema",
                        "session_token": "tok_1",
                        "room_id": "global",
                        "payload": {"color": "PURPLE"},
                    }
                )
            )
            err_schema = json.loads(ws.recv(timeout=2.0))
            assert err_schema["event"] == "server.error"
            assert err_schema["delivery"] == "unicast"
            assert err_schema["request_id"] == "req-schema"
            assert err_schema["payload"]["code"] == "INVALID_PAYLOAD"

            # 3. Unhandled RuntimeError -> sanitized unicast server.error (stacktrace only in server log)
            ws.send(
                json.dumps(
                    {
                        "event": "match.roll_initial",
                        "request_id": "req-crash",
                        "session_token": "tok_1",
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            err_crash = json.loads(ws.recv(timeout=2.0))
            assert err_crash["event"] == "server.error"
            assert err_crash["delivery"] == "unicast"
            assert err_crash["request_id"] == "req-crash"
            assert "SECRET_DB_CONN" not in err_crash["payload"]["message"]
            assert "/internal/secret" not in err_crash["payload"]["message"]
            assert "Traceback" not in err_crash["payload"]["message"]

            # 4. Same WebSocket connection remains open and processes subsequent requests
            ws.send(
                json.dumps(
                    {
                        "event": "auth.login",
                        "request_id": "req-after-errors",
                        "payload": {"username": "ana_01", "password": "secret123"},
                    }
                )
            )
            ok_reply = json.loads(ws.recv(timeout=2.0))
            assert ok_reply["event"] == "auth.authenticated"
            assert ok_reply["request_id"] == "req-after-errors"
    finally:
        server.shutdown()


def test_server_wiring_enforces_session_guard_end_to_end(tmp_path: Path) -> None:
    """create_server wires SQLiteUserRepository, AuthService, RoomService, and US1 Session Guard."""
    from src.server import create_server

    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=tmp_path / "parques_e2e.db",
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"
    try:
        with connect(url, open_timeout=2.0, close_timeout=0.2) as ws1, connect(
            url, open_timeout=2.0, close_timeout=0.2
        ) as ws2:
            # Unauthenticated room.join rejected with unicast UNAUTHENTICATED
            ws1.send(
                json.dumps(
                    {
                        "event": "room.join",
                        "request_id": "req-unauth",
                        "session_token": "not-a-valid-token",
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            err_msg = json.loads(ws1.recv(timeout=2.0))
            assert err_msg["event"] == "server.error"
            assert err_msg["delivery"] == "unicast"
            assert err_msg["request_id"] == "req-unauth"
            assert err_msg["payload"]["code"] == "UNAUTHENTICATED"

            # Register + Login on ws1, then join room -> broadcast to ws1 and ws2
            ws1.send(
                json.dumps(
                    {
                        "event": "auth.register",
                        "request_id": "req-reg",
                        "payload": {"username": "Ana_01", "password": "secret123"},
                    }
                )
            )
            reg_msg = json.loads(ws1.recv(timeout=2.0))
            assert reg_msg["event"] == "auth.registered"

            ws1.send(
                json.dumps(
                    {
                        "event": "auth.login",
                        "request_id": "req-login",
                        "payload": {"username": "Ana_01", "password": "secret123"},
                    }
                )
            )
            login_msg = json.loads(ws1.recv(timeout=2.0))
            assert login_msg["event"] == "auth.authenticated"
            token = login_msg["payload"]["session_token"]

            ws1.send(
                json.dumps(
                    {
                        "event": "room.join",
                        "request_id": "req-join",
                        "session_token": token,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            b1 = json.loads(ws1.recv(timeout=2.0))
            b2 = json.loads(ws2.recv(timeout=2.0))
            for msg in (b1, b2):
                assert msg["event"] == "room.state_updated"
                assert msg["delivery"] == "broadcast"
                assert msg["payload"]["participants"][0]["display_name"] == "Ana_01"
    finally:
        server.shutdown()


def test_parques_server_start_closes_socket_when_bind_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When bind() fails on an occupied port, ParquesServer.start() closes the created socket."""
    import socket as stdlib_socket

    blocker = stdlib_socket.socket(stdlib_socket.AF_INET, stdlib_socket.SOCK_STREAM)
    blocker.bind(("127.0.0.1", 0))
    blocker.listen(1)
    occupied_port = blocker.getsockname()[1]

    created_sockets: list[Any] = []
    real_socket_cls = stdlib_socket.socket

    class _TrackedSocket:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            self._sock = real_socket_cls(*args, **kwargs)
            self.closed = False
            created_sockets.append(self)

        def close(self) -> None:
            self.closed = True
            self._sock.close()

        def __getattr__(self, name: str) -> Any:
            return getattr(self._sock, name)

    registry = ConnectionRegistry()
    dispatcher = EventDispatcher(registry)
    server = ParquesServer(
        config=ServerConfig(host="127.0.0.1", port=occupied_port),
        dispatcher=dispatcher,
        registry=registry,
        ping_interval=None,
        close_timeout=0.1,
    )
    monkeypatch.setattr("src.server.socket.socket", _TrackedSocket)
    try:
        with pytest.raises(OSError):
            server.start()
        assert len(created_sockets) == 1
        assert created_sockets[0].closed is True
    finally:
        monkeypatch.undo()
        blocker.close()


def test_parques_server_serve_forever_handles_sigterm() -> None:
    """serve_forever shuts down cleanly and restores handlers when SIGTERM arrives."""
    import os
    import signal
    import threading

    registry = ConnectionRegistry()
    dispatcher = EventDispatcher(registry)
    shutdown_called: list[bool] = []
    server = ParquesServer(
        config=ServerConfig(host="127.0.0.1", port=0),
        dispatcher=dispatcher,
        registry=registry,
        ping_interval=None,
        close_timeout=0.1,
        on_shutdown=lambda: shutdown_called.append(True),
    )

    prev_sigterm = signal.getsignal(signal.SIGTERM)
    timer = threading.Timer(0.05, lambda: os.kill(os.getpid(), signal.SIGTERM))
    timer.daemon = True
    timer.start()
    try:
        server.serve_forever()
        assert shutdown_called == [True]
        assert signal.getsignal(signal.SIGTERM) is prev_sigterm
    finally:
        timer.cancel()
        server.shutdown()
