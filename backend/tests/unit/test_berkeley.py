"""Unit tests for Berkeley time synchronization coordinator (T031)."""

from __future__ import annotations

import pytest

from src.domain.entities import ClientSession, GameRoom
from src.domain.enums import ErrorCode, RoomStatus
from src.domain.exceptions import DomainError
from src.sync.berkeley import BerkeleyCoordinator


def test_berkeley_finalize_with_zero_responses_defaults_to_server_clock() -> None:
    """When all clients time out, Berkeley keeps server_offset_ms=0 and synced_epoch_ms=server_now_ms."""
    coord = BerkeleyCoordinator(timeout_ms=1_500)
    round_state = coord.start_round(["s1", "s2"], server_t0_ms=10_000)

    result = coord.finalize(round_state.sync_id, server_now_ms=11_500)

    assert result.sync_id == round_state.sync_id
    assert result.server_offset_ms == 0
    assert result.synced_epoch_ms == 11_500
    assert result.client_offsets_ms == {}
    assert result.rtts_ms == {}


def test_berkeley_rejects_unknown_sync_or_socket_and_tracks_completion() -> None:
    """Coordinator validates sync_id/socket_id, ignores duplicates safely, and reports completion."""
    coord = BerkeleyCoordinator(timeout_ms=1_500)
    round_state = coord.start_round(["s1", "s2"], server_t0_ms=10_000)

    with pytest.raises(DomainError) as bad_sync:
        coord.record_sample(
            "unknown-sync-id",
            socket_id="s1",
            client_time_ms=10_050,
            server_t1_ms=10_020,
        )
    assert bad_sync.value.code is ErrorCode.INVALID_PAYLOAD
    assert bad_sync.value.related_event == "time.sync_client_time"

    with pytest.raises(DomainError) as bad_sock:
        coord.record_sample(
            round_state.sync_id,
            socket_id="s-intruder",
            client_time_ms=10_050,
            server_t1_ms=10_020,
        )
    assert bad_sock.value.code is ErrorCode.INVALID_PAYLOAD

    assert coord.record_sample(
        round_state.sync_id,
        socket_id="s1",
        client_time_ms=10_210,
        server_t1_ms=10_020,
    ) is False

    # Duplicate sample from same socket does not complete the round prematurely
    assert coord.record_sample(
        round_state.sync_id,
        socket_id="s1",
        client_time_ms=10_999,
        server_t1_ms=10_040,
    ) is False

    assert coord.record_sample(
        round_state.sync_id,
        socket_id="s2",
        client_time_ms=10_010,
        server_t1_ms=10_020,
    ) is True

    result = coord.finalize(round_state.sync_id, server_now_ms=10_020)
    assert result.rtts_ms["s1"] == 20  # kept original sample


def test_berkeley_applies_offsets_to_sessions_and_game_room() -> None:
    """apply_result updates ClientSession.clock_offset_ms, GameRoom.synced_epoch_offset_ms, and started_at_ms."""
    coord = BerkeleyCoordinator(timeout_ms=1_500)
    round_state = coord.start_round(["s1", "s2"], server_t0_ms=20_000)
    coord.record_sample(
        round_state.sync_id,
        socket_id="s1",
        client_time_ms=20_300,
        server_t1_ms=20_020,
    )
    coord.record_sample(
        round_state.sync_id,
        socket_id="s2",
        client_time_ms=19_700,
        server_t1_ms=20_020,
    )
    result = coord.finalize(round_state.sync_id, server_now_ms=20_020)

    sessions = {
        "s1": ClientSession(
            session_token="t1",
            user_id="u1",
            username="ana",
            socket_id="s1",
            last_seen_ms=20_000,
        ),
        "s2": ClientSession(
            session_token="t2",
            user_id="u2",
            username="luis",
            socket_id="s2",
            last_seen_ms=20_000,
        ),
    }
    room = GameRoom(room_id="global", status=RoomStatus.SYNCING)

    coord.apply_result(result, room=room, sessions_by_socket=sessions)

    assert sessions["s1"].clock_offset_ms == result.client_offsets_ms["s1"]
    assert sessions["s2"].clock_offset_ms == result.client_offsets_ms["s2"]
    assert room.synced_epoch_offset_ms == result.server_offset_ms
    assert room.started_at_ms == result.synced_epoch_ms


