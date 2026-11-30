"""Integration tests for abrupt disconnect tolerance and deadlock-free concurrency (T038)."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

import jsonschema
from websockets.sync.client import ClientConnection, connect

from src.config import ServerConfig
from src.domain.enums import ErrorCode, RoomStatus, TurnPhase
from src.repositories.sqlite_repo import SQLiteMatchRepository, SQLiteUserRepository
from src.server import create_server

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
    timeout: float = 4.0,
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
            raise TimeoutError(
                f"Did not receive any of {target_events}; saw {[m['event'] for m in seen]}"
            )


def _register_login_join_color(
    ws: ClientConnection,
    username: str,
    color: str,
    validator: jsonschema.Draft202012Validator,
) -> tuple[str, str]:
    ws.send(
        json.dumps(
            {
                "event": "auth.register",
                "request_id": f"reg-{username}",
                "payload": {"username": username, "password": "secret123"},
            }
        )
    )
    reg, _ = _recv_until_event(ws, {"auth.registered"}, validator)
    user_id = reg["payload"]["user_id"]

    ws.send(
        json.dumps(
            {
                "event": "auth.login",
                "request_id": f"log-{username}",
                "payload": {"username": username, "password": "secret123"},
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


def _start_berkeley_and_initial_roll(
    clients: dict[str, tuple[ClientConnection, str]],
    host_id: str,
    validator: jsonschema.Draft202012Validator,
) -> dict[str, Any]:
    """Start match from host_id, complete Berkeley sync and initial rolls; return first match.turn_changed."""
    host_ws, host_tok = clients[host_id]
    host_ws.send(
        json.dumps(
            {
                "event": "room.start_match",
                "request_id": "req-start",
                "session_token": host_tok,
                "room_id": "global",
                "payload": {},
            }
        )
    )

    sync_reqs: dict[str, dict[str, Any]] = {}
    for pid, (ws, _tok) in clients.items():
        sync_reqs[pid], _ = _recv_until_event(ws, {"time.sync_request"}, validator)

    for pid, (ws, tok) in clients.items():
        req = sync_reqs[pid]
        ws.send(
            json.dumps(
                {
                    "event": "time.sync_client_time",
                    "request_id": f"sync-{pid}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {
                        "sync_id": req["payload"]["sync_id"],
                        "client_time_ms": req["payload"]["server_t0_ms"],
                    },
                }
            )
        )

    for ws, _tok in clients.values():
        _recv_until_event(ws, {"match.started"}, validator)

    pending = set(clients.keys())
    turn_msg: dict[str, Any] | None = None
    while turn_msg is None:
        round_count = len(pending)
        for pid in sorted(pending):
            ws, tok = clients[pid]
            ws.send(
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
        for ws, _tok in clients.values():
            for _ in range(round_count):
                last_res, _ = _recv_until_event(
                    ws, {"match.initial_roll_result"}, validator
                )
        if last_res["payload"]["winner_participant_id"] is not None:
            for ws, _tok in clients.values():
                turn_msg, _ = _recv_until_event(ws, {"match.turn_changed"}, validator)
        else:
            pending = set(last_res["payload"]["pending_participants"])
    return turn_msg


def test_three_player_abrupt_disconnect_non_active_then_active_triggers_default_win(
    tmp_path: Path,
) -> None:
    """Abrupt disconnect of non-active host then active player cleans tokens, avoids deadlock, persists DEFAULT_DISCONNECT, and unlocks room in <5s."""
    validator = _load_outgoing_validator()
    db_path = tmp_path / "disconnect_3p.db"
    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=db_path,
        turn_timeout_seconds=60,
        berkeley_timeout_ms=500,
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    ws1 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws2 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws3 = connect(url, open_timeout=2.0, close_timeout=0.1)
    try:
        u1, tok1 = _register_login_join_color(ws1, "Ana_D1", "RED", validator)
        u2, tok2 = _register_login_join_color(ws2, "Luis_D2", "YELLOW", validator)
        u3, tok3 = _register_login_join_color(ws3, "Mia_D3", "BLUE", validator)
        clients: dict[str, tuple[ClientConnection, str]] = {
            u1: (ws1, tok1),
            u2: (ws2, tok2),
            u3: (ws3, tok3),
        }

        turn_msg = _start_berkeley_and_initial_roll(clients, host_id=u1, validator=validator)
        active_id = turn_msg["payload"]["active_participant_id"]
        non_active_ids = [pid for pid in (u1, u2, u3) if pid != active_id]
        # Prefer dropping u1 (host) if u1 is not active, otherwise drop first non-active.
        drop_first_id = u1 if u1 in non_active_ids else non_active_ids[0]
        survivors = [pid for pid in (u1, u2, u3) if pid != drop_first_id]

        # 1. Abruptly drop non-active player (no WebSocket CLOSE frame)
        drop_ws, _ = clients[drop_first_id]
        start_t = time.monotonic()
        drop_ws.close_socket()

        for pid in survivors:
            s_ws, _ = clients[pid]
            disc_msg, _ = _recv_until_event(
                s_ws, {"match.player_disconnected"}, validator, timeout=4.5
            )
            assert time.monotonic() - start_t < 5.0
            assert disc_msg["delivery"] == "broadcast"
            assert disc_msg["payload"]["disconnected_participant_id"] == drop_first_id
            assert disc_msg["payload"]["remaining_active_count"] == 2
            assert len(disc_msg["payload"]["removed_tokens"]) == 4
            assert disc_msg["payload"]["new_host_user_id"] in survivors

        # Active survivor can still roll dice normally without deadlock
        act_ws, act_tok = clients[active_id]
        act_ws.send(
            json.dumps(
                {
                    "event": "match.roll_dice",
                    "request_id": "roll-after-first-drop",
                    "session_token": act_tok,
                    "room_id": "global",
                    "payload": {},
                }
            )
        )
        for pid in survivors:
            rolled, _ = _recv_until_event(
                clients[pid][0], {"match.dice_rolled"}, validator, timeout=3.0
            )
            assert rolled["payload"]["participant_id"] == active_id

        # 2. Now abruptly drop the ACTIVE turn holder -> reduces remaining to 1 -> DEFAULT_DISCONNECT
        last_survivor_id = next(pid for pid in survivors if pid != active_id)
        last_ws, last_tok = clients[last_survivor_id]
        drop2_t = time.monotonic()
        act_ws.close_socket()

        disc2, _ = _recv_until_event(
            last_ws, {"match.player_disconnected"}, validator, timeout=4.5
        )
        fin, _ = _recv_until_event(last_ws, {"match.finished"}, validator, timeout=4.5)
        room_state, _ = _recv_until_event(
            last_ws, {"room.state_updated"}, validator, timeout=4.5
        )
        assert time.monotonic() - drop2_t < 5.0

        assert disc2["payload"]["disconnected_participant_id"] == active_id
        assert disc2["payload"]["remaining_active_count"] == 1
        assert disc2["payload"]["new_host_user_id"] == last_survivor_id

        assert fin["delivery"] == "broadcast"
        assert fin["payload"]["winner_participant_id"] == last_survivor_id
        assert fin["payload"]["finish_reason"] == "DEFAULT_DISCONNECT"
        assert fin["payload"]["room_unlocked"] is True
        statuses = {
            entry["participant_id"]: entry["final_status"]
            for entry in fin["payload"]["summary"]
        }
        assert statuses[last_survivor_id] == "WON"
        assert statuses[drop_first_id] == "DISCONNECTED"
        assert statuses[active_id] == "DISCONNECTED"

        assert room_state["payload"]["status"] == RoomStatus.WAITING.value
        assert room_state["payload"]["locked"] is False
        assert room_state["payload"]["host_user_id"] == last_survivor_id

        # 3. Verify SQLite persistence and that a new user can join the unlocked room
        user_repo = SQLiteUserRepository(db_path)
        match_repo = SQLiteMatchRepository(db_path)
        saved_match = match_repo.get_match_by_id(fin["payload"]["match_id"])
        assert saved_match is not None
        assert saved_match.finish_reason == "DEFAULT_DISCONNECT"
        assert saved_match.winner_user_id == last_survivor_id

        winner_acc = user_repo.get_by_id(last_survivor_id)
        dropped_acc = user_repo.get_by_id(drop_first_id)
        assert winner_acc is not None and winner_acc.matches_won == 1 and winner_acc.matches_played == 1
        assert dropped_acc is not None and dropped_acc.matches_won == 0 and dropped_acc.matches_played == 1

        with connect(url, open_timeout=2.0, close_timeout=0.1) as ws4:
            _u4, _tok4 = _register_login_join_color(ws4, "Neo_D4", "GREEN", validator)
            joined_state, _ = _recv_until_event(last_ws, {"room.state_updated"}, validator)
            assert len(joined_state["payload"]["participants"]) == 2
    finally:
        for ws in (ws1, ws2, ws3):
            try:
                ws.close()
            except Exception:
                pass
        server.shutdown()


def test_three_player_active_turn_disconnect_releases_semaphore_and_advances_turn(
    tmp_path: Path,
) -> None:
    """When active turn holder drops in a 3-player match, semaphore releases immediately and next rightward player plays."""
    validator = _load_outgoing_validator()
    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=tmp_path / "disconnect_advance.db",
        turn_timeout_seconds=60,
        berkeley_timeout_ms=500,
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    ws1 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws2 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws3 = connect(url, open_timeout=2.0, close_timeout=0.1)
    try:
        u1, tok1 = _register_login_join_color(ws1, "Ana_A1", "RED", validator)
        u2, tok2 = _register_login_join_color(ws2, "Luis_A2", "YELLOW", validator)
        u3, tok3 = _register_login_join_color(ws3, "Mia_A3", "BLUE", validator)
        clients = {u1: (ws1, tok1), u2: (ws2, tok2), u3: (ws3, tok3)}
        ring = [u1, u2, u3]

        turn_msg = _start_berkeley_and_initial_roll(clients, host_id=u1, validator=validator)
        active_id = turn_msg["payload"]["active_participant_id"]
        expected_next = ring[(ring.index(active_id) + 1) % 3]
        other_id = ring[(ring.index(active_id) + 2) % 3]

        # Active player abruptly disconnects while holding TurnSemaphore
        t0 = time.monotonic()
        clients[active_id][0].close_socket()

        for pid in (expected_next, other_id):
            ws, _ = clients[pid]
            disc, _ = _recv_until_event(
                ws, {"match.player_disconnected"}, validator, timeout=4.5
            )
            turn_next, _ = _recv_until_event(
                ws, {"match.turn_changed"}, validator, timeout=4.5
            )
            assert time.monotonic() - t0 < 5.0
            assert disc["payload"]["remaining_active_count"] == 2
            assert turn_next["payload"]["reason"] == "DISCONNECT"
            assert turn_next["payload"]["active_participant_id"] == expected_next
            assert turn_next["payload"]["turn_phase"] == TurnPhase.WAIT_ROLL.value

        # Non-active survivor still blocked with NOT_YOUR_TURN
        other_ws, other_tok = clients[other_id]
        other_ws.send(
            json.dumps(
                {
                    "event": "match.roll_dice",
                    "request_id": "wrong-turn-after-disc",
                    "session_token": other_tok,
                    "room_id": "global",
                    "payload": {},
                }
            )
        )
        err, _ = _recv_until_event(other_ws, {"server.error"}, validator)
        assert err["delivery"] == "unicast"
        assert err["payload"]["code"] == ErrorCode.NOT_YOUR_TURN.value

        # New active player rolls cleanly (proving TurnSemaphore was transferred without deadlock)
        next_ws, next_tok = clients[expected_next]
        next_ws.send(
            json.dumps(
                {
                    "event": "match.roll_dice",
                    "request_id": "ok-roll-after-disc",
                    "session_token": next_tok,
                    "room_id": "global",
                    "payload": {},
                }
            )
        )
        rolled, _ = _recv_until_event(next_ws, {"match.dice_rolled"}, validator)
        assert rolled["payload"]["participant_id"] == expected_next
    finally:
        for ws in (ws1, ws2, ws3):
            try:
                ws.close()
            except Exception:
                pass
        server.shutdown()


def test_disconnect_recovery_in_waiting_syncing_initial_roll_and_active_logout(
    tmp_path: Path,
) -> None:
    """Disconnects during WAITING, SYNCING, INITIAL_ROLL, and explicit auth.logout during IN_PROGRESS recover cleanly."""
    validator = _load_outgoing_validator()
    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=tmp_path / "disconnect_phases.db",
        turn_timeout_seconds=60,
        berkeley_timeout_ms=1_000,
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    ws_drop_wait = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws1 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws2 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws3 = connect(url, open_timeout=2.0, close_timeout=0.1)
    try:
        # 1. Host drops in WAITING -> host reassigned to u1
        _u0, _tok0 = _register_login_join_color(ws_drop_wait, "Host_W0", "GREEN", validator)
        u1, tok1 = _register_login_join_color(ws1, "Ana_P1", "RED", validator)
        ws_drop_wait.close_socket()
        waiting_state, _ = _recv_until_event(ws1, {"room.state_updated"}, validator)
        assert waiting_state["payload"]["host_user_id"] == u1
        assert len(waiting_state["payload"]["participants"]) == 1

        # Add u2 and u3 -> start match -> u3 drops during SYNCING before answering Berkeley
        u2, tok2 = _register_login_join_color(ws2, "Luis_P2", "YELLOW", validator)
        u3, tok3 = _register_login_join_color(ws3, "Mia_P3", "BLUE", validator)

        ws1.send(
            json.dumps(
                {
                    "event": "room.start_match",
                    "request_id": "start-sync-drop",
                    "session_token": tok1,
                    "room_id": "global",
                    "payload": {},
                }
            )
        )
        req1, _ = _recv_until_event(ws1, {"time.sync_request"}, validator)
        req2, _ = _recv_until_event(ws2, {"time.sync_request"}, validator)
        _recv_until_event(ws3, {"time.sync_request"}, validator)

        ws1.send(
            json.dumps(
                {
                    "event": "time.sync_client_time",
                    "request_id": "sync-1",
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
                    "request_id": "sync-2",
                    "session_token": tok2,
                    "room_id": "global",
                    "payload": {
                        "sync_id": req2["payload"]["sync_id"],
                        "client_time_ms": req2["payload"]["server_t0_ms"],
                    },
                }
            )
        )
        # u3 drops abruptly during SYNCING after ws1 & ws2 answered -> Berkeley finalizes immediately!
        ws3.close_socket()

        disc_sync, _ = _recv_until_event(
            ws1, {"match.player_disconnected"}, validator, timeout=2.0
        )
        assert disc_sync["payload"]["disconnected_participant_id"] == u3
        assert disc_sync["payload"]["remaining_active_count"] == 2
        started1, _ = _recv_until_event(ws1, {"match.started"}, validator, timeout=2.0)
        started2, _ = _recv_until_event(ws2, {"match.started"}, validator, timeout=2.0)
        assert started1["payload"]["phase"] == "INITIAL_ROLL"
        assert started2["payload"]["phase"] == "INITIAL_ROLL"

        # 2. Resolve INITIAL_ROLL with remaining 2 players -> enters IN_PROGRESS
        pending = {u1, u2}
        pair_map = {u1: (ws1, tok1), u2: (ws2, tok2)}
        while pending:
            round_count = len(pending)
            for pid in sorted(pending):
                sock, tok = pair_map[pid]
                sock.send(
                    json.dumps(
                        {
                            "event": "match.roll_initial",
                            "request_id": f"ir-{pid}",
                            "session_token": tok,
                            "room_id": "global",
                            "payload": {},
                        }
                    )
                )
            last_res: dict[str, Any] = {}
            for sock, _ in pair_map.values():
                for _ in range(round_count):
                    last_res, _ = _recv_until_event(
                        sock, {"match.initial_roll_result"}, validator
                    )
            if last_res["payload"]["winner_participant_id"] is not None:
                _recv_until_event(ws1, {"match.turn_changed"}, validator)
                _recv_until_event(ws2, {"match.turn_changed"}, validator)
                pending.clear()
            else:
                pending = set(last_res["payload"]["pending_participants"])

        # 3. Explicit auth.logout during IN_PROGRESS triggers clean DEFAULT_DISCONNECT for survivor
        ws2.send(
            json.dumps(
                {
                    "event": "auth.logout",
                    "request_id": "logout-mid-match",
                    "session_token": tok2,
                    "payload": {},
                }
            )
        )
        logged_out, _ = _recv_until_event(ws2, {"auth.logged_out"}, validator)
        assert logged_out["delivery"] == "unicast"

        disc_logout, _ = _recv_until_event(ws1, {"match.player_disconnected"}, validator)
        fin_logout, _ = _recv_until_event(ws1, {"match.finished"}, validator)
        assert disc_logout["payload"]["disconnected_participant_id"] == u2
        assert fin_logout["payload"]["winner_participant_id"] == u1
        assert fin_logout["payload"]["finish_reason"] == "DEFAULT_DISCONNECT"
    finally:
        for ws in (ws_drop_wait, ws1, ws2, ws3):
            try:
                ws.close()
            except Exception:
                pass
        server.shutdown()


def test_initial_roll_disconnect_resolves_remaining_players_without_stall(
    tmp_path: Path,
) -> None:
    """If 1 of 3 players disconnects during INITIAL_ROLL after others rolled, initial roll resolves cleanly."""
    validator = _load_outgoing_validator()
    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=tmp_path / "disconnect_init_roll.db",
        turn_timeout_seconds=60,
        berkeley_timeout_ms=500,
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    ws1 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws2 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws3 = connect(url, open_timeout=2.0, close_timeout=0.1)
    try:
        u1, tok1 = _register_login_join_color(ws1, "Ana_IR1", "RED", validator)
        u2, tok2 = _register_login_join_color(ws2, "Luis_IR2", "YELLOW", validator)
        u3, tok3 = _register_login_join_color(ws3, "Mia_IR3", "BLUE", validator)

        ws1.send(
            json.dumps(
                {
                    "event": "room.start_match",
                    "request_id": "start-ir",
                    "session_token": tok1,
                    "room_id": "global",
                    "payload": {},
                }
            )
        )
        for ws, tok, pid in ((ws1, tok1, u1), (ws2, tok2, u2), (ws3, tok3, u3)):
            req, _ = _recv_until_event(ws, {"time.sync_request"}, validator)
            ws.send(
                json.dumps(
                    {
                        "event": "time.sync_client_time",
                        "request_id": f"sync-{pid}",
                        "session_token": tok,
                        "room_id": "global",
                        "payload": {
                            "sync_id": req["payload"]["sync_id"],
                            "client_time_ms": req["payload"]["server_t0_ms"],
                        },
                    }
                )
            )
        for ws in (ws1, ws2, ws3):
            _recv_until_event(ws, {"match.started"}, validator)

        # Only u1 and u2 roll; u3 drops before rolling!
        ws1.send(
            json.dumps(
                {
                    "event": "match.roll_initial",
                    "request_id": "ir-1",
                    "session_token": tok1,
                    "room_id": "global",
                    "payload": {},
                }
            )
        )
        r1, _ = _recv_until_event(ws1, {"match.initial_roll_result"}, validator)
        _recv_until_event(ws2, {"match.initial_roll_result"}, validator)

        ws2.send(
            json.dumps(
                {
                    "event": "match.roll_initial",
                    "request_id": "ir-2",
                    "session_token": tok2,
                    "room_id": "global",
                    "payload": {},
                }
            )
        )
        r2, _ = _recv_until_event(ws1, {"match.initial_roll_result"}, validator)
        _recv_until_event(ws2, {"match.initial_roll_result"}, validator)

        ws3.close_socket()
        _recv_until_event(ws1, {"match.player_disconnected"}, validator)
        _recv_until_event(ws2, {"match.player_disconnected"}, validator)

        if r1["payload"]["total"] != r2["payload"]["total"]:
            turn1, _ = _recv_until_event(ws1, {"match.turn_changed"}, validator, timeout=2.0)
            turn2, _ = _recv_until_event(ws2, {"match.turn_changed"}, validator, timeout=2.0)
            expected_winner = u1 if r1["payload"]["total"] > r2["payload"]["total"] else u2
            assert turn1["payload"]["active_participant_id"] == expected_winner
            assert turn2["payload"]["active_participant_id"] == expected_winner
        else:
            # Rare tie: u1 and u2 can immediately roll the tie-break round without waiting on u3
            for ws, tok, pid in ((ws1, tok1, u1), (ws2, tok2, u2)):
                ws.send(
                    json.dumps(
                        {
                            "event": "match.roll_initial",
                            "request_id": f"tb-{pid}",
                            "session_token": tok,
                            "room_id": "global",
                            "payload": {},
                        }
                    )
                )
            res, _ = _recv_until_event(ws1, {"match.initial_roll_result"}, validator)
            assert res["payload"]["tie_break_round"] == 1
    finally:
        for ws in (ws1, ws2, ws3):
            try:
                ws.close()
            except Exception:
                pass
        server.shutdown()


def test_concurrent_actions_during_abrupt_disconnect_no_deadlock(
    tmp_path: Path,
) -> None:
    """Simultaneous roll requests and abrupt active-socket kill never deadlock and keep survivors operational."""
    validator = _load_outgoing_validator()
    config = ServerConfig(
        host="127.0.0.1",
        port=0,
        db_path=tmp_path / "disconnect_race.db",
        turn_timeout_seconds=60,
        berkeley_timeout_ms=500,
    )
    server = create_server(config, ping_interval=None, close_timeout=0.1)
    server.start()
    url = f"ws://127.0.0.1:{server.port}"

    ws1 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws2 = connect(url, open_timeout=2.0, close_timeout=0.1)
    ws3 = connect(url, open_timeout=2.0, close_timeout=0.1)
    try:
        u1, tok1 = _register_login_join_color(ws1, "Ana_R1", "RED", validator)
        u2, tok2 = _register_login_join_color(ws2, "Luis_R2", "YELLOW", validator)
        u3, tok3 = _register_login_join_color(ws3, "Mia_R3", "BLUE", validator)
        clients = {u1: (ws1, tok1), u2: (ws2, tok2), u3: (ws3, tok3)}
        ring = [u1, u2, u3]

        turn_msg = _start_berkeley_and_initial_roll(clients, host_id=u1, validator=validator)
        active_id = turn_msg["payload"]["active_participant_id"]
        next_id = ring[(ring.index(active_id) + 1) % 3]
        third_id = ring[(ring.index(active_id) + 2) % 3]

        barrier = threading.Barrier(3)
        errors: list[Exception] = []

        def _kill_active() -> None:
            try:
                barrier.wait(timeout=2.0)
                clients[active_id][0].close_socket()
            except Exception as exc:
                errors.append(exc)

        def _spam_out_of_turn(pid: str) -> None:
            try:
                ws, tok = clients[pid]
                barrier.wait(timeout=2.0)
                ws.send(
                    json.dumps(
                        {
                            "event": "match.roll_dice",
                            "request_id": f"race-{pid}",
                            "session_token": tok,
                            "room_id": "global",
                            "payload": {},
                        }
                    )
                )
            except Exception as exc:
                errors.append(exc)

        threads = [
            threading.Thread(target=_kill_active),
            threading.Thread(target=_spam_out_of_turn, args=(next_id,)),
            threading.Thread(target=_spam_out_of_turn, args=(third_id,)),
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=4.0)
            assert not t.is_alive()
        assert errors == []

        for pid in (next_id, third_id):
            _recv_until_event(
                clients[pid][0], {"match.player_disconnected"}, validator, timeout=4.5
            )
            turn_after, _ = _recv_until_event(
                clients[pid][0], {"match.turn_changed"}, validator, timeout=4.5
            )
            assert turn_after["payload"]["reason"] == "DISCONNECT"
            assert turn_after["payload"]["active_participant_id"] == next_id
    finally:
        for ws in (ws1, ws2, ws3):
            try:
                ws.close()
            except Exception:
                pass
        server.shutdown()
