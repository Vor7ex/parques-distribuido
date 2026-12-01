"""Berkeley clock synchronization coordinator for match startup (T031)."""

from __future__ import annotations

import threading
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from statistics import median

from src.domain.clock import now_ms as clock_now_ms
from src.domain.entities import ClientSession, GameRoom
from src.domain.enums import ErrorCode
from src.domain.exceptions import DomainError


def _require_non_negative_ms(value: int, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise DomainError(
            ErrorCode.INVALID_PAYLOAD,
            f"{field_name} must be a non-negative integer timestamp.",
            related_event="time.sync_client_time",
        )
    return value


@dataclass(frozen=True, slots=True)
class BerkeleySample:
    """Single RTT-compensated client clock reading for a Berkeley round."""

    socket_id: str
    estimated_client_time_ms: int
    rtt_ms: int
    diff_vs_server_ms: int


@dataclass(slots=True)
class BerkeleyRound:
    """Mutable state of an active Berkeley synchronization round."""

    sync_id: str
    server_t0_ms: int
    expected_sockets: frozenset[str]
    samples: dict[str, BerkeleySample] = field(default_factory=dict)
    finalized: bool = False


@dataclass(frozen=True, slots=True)
class BerkeleyResult:
    """Calculated clock adjustments for server room and responding clients."""

    sync_id: str
    server_offset_ms: int
    synced_epoch_ms: int
    client_offsets_ms: dict[str, int]
    rtts_ms: dict[str, int]
    discarded_sockets: frozenset[str] = field(default_factory=frozenset)


class BerkeleyCoordinator:
    """Master-side Berkeley clock synchronization coordinator."""

    def __init__(
        self,
        timeout_ms: int = 1_500,
        *,
        max_skew_ms: int = 5_000,
        max_rtt_ms: int | None = None,
    ) -> None:
        if timeout_ms <= 0:
            raise ValueError("timeout_ms must be positive")
        if max_skew_ms <= 0:
            raise ValueError("max_skew_ms must be positive")
        resolved_max_rtt = timeout_ms if max_rtt_ms is None else max_rtt_ms
        if resolved_max_rtt <= 0:
            raise ValueError("max_rtt_ms must be positive")
        self._timeout_ms = timeout_ms
        self._max_skew_ms = max_skew_ms
        self._max_rtt_ms = resolved_max_rtt
        self._lock = threading.RLock()
        self._rounds: dict[str, BerkeleyRound] = {}

    @property
    def timeout_ms(self) -> int:
        """Maximum wait window in milliseconds for client time responses."""
        return self._timeout_ms

    @property
    def max_skew_ms(self) -> int:
        """Maximum accepted clock deviation in milliseconds before outlier rejection."""
        return self._max_skew_ms

    def start_round(
        self,
        expected_sockets: Iterable[str],
        *,
        server_t0_ms: int | None = None,
        sync_id: str | None = None,
    ) -> BerkeleyRound:
        """Register a new Berkeley sync round for the given connected client sockets."""
        resolved_sync_id = sync_id or uuid.uuid4().hex
        t0 = (
            _require_non_negative_ms(server_t0_ms, "server_t0_ms")
            if server_t0_ms is not None
            else clock_now_ms()
        )
        round_state = BerkeleyRound(
            sync_id=resolved_sync_id,
            server_t0_ms=t0,
            expected_sockets=frozenset(expected_sockets),
        )
        with self._lock:
            self._rounds[resolved_sync_id] = round_state
        return round_state

    def record_sample(
        self,
        sync_id: str,
        *,
        socket_id: str,
        client_time_ms: int,
        server_t1_ms: int | None = None,
    ) -> bool:
        """Record a client's time.sync_client_time reading; returns True when all expected sockets replied."""
        validated_client_time = _require_non_negative_ms(
            client_time_ms, "client_time_ms"
        )
        t1 = (
            _require_non_negative_ms(server_t1_ms, "server_t1_ms")
            if server_t1_ms is not None
            else clock_now_ms()
        )
        with self._lock:
            round_state = self._rounds.get(sync_id)
            if round_state is None or round_state.finalized:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "Unknown or expired Berkeley synchronization round.",
                    related_event="time.sync_client_time",
                )
            if socket_id not in round_state.expected_sockets:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "Socket is not registered for this Berkeley synchronization round.",
                    related_event="time.sync_client_time",
                )
            if socket_id in round_state.samples:
                return len(round_state.samples) == len(round_state.expected_sockets)

            rtt_ms = max(0, t1 - round_state.server_t0_ms)
            estimated_client_time = validated_client_time + (rtt_ms // 2)
            diff_vs_server = estimated_client_time - t1
            round_state.samples[socket_id] = BerkeleySample(
                socket_id=socket_id,
                estimated_client_time_ms=estimated_client_time,
                rtt_ms=rtt_ms,
                diff_vs_server_ms=diff_vs_server,
            )
            return len(round_state.samples) == len(round_state.expected_sockets)

    def remove_expected_socket(self, sync_id: str, socket_id: str) -> bool:
        """Drop a disconnected socket from an active round; return True if round is now complete."""
        with self._lock:
            round_state = self._rounds.get(sync_id)
            if round_state is None or round_state.finalized:
                return False
            round_state.expected_sockets = frozenset(
                sid for sid in round_state.expected_sockets if sid != socket_id
            )
            round_state.samples.pop(socket_id, None)
            return len(round_state.samples) >= len(round_state.expected_sockets)

    def cancel_round(self, sync_id: str) -> bool:
        """Discard an active Berkeley round without finalizing; return True if removed."""
        with self._lock:
            round_state = self._rounds.pop(sync_id, None)
            if round_state is None:
                return False
            round_state.finalized = True
            return True

    def clear(self) -> None:
        """Cancel and discard all pending Berkeley synchronization rounds."""
        with self._lock:
            for round_state in self._rounds.values():
                round_state.finalized = True
            self._rounds.clear()

    def finalize(
        self,
        sync_id: str,
        *,
        server_now_ms: int | None = None,
    ) -> BerkeleyResult:
        """Compute fault-tolerant average clock offsets and close the Berkeley round."""
        now_ms = (
            _require_non_negative_ms(server_now_ms, "server_now_ms")
            if server_now_ms is not None
            else clock_now_ms()
        )
        with self._lock:
            round_state = self._rounds.pop(sync_id, None)
            if round_state is None:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "Unknown or already finalized Berkeley synchronization round.",
                    related_event="time.sync_client_time",
                )
            round_state.finalized = True
            samples = dict(round_state.samples)

        if not samples:
            return BerkeleyResult(
                sync_id=sync_id,
                server_offset_ms=0,
                synced_epoch_ms=now_ms,
                client_offsets_ms={},
                rtts_ms={},
            )

        rtt_valid = [
            (socket_id, sample)
            for socket_id, sample in samples.items()
            if sample.rtt_ms <= self._max_rtt_ms
        ]
        if rtt_valid:
            median_diff = median(
                [0, *(sample.diff_vs_server_ms for _, sample in rtt_valid)]
            )
            accepted = [
                (socket_id, sample)
                for socket_id, sample in rtt_valid
                if abs(sample.diff_vs_server_ms) <= self._max_skew_ms
                and abs(sample.diff_vs_server_ms - median_diff) <= self._max_skew_ms
            ]
        else:
            accepted = []

        accepted_ids = {socket_id for socket_id, _ in accepted}
        discarded_sockets = frozenset(samples.keys() - accepted_ids)
        diffs = [0, *(sample.diff_vs_server_ms for _, sample in accepted)]
        server_offset_ms = round(sum(diffs) / len(diffs))
        synced_epoch_ms = max(0, now_ms + server_offset_ms)

        client_offsets_ms = {
            socket_id: server_offset_ms - sample.diff_vs_server_ms
            for socket_id, sample in samples.items()
        }
        rtts_ms = {
            socket_id: sample.rtt_ms for socket_id, sample in samples.items()
        }
        return BerkeleyResult(
            sync_id=sync_id,
            server_offset_ms=server_offset_ms,
            synced_epoch_ms=synced_epoch_ms,
            client_offsets_ms=client_offsets_ms,
            rtts_ms=rtts_ms,
            discarded_sockets=discarded_sockets,
        )

    def apply_result(
        self,
        result: BerkeleyResult,
        *,
        room: GameRoom,
        sessions_by_socket: Mapping[str, ClientSession],
    ) -> None:
        """Persist calculated Berkeley clock offsets onto active ClientSessions and GameRoom."""
        for socket_id, offset_ms in result.client_offsets_ms.items():
            session = sessions_by_socket.get(socket_id)
            if session is not None:
                session.clock_offset_ms = offset_ms
        room.synced_epoch_offset_ms = result.server_offset_ms
        room.started_at_ms = result.synced_epoch_ms
