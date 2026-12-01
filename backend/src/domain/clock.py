"""Shared epoch clock utilities for backend synchronization and timestamps."""

from __future__ import annotations

import time


def now_ms() -> int:
    """Return current UTC wall-clock time in integer milliseconds."""
    return time.time_ns() // 1_000_000


def synced_now_ms(offset_ms: int, *, base_now_ms: int | None = None) -> int:
    """Return non-negative synchronized epoch milliseconds applying offset_ms."""
    current = now_ms() if base_now_ms is None else base_now_ms
    return max(0, current + offset_ms)
