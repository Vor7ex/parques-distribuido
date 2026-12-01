"""Integration tests for Berkeley time sync and 60s turn-timeout expiration (T028)."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

import jsonschema
from websockets.sync.client import ClientConnection, connect

from src.config import ServerConfig
from src.domain.enums import TurnPhase
from src.domain.turn_semaphore import TurnSemaphore, TurnTimer
from src.server import create_server
from src.sync.berkeley import BerkeleyCoordinator

SCHEMA_PATH = (
    Path(__file__).resolve().parents[3]
    / "specs"
    / "001-parques-distribuido"
    / "contracts"
    / "events.schema.json"
)


def _load_outgoing_validator() -> jsonschema.Draft202012Validator:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    return jsonschema.Draft202012Validator(
        {
            "$schema": schema["$schema"],
            "$defs": schema["$defs"],
            "$ref": "#/$defs/ServerToClientEnvelope",
        }
    )


def _recv_until_event(
    ws: ClientConnection,
    target_events: set[str],
    validator: jsonschema.Draft202012Validator,
    *,
    timeout: float = 3.0,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Read messages until one of target_events arrives, validating every envelope."""
    seen: list[dict[str, Any]] = []
    deadline = time.monotonic() + timeout
    while True:
        remaining = max(0.05, deadline - time.monotonic())
        raw = ws.recv(timeout=remaining)
        msg = json.loads(raw)
        validator.validate(msg)
        seen.append(msg)
        if msg["event"] in target_events:
            return msg, seen
        if time.monotonic() >= deadline:
            raise TimeoutError(f"Did not receive any of {target_events}; saw {[m['event'] for m in seen]}")


def _register_login_join_color(
    ws: ClientConnection,
    username: str,
    password: str,
    color: str,
    validator: jsonschema.Draft202012Validator,
) -> tuple[str, str]:
    ws.send(
        json.dumps(
            {
                "event": "auth.register",
                "request_id": f"reg-{username}",
                "payload": {"username": username, "password": password},
            }
        )
    )
    reg, _ = _recv_until_event(ws, {"auth.registered"}, validator)
    user_id = reg["payload"]["user_id"]

    ws.send(
        json.dumps(
            {
                "event": "auth.login",
                "request_id": f"login-{username}",
                "payload": {"username": username, "password": password},
            }
        )
    )
    auth, _ = _recv_until_event(ws, {"auth.authenticated"}, validator)
    token = auth["payload"]["session_token"]

    ws.send(
        json.dumps(
            {
                "event": "room.join",
                "request_id": f"join-{username}",
                "session_token": token,
                "room_id": "global",
                "payload": {},
            }
        )
    )
    _recv_until_event(ws, {"room.state_updated"}, validator)

    ws.send(
        json.dumps(
            {
                "event": "room.select_color",
                "request_id": f"color-{username}",
                "session_token": token,
                "room_id": "global",
                "payload": {"color": color},
            }
        )
    )
    _recv_until_event(ws, {"room.state_updated"}, validator)
    return user_id, token


def test_berkeley_coordinator_computes_rtt_compensated_offsets() -> None:
    """BerkeleyCoordinator averages daemon + client clocks with half-RTT compensation."""
    coord = BerkeleyCoordinator(timeout_ms=1_500)
    round_state = coord.start_round(["s1", "s2"], server_t0_ms=10_000)

    coord.record_sample(
        round_state.sync_id,
        socket_id="s1",
        client_time_ms=10_410,
        server_t1_ms=10_020,
    )
    coord.record_sample(
        round_state.sync_id,
        socket_id="s2",
        client_time_ms=9_810,
        server_t1_ms=10_020,
    )
    result = coord.finalize(round_state.sync_id, server_now_ms=10_020)

    # s1 estimated = 10_410 + 10 = 10_420 (+400 vs 10_020)
    # s2 estimated = 9_810 + 10 = 9_820 (-200 vs 10_020)
    # server = 10_020 (0) -> average diff = (+400 - 200 + 0) // 3 = +66
    # synced_epoch = 10_086 -> offsets: s1 = 10_086 - 10_420 = -334, s2 = 10_086 - 9_820 = +266
    assert abs(result.server_offset_ms - 66) <= 1
    assert result.rtts_ms["s1"] == 20
    assert result.rtts_ms["s2"] == 20
    assert result.client_offsets_ms["s1"] < 0
    assert result.client_offsets_ms["s2"] > 0


