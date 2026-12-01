"""RFC 6455 WebSocket handshake and JSON framing over standard TCP sockets.

Wraps ``websockets.sync.server.ServerConnection`` so each client socket keeps
explicit TCP ``socket`` ownership and ``threading.Thread`` concurrency without
reimplementing RFC 6455 framing manually.
"""

from __future__ import annotations

import contextlib
import json
import socket
from typing import Any

from websockets.exceptions import (
    ConnectionClosed,
    ConnectionClosedError,
    ConnectionClosedOK,
    WebSocketException,
)
from websockets.server import ServerProtocol
from websockets.sync.server import ServerConnection


class WebSocketFramingError(Exception):
    """Fatal WebSocket handshake, framing, or JSON decoding failure."""


class WebSocketChannel:
    """Thread-safe JSON-over-WebSocket channel bound to a single TCP socket."""

    def __init__(self, connection: ServerConnection) -> None:
        self._ws = connection

    def recv_json(self) -> dict[str, Any] | None:
        """Read the next JSON object frame, returning None on clean close."""
        try:
            raw = self._ws.recv()
        except ConnectionClosedOK:
            return None
        except (
            ConnectionClosedError,
            WebSocketException,
            EOFError,
            OSError,
            TimeoutError,
        ) as exc:
            raise WebSocketFramingError(f"WebSocket receive failed: {exc}") from exc

        if not isinstance(raw, str):
            raise WebSocketFramingError("Binary WebSocket frames are not supported")

        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise WebSocketFramingError("Malformed JSON payload") from exc

        if not isinstance(parsed, dict):
            raise WebSocketFramingError("WebSocket JSON payload must be an object")
        return parsed

    def send_json(self, payload: dict[str, Any]) -> None:
        """Serialize a dict as UTF-8 JSON and send it over the WebSocket."""
        encoded = json.dumps(payload, ensure_ascii=False)
        try:
            self._ws.send(encoded)
        except (ConnectionClosed, WebSocketException, OSError) as exc:
            raise WebSocketFramingError(f"WebSocket send failed: {exc}") from exc

    def close(self, code: int = 1000, reason: str = "") -> None:
        """Close the WebSocket channel cleanly, ignoring already-closed sockets."""
        with contextlib.suppress(WebSocketException, OSError):
            self._ws.close(code, reason)


def perform_server_handshake(
    conn: socket.socket,
    *,
    ping_interval: float | None = 10.0,
    ping_timeout: float | None = 10.0,
    close_timeout: float = 1.0,
    handshake_timeout: float | None = 5.0,
) -> WebSocketChannel:
    """Upgrade an accepted TCP socket to RFC 6455 WebSocket and return its channel."""
    ws = ServerConnection(
        conn,
        ServerProtocol(),
        ping_interval=ping_interval,
        ping_timeout=ping_timeout,
        close_timeout=close_timeout,
    )
    try:
        ws.handshake(timeout=handshake_timeout)
        ws.start_keepalive()
    except (WebSocketException, EOFError, OSError, TimeoutError) as exc:
        with contextlib.suppress(WebSocketException, OSError):
            ws.close()
        raise WebSocketFramingError(f"WebSocket handshake failed: {exc}") from exc
    return WebSocketChannel(ws)
