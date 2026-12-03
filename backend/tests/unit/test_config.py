"""Unit tests for backend base configuration (T002)."""

from dataclasses import FrozenInstanceError
from pathlib import Path

import pytest

from src.config import ServerConfig


def test_server_config_defaults() -> None:
    """ServerConfig provides expected defaults aligned with spec and quickstart."""
    cfg = ServerConfig()

    assert cfg.host == "0.0.0.0"
    assert cfg.port == 8765
    assert isinstance(cfg.db_path, Path)
    assert cfg.db_path == Path("parques.db")
    assert cfg.turn_timeout_seconds == 60
    assert cfg.turn_timeout_ms == 60_000
    assert cfg.berkeley_timeout_ms == 1_500
    assert cfg.min_players == 2
    assert cfg.max_players == 4


def test_server_config_from_env(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """ServerConfig.from_env overrides defaults with typed environment values."""
    custom_db = tmp_path / "custom_parques.db"
    monkeypatch.setenv("PARQUES_HOST", "127.0.0.1")
    monkeypatch.setenv("PARQUES_PORT", "9000")
    monkeypatch.setenv("PARQUES_DB_PATH", str(custom_db))
    monkeypatch.setenv("PARQUES_TURN_TIMEOUT_SECONDS", "45")
    monkeypatch.setenv("PARQUES_BERKELEY_TIMEOUT_MS", "2000")

    cfg = ServerConfig.from_env()

    assert cfg.host == "127.0.0.1"
    assert cfg.port == 9000
    assert isinstance(cfg.db_path, Path)
    assert cfg.db_path == custom_db
    assert cfg.turn_timeout_seconds == 45
    assert cfg.turn_timeout_ms == 45_000
    assert cfg.berkeley_timeout_ms == 2_000


def test_server_config_immutability_and_path_portability(tmp_path: Path) -> None:
    """ServerConfig is immutable and supports portable relative/absolute Paths."""
    rel_cfg = ServerConfig(db_path=Path("data") / "parques.db")
    assert isinstance(rel_cfg.db_path, Path)
    assert rel_cfg.db_path.parts == ("data", "parques.db")

    abs_db = (tmp_path / "abs_parques.db").resolve()
    abs_cfg = ServerConfig(db_path=abs_db)
    assert abs_cfg.db_path.is_absolute()
    assert abs_cfg.db_path == abs_db

    with pytest.raises(FrozenInstanceError):
        rel_cfg.port = 9999  # type: ignore[misc]


def test_server_config_berkeley_max_skew_default_env_and_validation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ServerConfig validates berkeley_max_skew_ms and loads PARQUES_BERKELEY_MAX_SKEW_MS."""
    assert ServerConfig().berkeley_max_skew_ms == 5_000

    monkeypatch.setenv("PARQUES_BERKELEY_MAX_SKEW_MS", "8000")
    cfg = ServerConfig.from_env()
    assert cfg.berkeley_max_skew_ms == 8_000

    with pytest.raises(ValueError):
        ServerConfig(berkeley_max_skew_ms=0)


def test_server_config_cloud_port_fallback_and_static_dir(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PORT is used as fallback when PARQUES_PORT is unset, and PARQUES_STATIC_DIR is parsed."""
    monkeypatch.delenv("PARQUES_PORT", raising=False)
    monkeypatch.setenv("PORT", "4321")
    monkeypatch.setenv("PARQUES_STATIC_DIR", str(tmp_path))

    cfg = ServerConfig.from_env()
    assert cfg.port == 4321
    assert cfg.static_dir == tmp_path

    monkeypatch.setenv("PARQUES_PORT", "9090")
    cfg_override = ServerConfig.from_env()
    assert cfg_override.port == 9090
