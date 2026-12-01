"""Base configuration for the authoritative Parqués Python server."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True, slots=True)
class ServerConfig:
    """Immutable runtime settings for network, storage, and game timers."""

    host: str = "0.0.0.0"
    port: int = 8765
    db_path: Path = Path("parques.db")
    static_dir: Path | None = None
    turn_timeout_seconds: int = 60
    berkeley_timeout_ms: int = 1_500
    berkeley_max_skew_ms: int = 5_000
    min_players: int = 2
    max_players: int = 4

    def __post_init__(self) -> None:
        if not self.host.strip():
            raise ValueError("host cannot be empty")
        if not (0 <= self.port <= 65535):
            raise ValueError("port must be between 0 and 65535")
        if self.turn_timeout_seconds <= 0:
            raise ValueError("turn_timeout_seconds must be positive")
        if self.berkeley_timeout_ms <= 0:
            raise ValueError("berkeley_timeout_ms must be positive")
        if self.berkeley_max_skew_ms <= 0:
            raise ValueError("berkeley_max_skew_ms must be positive")

    @property
    def turn_timeout_ms(self) -> int:
        """Turn timeout duration expressed in milliseconds."""
        return self.turn_timeout_seconds * 1_000

    @classmethod
    def from_env(cls) -> ServerConfig:
        """Build a ServerConfig instance applying PARQUES_* environment overrides."""
        defaults = cls()
        host = os.environ.get("PARQUES_HOST", defaults.host)
        port_raw = os.environ.get("PARQUES_PORT") or os.environ.get("PORT")
        db_raw = os.environ.get("PARQUES_DB_PATH")
        static_raw = os.environ.get("PARQUES_STATIC_DIR")
        timeout_raw = os.environ.get("PARQUES_TURN_TIMEOUT_SECONDS")
        berkeley_raw = os.environ.get("PARQUES_BERKELEY_TIMEOUT_MS")
        berkeley_skew_raw = os.environ.get("PARQUES_BERKELEY_MAX_SKEW_MS")

        return cls(
            host=host,
            port=int(port_raw) if port_raw is not None else defaults.port,
            db_path=Path(db_raw) if db_raw is not None else defaults.db_path,
            static_dir=(
                Path(static_raw.strip())
                if static_raw is not None and static_raw.strip()
                else defaults.static_dir
            ),
            turn_timeout_seconds=(
                int(timeout_raw)
                if timeout_raw is not None
                else defaults.turn_timeout_seconds
            ),
            berkeley_timeout_ms=(
                int(berkeley_raw)
                if berkeley_raw is not None
                else defaults.berkeley_timeout_ms
            ),
            berkeley_max_skew_ms=(
                int(berkeley_skew_raw)
                if berkeley_skew_raw is not None
                else defaults.berkeley_max_skew_ms
            ),
        )
