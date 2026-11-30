"""Unit tests for TurnSemaphore, TurnTimer, and timeout turn rotation (T030)."""

from __future__ import annotations

import threading
import time

from src.domain.entities import GameRoom, Participant, Token
from src.domain.enums import PlayerColor, RoomStatus, TurnPhase
from src.domain.turn_semaphore import TurnSemaphore, TurnTimer, pass_turn_on_timeout


def _make_active_room() -> GameRoom:
    participants = [
        Participant(
            participant_id="p1",
            display_name="Ana",
            color=PlayerColor.RED,
            tokens=[
                Token(token_id=i, owner_color=PlayerColor.RED, node_id="JAIL_RED")
                for i in range(4)
            ],
        ),
        Participant(
            participant_id="p2",
            display_name="Luis",
            color=PlayerColor.YELLOW,
            tokens=[
                Token(
                    token_id=i,
                    owner_color=PlayerColor.YELLOW,
                    node_id="TRACK_17" if i == 0 else "JAIL_YELLOW",
                    steps_from_salida=0 if i == 0 else -1,
                )
                for i in range(4)
            ],
        ),
    ]
    return GameRoom(
        room_id="global",
        status=RoomStatus.IN_PROGRESS,
        host_user_id="p1",
        participants=participants,
        turn_order=["p1", "p2"],
        active_turn_index=1,
        turn_phase=TurnPhase.WAIT_ACTION,
        turn_deadline_ms=1_060_000,
        pending_dice=(3, 4),
        consecutive_pairs=2,
        jail_attempts_left=1,
    )


def test_turn_semaphore_concurrent_threads_allow_single_winner() -> None:
    """Competing threads using TurnSemaphore yield at most one active holder at a time."""
    semaphore = TurnSemaphore()
    barrier = threading.Barrier(8)
    winners: list[str] = []
    winners_lock = threading.Lock()

    def worker(pid: str) -> None:
        barrier.wait(timeout=2.0)
        if semaphore.try_acquire(pid):
            with winners_lock:
                winners.append(pid)

    threads = [threading.Thread(target=worker, args=(f"p{i}",)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=2.0)

    assert len(winners) == 1
    assert semaphore.active_holder == winners[0]

    semaphore.release(winners[0])
    assert semaphore.active_holder is None
    assert semaphore.try_acquire("next") is True


def test_turn_semaphore_rejects_wrong_holder_release_and_supports_force_release() -> None:
    """Releasing with a non-holder does not clear the turn; force_release is safe and idempotent."""
    semaphore = TurnSemaphore()
    assert semaphore.try_acquire("p1") is True

    assert semaphore.release("p2") is False
    assert semaphore.active_holder == "p1"
    assert semaphore.try_acquire("p2") is False

    assert semaphore.force_release() == "p1"
    assert semaphore.active_holder is None
    assert semaphore.force_release() is None
    assert semaphore.try_acquire("p2") is True


def test_turn_timer_ignores_stale_generation_after_rearm() -> None:
    """Rearming TurnTimer invalidates any previous generation even if callbacks race."""
    timer = TurnTimer(default_timeout_seconds=60)
    fired_tags: list[str] = []
    done = threading.Event()

    gen1 = timer.arm(timeout_seconds=0.1, callback=lambda: fired_tags.append("gen1"))
    gen2 = timer.arm(
        timeout_seconds=0.2,
        callback=lambda: (fired_tags.append("gen2"), done.set()),
    )

    assert gen2 > gen1
    assert done.wait(timeout=2.0)
    time.sleep(0.05)
    assert fired_tags == ["gen2"]


def test_timeout_rotates_game_room_turn_without_moving_any_token() -> None:
    """pass_turn_on_timeout wraps active_turn_index rightward, resets turn state, and leaves tokens untouched."""
    room = _make_active_room()
    before_positions = [
        (p.participant_id, [(t.token_id, t.node_id, t.steps_from_salida) for t in p.tokens])
        for p in room.participants
    ]

    timer = TurnTimer(default_timeout_seconds=60)
    next_participant_id = pass_turn_on_timeout(
        room,
        now_ms=2_000_000,
        timer=timer,
    )

    assert next_participant_id == "p1"
    assert room.active_turn_index == 0
    assert room.turn_phase is TurnPhase.WAIT_ROLL
    assert room.pending_dice is None
    assert room.consecutive_pairs == 0
    assert room.jail_attempts_left == 3  # p1 has all 4 tokens in JAIL_RED
    assert room.turn_deadline_ms == 2_060_000

    after_positions = [
        (p.participant_id, [(t.token_id, t.node_id, t.steps_from_salida) for t in p.tokens])
        for p in room.participants
    ]
    assert after_positions == before_positions
