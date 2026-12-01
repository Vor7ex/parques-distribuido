"""Multi-threaded TCP WebSocket server entrypoint and accept loop (T012)."""

from __future__ import annotations

import argparse
import contextlib
import logging
import signal
import socket
import threading
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

from src.config import ServerConfig
from src.network.client_thread import ClientThread, ConnectionRegistry
from src.network.dispatcher import (
    EventDispatcher,
    register_us1_handlers,
    register_us2_handlers,
    register_us4_handlers,
    register_us5_handlers,
)
from src.repositories.sqlite_repo import SQLiteMatchRepository, SQLiteUserRepository
from src.services.auth_service import AuthService
from src.services.match_service import MatchService
from src.services.room_service import RoomService
from src.services.stats_service import StatsService

_LOGGER = logging.getLogger(__name__)


class ParquesServer:
    """Authoritative TCP server spawning one ClientThread per accepted WebSocket."""

    def __init__(
        self,
        config: ServerConfig,
        dispatcher: EventDispatcher,
        registry: ConnectionRegistry | None = None,
        *,
        ping_interval: float | None = 10.0,
        ping_timeout: float | None = 10.0,
        close_timeout: float = 1.0,
        handshake_timeout: float | None = 5.0,
        on_shutdown: Callable[[], None] | None = None,
    ) -> None:
        self.config = config
        self.registry = registry or ConnectionRegistry()
        self.dispatcher = dispatcher
        self._ping_interval = ping_interval
        self._ping_timeout = ping_timeout
        self._close_timeout = close_timeout
        self._handshake_timeout = handshake_timeout
        self._on_shutdown = on_shutdown

        self._server_sock: socket.socket | None = None
        self._accept_thread: threading.Thread | None = None
        self._workers: list[ClientThread] = []
        self._workers_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._running = False
        self.port: int = config.port

    def start(self) -> None:
        """Bind TCP socket, begin listening, and start the background accept loop."""
        if self._running:
            return

        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((self.config.host, self.config.port))
            sock.listen(16)
            sock.settimeout(0.5)
        except Exception:
            sock.close()
            raise

        self._server_sock = sock
        self.port = sock.getsockname()[1]
        self._stop_event.clear()
        self._running = True

        self._accept_thread = threading.Thread(
            target=self._accept_loop,
            name="parques-accept-loop",
            daemon=True,
        )
        self._accept_thread.start()
        _LOGGER.info("ParquesServer listening on %s:%s", self.config.host, self.port)

    def _accept_loop(self) -> None:
        assert self._server_sock is not None
        while self._running and not self._stop_event.is_set():
            try:
                client_sock, _addr = self._server_sock.accept()
            except TimeoutError:
                continue
            except OSError:
                break

            worker = ClientThread(
                sock=client_sock,
                registry=self.registry,
                on_message=self.dispatcher.dispatch,
                on_disconnect=self.dispatcher.handle_disconnect,
                ping_interval=self._ping_interval,
                ping_timeout=self._ping_timeout,
                close_timeout=self._close_timeout,
                handshake_timeout=self._handshake_timeout,
                static_dir=self.config.static_dir,
            )
            with self._workers_lock:
                self._workers = [w for w in self._workers if w.is_alive()]
                self._workers.append(worker)
            worker.start()

    def serve_forever(self) -> None:
        """Start the server if needed and block until shutdown is requested."""
        self.start()
        previous_handlers: dict[int, Any] = {}
        if threading.current_thread() is threading.main_thread():
            def _request_stop(signum: int, _frame: object) -> None:
                _LOGGER.info("Shutdown signal (%s) received", signum)
                self._stop_event.set()

            for sig in (signal.SIGINT, signal.SIGTERM):
                previous_handlers[sig] = signal.getsignal(sig)
                signal.signal(sig, _request_stop)
        try:
            while not self._stop_event.wait(timeout=0.5):
                continue
        except KeyboardInterrupt:
            _LOGGER.info("Shutdown signal received")
        finally:
            for sig, prev in previous_handlers.items():
                signal.signal(sig, prev)
            self.shutdown()

    def shutdown(self) -> None:
        """Stop accepting connections, close active sockets, and join worker threads."""
        self._running = False
        self._stop_event.set()
        if self._on_shutdown is not None:
            try:
                self._on_shutdown()
            except Exception:
                _LOGGER.exception("Error while executing server shutdown callback")

        if self._server_sock is not None:
            with contextlib.suppress(OSError):
                self._server_sock.close()
            self._server_sock = None

        self.registry.close_all()

        if self._accept_thread is not None and self._accept_thread.is_alive():
            self._accept_thread.join(timeout=2.0)

        with self._workers_lock:
            workers = list(self._workers)
            self._workers.clear()
        for worker in workers:
            if worker.is_alive():
                worker.join(timeout=2.0)