def test_berkeley_cancel_round_and_clear_discard_pending_rounds() -> None:
    """cancel_round and clear discard active rounds so late samples/finalizations are rejected."""
    coord = BerkeleyCoordinator(timeout_ms=1_500)
    r1 = coord.start_round(["s1", "s2"], server_t0_ms=10_000, sync_id="sync-1")
    r2 = coord.start_round(["s1", "s2"], server_t0_ms=10_000, sync_id="sync-2")

    assert coord.cancel_round(r1.sync_id) is True
    assert coord.cancel_round(r1.sync_id) is False
    assert coord.cancel_round("non-existent") is False

    with pytest.raises(DomainError) as exc_sample:
        coord.record_sample(
            r1.sync_id,
            socket_id="s1",
            client_time_ms=10_010,
            server_t1_ms=10_020,
        )
    assert exc_sample.value.code is ErrorCode.INVALID_PAYLOAD
    assert exc_sample.value.related_event == "time.sync_client_time"

    with pytest.raises(DomainError) as exc_fin:
        coord.finalize(r1.sync_id, server_now_ms=10_030)
    assert exc_fin.value.code is ErrorCode.INVALID_PAYLOAD

    coord.clear()
    with pytest.raises(DomainError):
        coord.finalize(r2.sync_id, server_now_ms=10_030)


def test_berkeley_filters_skew_and_rtt_outliers_without_corrupting_server_offset() -> None:
    """Outliers by skew or RTT are excluded from server_offset_ms while still receiving aligned offsets."""
    coord = BerkeleyCoordinator(timeout_ms=1_500, max_skew_ms=5_000)
    round_state = coord.start_round(["s1", "s2", "s3"], server_t0_ms=20_000_000)

    # s1: healthy (+100ms, rtt=20ms) -> diff = +110? No: est=20_000_110+10=20_000_120 vs 20_000_020 -> +100
    coord.record_sample(
        round_state.sync_id,
        socket_id="s1",
        client_time_ms=20_000_110,
        server_t1_ms=20_000_020,
    )
    # s2: extreme clock skew outlier (client clock at 0ms)
    coord.record_sample(
        round_state.sync_id,
        socket_id="s2",
        client_time_ms=0,
        server_t1_ms=20_000_020,
    )
    # s3: RTT outlier (> timeout_ms=1_500)
    coord.record_sample(
        round_state.sync_id,
        socket_id="s3",
        client_time_ms=20_002_000,
        server_t1_ms=20_002_000,
    )

    result = coord.finalize(round_state.sync_id, server_now_ms=20_000_020)

    assert result.discarded_sockets == frozenset({"s2", "s3"})
    # Only server (0) and s1 (+100) participate in average -> +50ms
    assert result.server_offset_ms == 50
    assert result.synced_epoch_ms == 20_000_070
    assert result.client_offsets_ms["s1"] == -50
    # Excluded samples still receive adjustments aligning their clocks to synced_epoch_ms
    assert result.client_offsets_ms["s2"] == 20_000_060
    assert result.client_offsets_ms["s3"] == -950


def test_berkeley_rejects_invalid_timestamps_bool_or_negative() -> None:
    """record_sample rejects bool or negative timestamps with DomainError(INVALID_PAYLOAD)."""
    coord = BerkeleyCoordinator(timeout_ms=1_500)
    round_state = coord.start_round(["s1"], server_t0_ms=10_000)

    for bad_client in (-1, True):
        with pytest.raises(DomainError) as exc_info:
            coord.record_sample(
                round_state.sync_id,
                socket_id="s1",
                client_time_ms=bad_client,  # type: ignore[arg-type]
                server_t1_ms=10_020,
            )
        assert exc_info.value.code is ErrorCode.INVALID_PAYLOAD
        assert exc_info.value.related_event == "time.sync_client_time"

    with pytest.raises(DomainError) as exc_t1:
        coord.record_sample(
            round_state.sync_id,
            socket_id="s1",
            client_time_ms=10_000,
            server_t1_ms=-5,
        )
    assert exc_t1.value.code is ErrorCode.INVALID_PAYLOAD
