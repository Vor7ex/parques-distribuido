"""Per-client worker thread and thread-safe active connection registry (T011)."""

from __future__ import annotations

import contextlib
import logging
import socket
import threading
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any
from uuid import uuid4

from src.network.http_static import (
    ReplaySocket,
    build_static_http_response,
    is_websocket_upgrade,
    read_http_request_head,
)
from src.network.websocket_framing import (
    WebSocketChannel,
    WebSocketFramingError,
    perform_server_handshake,
)

_LOGGER = logging.getLogger(__name__)


class ConnectionRegistry:
    """Thread-safe registry of active WebSocket channels for unicast and broadcast."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._channels: dict[str, WebSocketChannel] = {}

    def register(self, socket_id: str, channel: WebSocketChannel) -> None:
        """Register an active WebSocket channel under its unique socket_id."""
        with self._lock:
            self._channels[socket_id] = channel

    def unregister(self, socket_id: str) -> WebSocketChannel | None:
        """Remove and return a channel if still registered (idempotent)."""
        with self._lock:
            return self._channels.pop(socket_id, None)

    def active_ids(self) -> list[str]:
        """Return a snapshot list of currently registered socket IDs."""
        with self._lock:
            return list(self._channels.keys())

    def unicast(self, socket_id: str, payload: dict[str, Any]) -> bool:
        """Send a JSON event to a single connected client outside the registry lock."""
        with self._lock:
            channel = self._channels.get(socket_id)
        if channel is None:
            return False
        try:
            channel.send_json(payload)
            return True
        except (WebSocketFramingError, OSError) as exc:
            _LOGGER.debug("Unicast delivery failed for %s: %s", socket_id, exc)
            return False

    def broadcast(
        self,
        payload: dict[str, Any],
        target_ids: Iterable[str] | None = None,
    ) -> int:
        """Send a JSON event to all active clients (or target_ids subset)."""
        allowed = set(target_ids) if target_ids is not None else None
        with self._lock:
            targets = [
                (sid, channel)
                for sid, channel in self._channels.items()
                if allowed is None or sid in allowed
            ]

        delivered = 0
        for sid, channel in targets:
            try:
                channel.send_json(payload)
                delivered += 1
            except (WebSocketFramingError, OSError) as exc:
                _LOGGER.debug("Broadcast delivery skipped for %s: %s", sid, exc)
        return delivered

    def close_all(self) -> None:
        """Drain the registry and close all active channels outside the lock."""
        with self._lock:
            channels = list(self._channels.values())
            self._channels.clear()
        for channel in channels:
            channel.close()


class ClientThread(threading.Thread):
    """Dedicated worker thread servicing one connected client WebSocket."""

    def __init__(
        self,
        sock: socket.socket,
        registry: ConnectionRegistry,
        on_message: Callable[[str, dict[str, Any]], None],
        on_disconnect: Callable[[str], None] | None = None,
        *,
        socket_id: str | None = None,
        ping_interval: float | None = 10.0,
        ping_timeout: float | None = 10.0,
        close_timeout: float = 1.0,
        handshake_timeout: float | None = 5.0,
        static_dir: Path | None = None,
        daemon: bool = True,
    ) -> None:
        self.socket_id = socket_id or uuid4().hex
        super().__init__(name=f"client-{self.socket_id}", daemon=daemon)
        self._sock = sock
        self._registry = registry
        self._on_message = on_message
        self._on_disconnect = on_disconnect
        self._ping_interval = ping_interval
        self._ping_timeout = ping_timeout
        self._close_timeout = close_timeout
        self._handshake_timeout = handshake_timeout
        self._static_dir = static_dir

    def run(self) -> None:
        channel: WebSocketChannel | None = None
        registered = False
        try:
            sock_for_ws: Any = self._sock
            if self._static_dir is not None:
                head, raw_head = read_http_request_head(
                    self._sock,
                    timeout=self._handshake_timeout,
                )
                if not is_websocket_upgrade(head.headers):
                    response = build_static_http_response(
                        head.method,
                        head.target,
                        self._static_dir,
                    )
                    self._sock.sendall(response)
                    return
                sock_for_ws = ReplaySocket(self._sock, raw_head)

            channel = perform_server_handshake(
                sock_for_ws,
                ping_interval=self._ping_interval,
                ping_timeout=self._ping_timeout,
                close_timeout=self._close_timeout,
                handshake_timeout=self._handshake_timeout,
            )
            self._registry.register(self.socket_id, channel)
            registered = True

            while True:
                message = channel.recv_json()
                if message is None:
                    break
                try:
                    self._on_message(self.socket_id, message)
                except Exception:
                    _LOGGER.exception(
                        "Unhandled exception in message callback for %s",
                        self.socket_id,
                    )
        except (WebSocketFramingError, EOFError, OSError, ValueError) as exc:
            _LOGGER.debug("Transport closed for %s: %s", self.socket_id, exc)
        finally:
            if registered:
                self._registry.unregister(self.socket_id)
            if channel is not None:
                channel.close()
            else:
                with contextlib.suppress(OSError):
                    self._sock.close()
            if registered and self._on_disconnect is not None:
                try:
                    self._on_disconnect(self.socket_id)
                except Exception:
                    _LOGGER.exception(
                        "Unhandled exception in disconnect callback for %s",
                        self.socket_id,
                    )