def resolve_default_static_dir() -> Path | None:
    """Return built frontend/dist path if present on disk."""
    candidate = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    if (candidate / "index.html").is_file():
        return candidate
    return None


def build_arg_parser() -> argparse.ArgumentParser:
    """Build CLI argument parser aligned with quickstart.md."""
    defaults = ServerConfig.from_env()
    parser = argparse.ArgumentParser(description="Sistema de Parqués Distribuido Server")
    parser.add_argument("--host", default=defaults.host, help="Bind host address")
    parser.add_argument("--port", type=int, default=defaults.port, help="TCP listen port")
    parser.add_argument(
        "--db-path",
        type=Path,
        default=defaults.db_path,
        help="Path to SQLite database file",
    )
    parser.add_argument(
        "--static-dir",
        type=Path,
        default=defaults.static_dir,
        help="Directory with compiled frontend assets to serve over HTTP",
    )
    parser.add_argument(
        "--no-static",
        action="store_true",
        help="Disable serving static HTTP files even if frontend/dist exists",
    )
    return parser


def create_server(
    config: ServerConfig,
    *,
    ping_interval: float | None = 10.0,
    ping_timeout: float | None = 10.0,
    close_timeout: float = 1.0,
    handshake_timeout: float | None = 5.0,
) -> ParquesServer:
    """Build a ParquesServer wired with persistent repositories, services, and Session Guard."""
    user_repo = SQLiteUserRepository(config.db_path)
    match_repo = SQLiteMatchRepository(config.db_path)
    auth_service = AuthService(user_repo)
    room_service = RoomService()
    registry = ConnectionRegistry()
    dispatcher = EventDispatcher(registry, auth_service=auth_service)
    match_service = MatchService(
        user_repo=user_repo,
        match_repo=match_repo,
        auth_service=auth_service,
        room_service=room_service,
        dispatcher=dispatcher,
        turn_timeout_seconds=config.turn_timeout_seconds,
        berkeley_timeout_ms=config.berkeley_timeout_ms,
        berkeley_max_skew_ms=config.berkeley_max_skew_ms,
    )
    stats_service = StatsService(user_repo=user_repo, match_repo=match_repo)
    register_us1_handlers(dispatcher, auth_service, room_service)
    register_us2_handlers(dispatcher, match_service)
    register_us4_handlers(dispatcher, room_service)
    register_us5_handlers(dispatcher, stats_service)
    return ParquesServer(
        config=config,
        dispatcher=dispatcher,
        registry=registry,
        ping_interval=ping_interval,
        ping_timeout=ping_timeout,
        close_timeout=close_timeout,
        handshake_timeout=handshake_timeout,
        on_shutdown=match_service.shutdown,
    )


def main(argv: list[str] | None = None) -> None:
    """CLI entrypoint for launching ParquesServer."""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )
    args = build_arg_parser().parse_args(argv)
    defaults = ServerConfig.from_env()
    if args.no_static:
        static_dir = None
    elif args.static_dir is not None:
        static_dir = args.static_dir
    else:
        static_dir = resolve_default_static_dir()
    config = replace(
        defaults,
        host=args.host,
        port=args.port,
        db_path=args.db_path,
        static_dir=static_dir,
    )
    server = create_server(config)
    server.serve_forever()


if __name__ == "__main__":
    main()
