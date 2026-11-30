"""Logical turn semaphore, 60s turn timer, and timeout turn-pass logic (T030)."""

from __future__ import annotations

import threading
from collections.abc import Callable

from src.domain.entities import GameRoom, Participant
from src.domain.enums import ErrorCode, RoomStatus, TurnPhase
from src.domain.exceptions import DomainError


class TurnSemaphore:
    """Thread-safe logical turn gate backed by Semaphore(1) and a short RLock."""

    def __init__(self) -> None:
        self._semaphore = threading.Semaphore(1)
        self._lock = threading.RLock()
        self._active_holder: str | None = None

    @property
    def active_holder(self) -> str | None:
        """Return the participant_id currently holding the turn gate, if any."""
        with self._lock:
            return self._active_holder

    def try_acquire(self, participant_id: str) -> bool:
        """Attempt non-blocking acquisition of the turn semaphore for participant_id."""
        if not participant_id or not participant_id.strip():
            raise ValueError("participant_id must be non-empty")
        with self._lock:
            if not self._semaphore.acquire(blocking=False):
                return False
            self._active_holder = participant_id
            return True

    def release(self, participant_id: str) -> bool:
        """Release the turn semaphore only if held by participant_id."""
        with self._lock:
            if self._active_holder != participant_id:
                return False
            self._active_holder = None
            self._semaphore.release()
            return True

    def force_release(self) -> str | None:
        """Idempotently release the turn semaphore regardless of holder (disconnect/timeout)."""
        with self._lock:
            if self._active_holder is None:
                return None
            previous = self._active_holder
            self._active_holder = None
            self._semaphore.release()
            return previous


class TurnTimer:
    """Generation-guarded 60s turn timer avoiding stale callback races."""

    def __init__(self, default_timeout_seconds: float = 60.0) -> None:
        if default_timeout_seconds <= 0:
            raise ValueError("default_timeout_seconds must be positive")
        self._default_timeout_seconds = float(default_timeout_seconds)
        self._lock = threading.RLock()
        self._timer: threading.Timer | None = None
        self._generation: int = 0

    @property
    def default_timeout_seconds(self) -> float:
        """Configured turn duration in seconds."""
        return self._default_timeout_seconds

    def compute_deadline_ms(
        self,
        now_ms: int,
        timeout_seconds: float | None = None,
    ) -> int:
        """Compute absolute turn deadline timestamp in milliseconds."""
        duration = (
            self._default_timeout_seconds
            if timeout_seconds is None
            else float(timeout_seconds)
        )
        if duration <= 0:
            raise ValueError("timeout_seconds must be positive")
        return now_ms + int(round(duration * 1_000))

    def arm(
        self,
        *,
        callback: Callable[[], None],
        timeout_seconds: float | None = None,
    ) -> int:
        """Cancel any active timer and schedule a new generation-tracked callback."""
        duration = (
            self._default_timeout_seconds
            if timeout_seconds is None
            else float(timeout_seconds)
        )
        if duration <= 0:
            raise ValueError("timeout_seconds must be positive")

        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
            self._generation += 1
            generation = self._generation
            timer = threading.Timer(duration, self._on_fire, args=(generation, callback))
            timer.daemon = True
            self._timer = timer
            timer.start()
            return generation

    def cancel(self) -> None:
        """Cancel any pending timer and invalidate its generation."""
        with self._lock:
            self._generation += 1
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None

    def _on_fire(self, generation: int, callback: Callable[[], None]) -> None:
        with self._lock:
            if generation != self._generation:
                return
            self._timer = None
        callback()


def _find_participant(room: GameRoom, participant_id: str) -> Participant | None:
    return next(
        (p for p in room.participants if p.participant_id == participant_id),
        None,
    )


def pass_turn_on_timeout(
    room: GameRoom,
    *,
    now_ms: int,
    timer: TurnTimer | None = None,
    semaphore: TurnSemaphore | None = None,
    timeout_seconds: float | None = None,
) -> str:
    """Advance GameRoom turn rightward after timeout without executing any token moves."""
    if room.status is not RoomStatus.IN_PROGRESS or not room.turn_order:
        raise DomainError(
            ErrorCode.INVALID_PHASE,
            "Cannot rotate turn when match is not IN_PROGRESS.",
        )

    total = len(room.turn_order)
    next_index: int | None = None
    next_participant: Participant | None = None
    for offset in range(1, total + 1):
        candidate_idx = (room.active_turn_index + offset) % total
        candidate_id = room.turn_order[candidate_idx]
        candidate = _find_participant(room, candidate_id)
        if candidate is not None and candidate.connection_status == "CONNECTED":
            next_index = candidate_idx
            next_participant = candidate
            break

    if next_index is None or next_participant is None:
        raise DomainError(
            ErrorCode.INVALID_PHASE,
            "No connected participants remain to receive turn.",
        )

    room.active_turn_index = next_index
    room.turn_phase = TurnPhase.WAIT_ROLL
    room.pending_dice = None
    room.consecutive_pairs = 0
    all_in_jail = all(tok.node_id.startswith("JAIL_") for tok in next_participant.tokens)
    room.jail_attempts_left = 3 if all_in_jail else 1

    active_timer = timer if timer is not None else TurnTimer()
    room.turn_deadline_ms = (
        None
        if next_participant.is_bot
        else active_timer.compute_deadline_ms(now_ms, timeout_seconds=timeout_seconds)
    )

    if semaphore is not None:
        semaphore.force_release()
        semaphore.try_acquire(next_participant.participant_id)

    return next_participant.participant_id
