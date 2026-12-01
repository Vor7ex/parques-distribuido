"""Shared domain geometry constants, validation patterns, and formatting helpers."""

from __future__ import annotations

import re

RING_SIZE = 68
QUADRANT_SIZE = 17
HOME_LANE_LENGTH = 7
RING_STEPS_TO_TIP = 63
STEPS_TO_META = RING_STEPS_TO_TIP + 1 + HOME_LANE_LENGTH  # 71

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_-]{3,24}$")


def format_token_ref(token_id: int) -> str:
    """Format a 0-based token_id as a 1-based user-facing label (e.g. '#1')."""
    return f"#{token_id + 1}"