def test_turn_semaphore_and_60s_timer_prevent_overlap_and_fire_once() -> None:
    """TurnSemaphore allows one active participant at a time and TurnTimer computes 60s deadlines."""
    semaphore = TurnSemaphore()
    assert semaphore.try_acquire("p1") is True
    assert semaphore.try_acquire("p2") is False
    assert semaphore.active_holder == "p1"
    semaphore.release("p1")
    assert semaphore.try_acquire("p2") is True

    fired = threading.Event()
    calls: list[str] = []

    def on_timeout() -> None:
        calls.append("expired")
        fired.set()

    timer = TurnTimer(default_timeout_seconds=60)
    deadline_default = timer.compute_deadline_ms(1_000_000)
    assert deadline_default == 1_060_000

    timer.arm(timeout_seconds=0.15, callback=on_timeout)
    assert fired.wait(timeout=1.5)
    assert calls == ["expired"]

    # Cancelled timer does not fire
    fired.clear()
    timer.arm(timeout_seconds=0.2, callback=on_timeout)
    timer.cancel()
    time.sleep(0.3)
    assert calls == ["expired"]


def test_berkeley_sync_flow_and_partial_timeout_over_real_websockets(
    tmp_path: Path,
) -> None:
    """room.start_match runs Berkeley unicast sync and advances to INITIAL_ROLL even if one client stalls."""
    validator = _load_outgoing_validator()
    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=tmp_path / "berkeley.db",
        turn_timeout_seconds=5,
        berkeley_timeout_ms=250,
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    try:
        with connect(url, open_timeout=2.0, close_timeout=0.2) as ws1, connect(
            url, open_timeout=2.0, close_timeout=0.2
        ) as ws2:
            _u1, tok1 = _register_login_join_color(ws1, "Ana_B1", "secret123", "RED", validator)
            _u2, tok2 = _register_login_join_color(ws2, "Luis_B2", "secret123", "YELLOW", validator)

            # 1. Happy path: both clients respond to time.sync_request
            ws1.send(
                json.dumps(
                    {
                        "event": "room.start_match",
                        "request_id": "start-1",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            req1, _ = _recv_until_event(ws1, {"time.sync_request"}, validator)
            req2, _ = _recv_until_event(ws2, {"time.sync_request"}, validator)
            assert req1["delivery"] == "unicast"
            assert req2["delivery"] == "unicast"

            sync_id = req1["payload"]["sync_id"]
            t0 = req1["payload"]["server_t0_ms"]

            ws1.send(
                json.dumps(
                    {
                        "event": "time.sync_client_time",
                        "request_id": "sync-c1",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {"sync_id": sync_id, "client_time_ms": t0 + 500},
                    }
                )
            )
            ws2.send(
                json.dumps(
                    {
                        "event": "time.sync_client_time",
                        "request_id": "sync-c2",
                        "session_token": tok2,
                        "room_id": "global",
                        "payload": {"sync_id": sync_id, "client_time_ms": t0 - 200},
                    }
                )
            )

            adj1, _ = _recv_until_event(ws1, {"time.sync_adjustment"}, validator)
            adj2, _ = _recv_until_event(ws2, {"time.sync_adjustment"}, validator)
            assert adj1["delivery"] == "unicast"
            assert adj2["delivery"] == "unicast"
            assert adj1["payload"]["sync_id"] == sync_id
            assert adj1["payload"]["offset_ms"] < adj2["payload"]["offset_ms"]

            started1, _ = _recv_until_event(ws1, {"match.started"}, validator)
            started2, _ = _recv_until_event(ws2, {"match.started"}, validator)
            assert started1["delivery"] == "broadcast"
            assert started1["payload"]["phase"] == "INITIAL_ROLL"
            assert started2["payload"]["phase"] == "INITIAL_ROLL"
            assert len(started1["payload"]["tokens_snapshot"]) == 8
    finally:
        server.shutdown()


def test_berkeley_sync_proceeds_when_one_client_times_out(tmp_path: Path) -> None:
    """If one human client fails to reply to time.sync_request, Berkeley finishes after timeout_ms."""
    validator = _load_outgoing_validator()
    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=tmp_path / "berkeley_timeout.db",
        turn_timeout_seconds=5,
        berkeley_timeout_ms=250,
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    try:
        with connect(url, open_timeout=2.0, close_timeout=0.2) as ws1, connect(
            url, open_timeout=2.0, close_timeout=0.2
        ) as ws2:
            _u1, tok1 = _register_login_join_color(ws1, "Ana_T1", "secret123", "RED", validator)
            _u2, _tok2 = _register_login_join_color(ws2, "Luis_T2", "secret123", "YELLOW", validator)

            ws1.send(
                json.dumps(
                    {
                        "event": "room.start_match",
                        "request_id": "start-to",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            req1, _ = _recv_until_event(ws1, {"time.sync_request"}, validator)
            _recv_until_event(ws2, {"time.sync_request"}, validator)

            # Only ws1 replies; ws2 stays silent
            ws1.send(
                json.dumps(
                    {
                        "event": "time.sync_client_time",
                        "request_id": "sync-only-1",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {
                            "sync_id": req1["payload"]["sync_id"],
                            "client_time_ms": req1["payload"]["server_t0_ms"] + 120,
                        },
                    }
                )
            )

            adj1, _ = _recv_until_event(ws1, {"time.sync_adjustment"}, validator, timeout=2.0)
            assert adj1["delivery"] == "unicast"
            started1, _ = _recv_until_event(ws1, {"match.started"}, validator, timeout=2.0)
            started2, _ = _recv_until_event(ws2, {"match.started"}, validator, timeout=2.0)
            assert started1["payload"]["phase"] == "INITIAL_ROLL"
            assert started2["payload"]["phase"] == "INITIAL_ROLL"
    finally:
        server.shutdown()


def test_turn_timeout_expires_without_automatic_moves_and_rotates_turn(
    tmp_path: Path,
) -> None:
    """When the active player does not complete their turn before deadline, turn passes with reason TIMEOUT and zero automatic moves."""
    validator = _load_outgoing_validator()
    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=tmp_path / "turn_timeout.db",
        turn_timeout_seconds=1,
        berkeley_timeout_ms=250,
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    try:
        with connect(url, open_timeout=2.0, close_timeout=0.2) as ws1, connect(
            url, open_timeout=2.0, close_timeout=0.2
        ) as ws2:
            u1, tok1 = _register_login_join_color(ws1, "Ana_TO1", "secret123", "RED", validator)
            u2, tok2 = _register_login_join_color(ws2, "Luis_TO2", "secret123", "YELLOW", validator)

            ws1.send(
                json.dumps(
                    {
                        "event": "room.start_match",
                        "request_id": "start-turn-to",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            req1, _ = _recv_until_event(ws1, {"time.sync_request"}, validator)
            req2, _ = _recv_until_event(ws2, {"time.sync_request"}, validator)

            ws1.send(
                json.dumps(
                    {
                        "event": "time.sync_client_time",
                        "request_id": "s-1",
                        "session_token": tok1,
                        "room_id": "global",
                        "payload": {
                            "sync_id": req1["payload"]["sync_id"],
                            "client_time_ms": req1["payload"]["server_t0_ms"],
                        },
                    }
                )
            )
            ws2.send(
                json.dumps(
                    {
                        "event": "time.sync_client_time",
                        "request_id": "s-2",
                        "session_token": tok2,
                        "room_id": "global",
                        "payload": {
                            "sync_id": req2["payload"]["sync_id"],
                            "client_time_ms": req2["payload"]["server_t0_ms"],
                        },
                    }
                )
            )

            _recv_until_event(ws1, {"match.started"}, validator)
            _recv_until_event(ws2, {"match.started"}, validator)

            # Resolve initial roll (including potential tie-break rounds)
            turn_msg: dict[str, Any] | None = None
            pending = {u1, u2}
            sockets = {u1: (ws1, tok1), u2: (ws2, tok2)}
            while turn_msg is None:
                round_count = len(pending)
                for pid in sorted(pending):
                    sock, tok = sockets[pid]
                    sock.send(
                        json.dumps(
                            {
                                "event": "match.roll_initial",
                                "request_id": f"init-{pid}",
                                "session_token": tok,
                                "room_id": "global",
                                "payload": {},
                            }
                        )
                    )
                last_res: dict[str, Any] = {}
                for _ in range(round_count):
                    last_res, _ = _recv_until_event(
                        ws1, {"match.initial_roll_result"}, validator
                    )
                    _recv_until_event(ws2, {"match.initial_roll_result"}, validator)

                if last_res["payload"]["winner_participant_id"] is not None:
                    turn_msg, _ = _recv_until_event(ws1, {"match.turn_changed"}, validator)
                    _recv_until_event(ws2, {"match.turn_changed"}, validator)
                else:
                    pending = set(last_res["payload"]["pending_participants"])

            assert turn_msg["payload"]["turn_phase"] == TurnPhase.WAIT_ROLL.value
            assert turn_msg["payload"]["turn_deadline_ms"] is not None
            first_active = turn_msg["payload"]["active_participant_id"]
            expected_next = u2 if first_active == u1 else u1

            # Wait without sending any move or dice roll -> turn expires after ~1s
            timeout_msg1, seen1 = _recv_until_event(
                ws1, {"match.turn_changed"}, validator, timeout=3.0
            )
            timeout_msg2, seen2 = _recv_until_event(
                ws2, {"match.turn_changed"}, validator, timeout=3.0
            )

            assert timeout_msg1["payload"]["reason"] == "TIMEOUT"
            assert timeout_msg1["payload"]["active_participant_id"] == expected_next
            assert timeout_msg2["payload"]["reason"] == "TIMEOUT"
            assert timeout_msg2["payload"]["active_participant_id"] == expected_next
            assert all(m["event"] != "match.board_updated" for m in seen1 + seen2)

            # Timed-out player cannot roll anymore (receives unicast NOT_YOUR_TURN)
            old_ws, old_tok = sockets[first_active]
            old_ws.send(
                json.dumps(
                    {
                        "event": "match.roll_dice",
                        "request_id": "late-roll",
                        "session_token": old_tok,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            err, _ = _recv_until_event(old_ws, {"server.error"}, validator)
            assert err["delivery"] == "unicast"
            assert err["payload"]["code"] == "NOT_YOUR_TURN"

            # New active player CAN roll cleanly (no semaphore deadlock)
            new_ws, new_tok = sockets[expected_next]
            new_ws.send(
                json.dumps(
                    {
                        "event": "match.roll_dice",
                        "request_id": "next-roll",
                        "session_token": new_tok,
                        "room_id": "global",
                        "payload": {},
                    }
                )
            )
            rolled, _ = _recv_until_event(new_ws, {"match.dice_rolled"}, validator)
            assert rolled["delivery"] == "broadcast"
            assert rolled["payload"]["participant_id"] == expected_next
    finally:
        server.shutdown()
