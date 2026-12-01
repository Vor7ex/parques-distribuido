"""Unit and service-wiring tests for MatchService and US2 dispatcher events (T033)."""

from __future__ import annotations

import json
from collections import deque
from pathlib import Path
from typing import Any

import jsonschema
import pytest

from src.domain.enums import ErrorCode, PlayerColor, RoomStatus, TurnPhase
from src.domain.rules_engine import RulesEngine
from src.network.client_thread import ConnectionRegistry
from src.network.dispatcher import EventDispatcher, register_us1_handlers, register_us2_handlers
from src.repositories.memory_repo import MemoryMatchRepository, MemoryUserRepository
from src.services.auth_service import AuthService
from src.services.match_service import MatchService
from src.services.room_service import RoomService

SCHEMA_PATH = (
    Path(__file__).resolve().parents[3]
    / "specs"
    / "001-parques-distribuido"
    / "contracts"
    / "events.schema.json"
)


class _RecordingChannel:
    """In-memory channel capturing and validating outgoing JSON envelopes."""

    def __init__(self, validator: jsonschema.Draft202012Validator) -> None:
        self.sent: list[dict[str, Any]] = []
        self.closed = False
        self._validator = validator

    def send_json(self, payload: dict[str, Any]) -> None:
        self._validator.validate(payload)
        self.sent.append(payload)

    def close(self) -> None:
        self.closed = True


class _ScriptedRng:
    def __init__(self, values: list[int]) -> None:
        self._values = deque(values)

    def randint(self, low: int, high: int) -> int:
        assert low == 1 and high == 6
        if not self._values:
            raise AssertionError("Scripted RNG exhausted")
        return self._values.popleft()


def _load_outgoing_validator() -> jsonschema.Draft202012Validator:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    return jsonschema.Draft202012Validator(
        {
            "$schema": schema["$schema"],
            "$defs": schema["$defs"],
            "$ref": "#/$defs/ServerToClientEnvelope",
        }
    )


def _setup_stack(
    dice_values: list[int],
) -> tuple[
    EventDispatcher,
    AuthService,
    RoomService,
    MatchService,
    MemoryUserRepository,
    MemoryMatchRepository,
    _RecordingChannel,
    _RecordingChannel,
    _RecordingChannel,
]:
    validator = _load_outgoing_validator()
    registry = ConnectionRegistry()
    ch1 = _RecordingChannel(validator)
    ch2 = _RecordingChannel(validator)
    ch3 = _RecordingChannel(validator)
    registry.register("sock-1", ch1)
    registry.register("sock-2", ch2)
    registry.register("sock-3", ch3)

    user_repo = MemoryUserRepository()
    match_repo = MemoryMatchRepository()
    auth_service = AuthService(user_repo)
    room_service = RoomService()
    dispatcher = EventDispatcher(registry, auth_service=auth_service)
    rules_engine = RulesEngine(rng=_ScriptedRng(dice_values))
    match_service = MatchService(
        user_repo=user_repo,
        match_repo=match_repo,
        auth_service=auth_service,
        room_service=room_service,
        dispatcher=dispatcher,
        rules_engine=rules_engine,
        turn_timeout_seconds=60,
        berkeley_timeout_ms=1_500,
    )
    register_us1_handlers(dispatcher, auth_service, room_service)
    register_us2_handlers(dispatcher, match_service)
    return (
        dispatcher,
        auth_service,
        room_service,
        match_service,
        user_repo,
        match_repo,
        ch1,
        ch2,
        ch3,
    )


def _register_and_login(
    dispatcher: EventDispatcher,
    channel: _RecordingChannel,
    socket_id: str,
    username: str,
) -> tuple[str, str]:
    dispatcher.dispatch(
        socket_id,
        {
            "event": "auth.register",
            "request_id": f"reg-{username}",
            "payload": {"username": username, "password": "secret123"},
        },
    )
    user_id = channel.sent[-1]["payload"]["user_id"]
    dispatcher.dispatch(
        socket_id,
        {
            "event": "auth.login",
            "request_id": f"log-{username}",
            "payload": {"username": username, "password": "secret123"},
        },
    )
    token = channel.sent[-1]["payload"]["session_token"]
    return user_id, token


def _start_and_complete_berkeley_and_initial_roll(
    dispatcher: EventDispatcher,
    ch1: _RecordingChannel,
    ch2: _RecordingChannel,
    tok1: str,
    tok2: str,
) -> None:
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.start_match",
            "request_id": "req-start",
            "session_token": tok1,
            "room_id": "global",
            "payload": {},
        },
    )
    sync_req1 = next(m for m in reversed(ch1.sent) if m["event"] == "time.sync_request")
    sync_req2 = next(m for m in reversed(ch2.sent) if m["event"] == "time.sync_request")
    sync_id = sync_req1["payload"]["sync_id"]

    dispatcher.dispatch(
        "sock-1",
        {
            "event": "time.sync_client_time",
            "request_id": "req-sync-1",
            "session_token": tok1,
            "room_id": "global",
            "payload": {
                "sync_id": sync_id,
                "client_time_ms": sync_req1["payload"]["server_t0_ms"] + 50,
            },
        },
    )
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "time.sync_client_time",
            "request_id": "req-sync-2",
            "session_token": tok2,
            "room_id": "global",
            "payload": {
                "sync_id": sync_id,
                "client_time_ms": sync_req2["payload"]["server_t0_ms"] - 30,
            },
        },
    )
    assert ch1.sent[-1]["event"] == "match.started"

    dispatcher.dispatch(
        "sock-1",
        {
            "event": "match.roll_initial",
            "request_id": "init-1",
            "session_token": tok1,
            "room_id": "global",
            "payload": {},
        },
    )
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "match.roll_initial",
            "request_id": "init-2",
            "session_token": tok2,
            "room_id": "global",
            "payload": {},
        },
    )
    assert ch1.sent[-1]["event"] == "match.turn_changed"


def test_start_match_enforces_preconditions_and_locks_room_for_new_joiners() -> None:
    """room.start_match checks player count, host, colors, and locks room against new room.join."""
    (
        dispatcher,
        _auth,
        _room,
        match_service,
        _urepo,
        _mrepo,
        ch1,
        ch2,
        ch3,
    ) = _setup_stack([6, 5, 2, 1])

    try:
        _u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_M1")
        _u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_M2")
        _u3, tok3 = _register_and_login(dispatcher, ch3, "sock-3", "Mia_M3")

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.join",
                "request_id": "j1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        # < 2 players -> NOT_ENOUGH_PLAYERS
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "s-few",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        assert ch1.sent[-1]["event"] == "server.error"
        assert ch1.sent[-1]["payload"]["code"] == ErrorCode.NOT_ENOUGH_PLAYERS.value

        dispatcher.dispatch(
            "sock-2",
            {
                "event": "room.join",
                "request_id": "j2",
                "session_token": tok2,
                "room_id": "global",
                "payload": {},
            },
        )
        # Non-host -> FORBIDDEN_NOT_HOST
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "room.start_match",
                "request_id": "s-host",
                "session_token": tok2,
                "room_id": "global",
                "payload": {},
            },
        )
        assert ch2.sent[-1]["payload"]["code"] == ErrorCode.FORBIDDEN_NOT_HOST.value

        # Missing colors -> COLOR_REQUIRED
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "s-color",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        assert ch1.sent[-1]["payload"]["code"] == ErrorCode.COLOR_REQUIRED.value

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.select_color",
                "request_id": "c1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"color": "RED"},
            },
        )
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "room.select_color",
                "request_id": "c2",
                "session_token": tok2,
                "room_id": "global",
                "payload": {"color": "YELLOW"},
            },
        )

        # Host starts match -> room locks and rejects sock-3 with ROOM_LOCKED
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "s-ok",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        locked_state = next(
            m for m in ch3.sent if m["event"] == "room.state_updated" and m["payload"]["locked"]
        )
        assert locked_state["payload"]["status"] == RoomStatus.SYNCING.value

        dispatcher.dispatch(
            "sock-3",
            {
                "event": "room.join",
                "request_id": "j3-locked",
                "session_token": tok3,
                "room_id": "global",
                "payload": {},
            },
        )
        assert ch3.sent[-1]["event"] == "server.error"
        assert ch3.sent[-1]["delivery"] == "unicast"
        assert ch3.sent[-1]["payload"]["code"] == ErrorCode.ROOM_LOCKED.value
    finally:
        match_service.shutdown()


def test_match_service_executes_dice_jail_move_captures_and_crown_via_dispatcher() -> None:
    """Dispatcher routes roll_dice, jail_choice, move_token (with capture), and crown_token."""
    dice = [
        6, 5,  # u1 initial -> 11 (wins first turn)
        1, 2,  # u2 initial -> 3
        3, 3,  # u1 opening pair: 4 in jail -> auto exit all 4 to TRACK_00 (consecutive_pairs=0)
        1, 1,  # u1 pair 1: move token 0 to TRACK_02
        1, 1,  # u1 pair 2: move token 0 to TRACK_04
        4, 4,  # u1 pair 3 -> WAIT_CROWN_CHOICE -> crown token 1 (retains turn)
        1, 2,  # u1 non-pair: move token 2 to TRACK_03 -> turn to u2
        5, 5,  # u2 turn 2: 4 in jail + pair -> auto exit all 4 to TRACK_17
        1, 2,  # u2 turn 2: move token 0 to TRACK_20
        6, 6,  # u1 turn 3 (0 in jail, pair 1): move token 0 from TRACK_04 to TRACK_16
        2, 2,  # u1 turn 3 pair 2: move token 0 from TRACK_16 to TRACK_20 -> CAPTURES u2 token 0!
        1, 3,  # u1 turn 3 non-pair: move token 0 from TRACK_20 to TRACK_24 -> turn to u2
        2, 2,  # u2 turn 4 (1 in jail, pair): match.jail_choice EXIT_ONE_AND_MOVE!
    ]
    (
        dispatcher,
        _auth,
        room_service,
        match_service,
        _urepo,
        _mrepo,
        ch1,
        ch2,
        _ch3,
    ) = _setup_stack(dice)

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_Play")
        _u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_Play")
        for sock, tok, color in (
            ("sock-1", tok1, "RED"),
            ("sock-2", tok2, "YELLOW"),
        ):
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.join",
                    "request_id": f"j-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {},
                },
            )
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.select_color",
                    "request_id": f"c-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {"color": color},
                },
            )

        _start_and_complete_berkeley_and_initial_roll(dispatcher, ch1, ch2, tok1, tok2)

        # u1 roll 1: [3, 3] auto-exits all 4 tokens from jail
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        assert any(m["event"] == "match.board_updated" and m["payload"]["action_kind"] == "JAIL_EXIT_ALL" for m in ch2.sent[-3:])
        assert ch1.sent[-1]["event"] == "match.turn_changed"
        assert ch1.sent[-1]["payload"]["reason"] == "PAIRS_RETAIN"

        # u1 roll 2: [1, 1] -> move token 0 to TRACK_02 (pair 1)
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r2",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m2",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 0, "to_node_id": "TRACK_02"}]},
            },
        )

        # u1 roll 3: [1, 1] -> move token 0 to TRACK_04 (pair 2)
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r2b",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m2b",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 0, "to_node_id": "TRACK_04"}]},
            },
        )

        # u1 roll 4: [4, 4] -> 3rd consecutive pair -> WAIT_CROWN_CHOICE -> crown token 1 (retains turn)
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r3",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        assert room_service.room.turn_phase is TurnPhase.WAIT_CROWN_CHOICE
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.crown_token",
                "request_id": "crown-1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"token_id": 1},
            },
        )
        crown_board = next(m for m in reversed(ch1.sent) if m["event"] == "match.board_updated")
        assert crown_board["payload"]["action_kind"] == "CROWN"
        assert ch1.sent[-1]["event"] == "match.turn_changed"
        assert ch1.sent[-1]["payload"]["reason"] == "PAIRS_RETAIN"
        assert ch1.sent[-1]["payload"]["active_color"] == "RED"

        # u1 roll 5: [1, 2] -> move token 2 to TRACK_03 -> passes turn to YELLOW
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r3b",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m3b",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 2, "to_node_id": "TRACK_03"}]},
            },
        )
        assert ch1.sent[-1]["event"] == "match.turn_changed"
        assert ch1.sent[-1]["payload"]["active_color"] == "YELLOW"

        # u2 exits jail with [5, 5] and moves token 0 with [1, 2] to TRACK_20
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "match.roll_dice",
                "request_id": "r4",
                "session_token": tok2,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "match.roll_dice",
                "request_id": "r5",
                "session_token": tok2,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "match.move_token",
                "request_id": "m5",
                "session_token": tok2,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 0, "to_node_id": "TRACK_20"}]},
            },
        )

        # u1 moves token 0 TRACK_04 -> TRACK_16 -> TRACK_20 and captures u2 token 0
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r6",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m6",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 0, "to_node_id": "TRACK_16"}]},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r7",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m7",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 0, "to_node_id": "TRACK_20"}]},
            },
        )
        cap_board = next(m for m in reversed(ch2.sent) if m["event"] == "match.board_updated")
        assert len(cap_board["payload"]["captures"]) == 1
        assert cap_board["payload"]["captures"][0]["sent_to_node_id"] == "JAIL_YELLOW"

        # u1 passes turn to u2, then u2 rolls [2, 2] with 1 in jail and sends match.jail_choice
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r8",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m8",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 0, "to_node_id": "TRACK_24"}]},
            },
        )
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "match.roll_dice",
                "request_id": "r9",
                "session_token": tok2,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "match.jail_choice",
                "request_id": "jc-1",
                "session_token": tok2,
                "room_id": "global",
                "payload": {
                    "choice": "EXIT_ONE_AND_MOVE",
                    "move": {"token_id": 1, "to_node_id": "TRACK_19"},
                },
            },
        )
        jc_board = next(m for m in reversed(ch1.sent) if m["event"] == "match.board_updated")
        assert jc_board["payload"]["action_kind"] == "JAIL_EXIT_ONE_AND_MOVE"
        p2 = next(p for p in room_service.room.participants if p.participant_id != u1)
        assert p2.tokens[0].node_id == "TRACK_17"
        assert p2.tokens[1].node_id == "TRACK_19"
    finally:
        match_service.shutdown()


def test_winning_with_four_tokens_persists_match_stats_and_unlocks_room() -> None:
    """Reaching META with 4th token emits match.finished, persists MatchRecord & stats, and unlocks room."""
    dice = [
        6, 5,  # u1 initial -> 11
        1, 2,  # u2 initial -> 3
        3,  # u1 single-die endgame roll: HOME_RED_4 -> META!
    ]
    (
        dispatcher,
        _auth,
        room_service,
        match_service,
        user_repo,
        match_repo,
        ch1,
        ch2,
        ch3,
    ) = _setup_stack(dice)

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_Win")
        u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_Lose")
        _u3, tok3 = _register_and_login(dispatcher, ch3, "sock-3", "Mia_Next")

        for sock, tok, color in (
            ("sock-1", tok1, "RED"),
            ("sock-2", tok2, "YELLOW"),
        ):
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.join",
                    "request_id": f"j-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {},
                },
            )
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.select_color",
                    "request_id": f"c-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {"color": color},
                },
            )

        _start_and_complete_berkeley_and_initial_roll(dispatcher, ch1, ch2, tok1, tok2)
        match_id = room_service.room.match_id
        assert match_id is not None

        # Place 3 tokens of u1 in META and 1 at HOME_RED_4 (3 steps from META)
        p1 = next(p for p in room_service.room.participants if p.participant_id == u1)
        for tid in range(3):
            p1.tokens[tid].node_id = "META"
            p1.tokens[tid].steps_from_salida = 71
            p1.tokens[tid].is_finished = True
        p1.tokens[3].node_id = "HOME_RED_4"
        p1.tokens[3].steps_from_salida = 68

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "win-roll",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "win-move",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 3, "to_node_id": "META"}]},
            },
        )

        finished_msg = next(m for m in ch1.sent if m["event"] == "match.finished")
        assert finished_msg["delivery"] == "broadcast"
        assert finished_msg["payload"]["match_id"] == match_id
        assert finished_msg["payload"]["winner_participant_id"] == u1
        assert finished_msg["payload"]["winner_name"] == "Ana_Win"
        assert finished_msg["payload"]["winner_color"] == "RED"
        assert finished_msg["payload"]["finish_reason"] == "FOUR_TOKENS_META"
        assert finished_msg["payload"]["room_unlocked"] is True

        # Persistence verified in MatchRepository & UserRepository
        saved_match = match_repo.get_match_by_id(match_id)
        assert saved_match is not None
        assert saved_match.winner_user_id == u1
        assert saved_match.finish_reason == "FOUR_TOKENS_META"

        u1_acc = user_repo.get_by_id(u1)
        u2_acc = user_repo.get_by_id(u2)
        assert u1_acc is not None and u1_acc.matches_played == 1 and u1_acc.matches_won == 1
        assert u2_acc is not None and u2_acc.matches_played == 1 and u2_acc.matches_won == 0
        assert len(match_repo.get_user_history(u1)) == 1

        # Room is unlocked back to WAITING and sock-3 can join
        assert room_service.room.status is RoomStatus.WAITING
        assert room_service.room.match_id is None
        dispatcher.dispatch(
            "sock-3",
            {
                "event": "room.join",
                "request_id": "j3-after",
                "session_token": tok3,
                "room_id": "global",
                "payload": {},
            },
        )
        assert ch3.sent[-1]["event"] == "room.state_updated"
        assert ch3.sent[-1]["payload"]["locked"] is False
    finally:
        match_service.shutdown()


def test_us2_handlers_consume_session_guard_without_redundant_validate_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """US2 handlers use disp.current_session guarded by EventDispatcher without calling validate_session again."""
    (
        dispatcher,
        auth_service,
        _room,
        match_service,
        _urepo,
        _mrepo,
        ch1,
        ch2,
        _ch3,
    ) = _setup_stack([6, 5, 1, 2, 3, 4])

    try:
        _u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_Guard")
        _u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_Guard")
        for sock, tok, color in (
            ("sock-1", tok1, "RED"),
            ("sock-2", tok2, "YELLOW"),
        ):
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.join",
                    "request_id": f"jg-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {},
                },
            )
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.select_color",
                    "request_id": f"cg-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {"color": color},
                },
            )

        validate_calls = 0
        original_validate = auth_service.validate_session

        def spy_validate(session_token: str | None, *, socket_id: str | None = None):
            nonlocal validate_calls
            validate_calls += 1
            return original_validate(session_token, socket_id=socket_id)

        monkeypatch.setattr(auth_service, "validate_session", spy_validate)

        _start_and_complete_berkeley_and_initial_roll(dispatcher, ch1, ch2, tok1, tok2)
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "rg-1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        # Dispatches after spy: start_match (1) + 2*sync (2) + 2*roll_initial (2) + roll_dice (1) = 6
        assert validate_calls == 6
    finally:
        match_service.shutdown()


def test_disconnect_removes_onboard_tokens_prevents_capture_and_preserves_meta_count() -> None:
    """Disconnecting withdraws board tokens, hides them from snapshot/captures, and keeps tokens_in_meta in summary."""
    dice = [
        6, 5,  # u1 initial -> 11
        1, 2,  # u2 initial -> 3
        1, 1,  # u3 initial -> 2
        1, 2,  # u1 rolls [1, 2] to advance past u2's former node without capturing
    ]
    (
        dispatcher,
        _auth,
        room_service,
        match_service,
        _urepo,
        _mrepo,
        ch1,
        ch2,
        ch3,
    ) = _setup_stack(dice)

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_Rem")
        u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_Rem")
        u3, tok3 = _register_and_login(dispatcher, ch3, "sock-3", "Mia_Rem")
        for sock, tok, color in (
            ("sock-1", tok1, "RED"),
            ("sock-2", tok2, "YELLOW"),
            ("sock-3", tok3, "BLUE"),
        ):
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.join",
                    "request_id": f"jr-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {},
                },
            )
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.select_color",
                    "request_id": f"cr-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {"color": color},
                },
            )

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "sr",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        sync_id = next(m for m in ch1.sent if m["event"] == "time.sync_request")["payload"]["sync_id"]
        for sock, tok in (("sock-1", tok1), ("sock-2", tok2), ("sock-3", tok3)):
            dispatcher.dispatch(
                sock,
                {
                    "event": "time.sync_client_time",
                    "request_id": f"sync-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {"sync_id": sync_id, "client_time_ms": 1_000},
                },
            )
        for sock, tok in (("sock-1", tok1), ("sock-2", tok2), ("sock-3", tok3)):
            dispatcher.dispatch(
                sock,
                {
                    "event": "match.roll_initial",
                    "request_id": f"ir-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {},
                },
            )

        # Place u1 on TRACK_01, and u2 on TRACK_04 + 1 token in META
        p1 = next(p for p in room_service.room.participants if p.participant_id == u1)
        p1.tokens[0].node_id = "TRACK_01"
        p1.tokens[0].steps_from_salida = 1
        p2 = next(p for p in room_service.room.participants if p.participant_id == u2)
        p2.tokens[0].node_id = "TRACK_04"
        p2.tokens[0].steps_from_salida = 55
        p2.tokens[1].node_id = "META"
        p2.tokens[1].steps_from_salida = 71
        p2.tokens[1].is_finished = True

        # u2 disconnects -> removed_tokens lists TRACK_04, META, and JAIL_YELLOW
        dispatcher.handle_disconnect("sock-2")
        disc_msg = next(m for m in ch1.sent if m["event"] == "match.player_disconnected")
        assert {
            (rt["token_id"], rt["from_node_id"])
            for rt in disc_msg["payload"]["removed_tokens"]
        } == {
            (0, "TRACK_04"),
            (1, "META"),
            (2, "JAIL_YELLOW"),
            (3, "JAIL_YELLOW"),
        }
        assert p2.tokens == []

        # u1 lands on TRACK_04 -> zero captures and u2 absent from tokens_snapshot
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_dice",
                "request_id": "r-after",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m-after",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"moves": [{"token_id": 0, "to_node_id": "TRACK_04"}]},
            },
        )
        board_msg = next(m for m in reversed(ch1.sent) if m["event"] == "match.board_updated")
        assert board_msg["payload"]["captures"] == []
        assert all(t["participant_id"] != u2 for t in board_msg["payload"]["tokens_snapshot"])

        # u3 disconnects -> u1 wins DEFAULT_DISCONNECT with u2's tokens_in_meta == 1 preserved
        dispatcher.handle_disconnect("sock-3")
        fin_msg = next(m for m in ch1.sent if m["event"] == "match.finished")
        u2_summary = next(s for s in fin_msg["payload"]["summary"] if s["participant_id"] == u2)
        assert u2_summary["final_status"] == "DISCONNECTED"
        assert u2_summary["tokens_in_meta"] == 1
    finally:
        match_service.shutdown()


def test_last_human_disconnect_against_bot_awards_bot_and_clears_orphaned_bot_room() -> None:
    """When the sole human disconnects in a Human+Bot match, Bot wins DEFAULT_DISCONNECT and room resets empty."""
    from src.domain.entities import Participant

    (
        dispatcher,
        _auth,
        room_service,
        match_service,
        _urepo,
        match_repo,
        ch1,
        _ch2,
        _ch3,
    ) = _setup_stack([])

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_BotDisc")
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.join",
                "request_id": "j-bot",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.select_color",
                "request_id": "c-bot",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"color": "RED"},
            },
        )
        with room_service.lock:
            room_service.room.participants.append(
                Participant(
                    participant_id="bot_yellow",
                    display_name="Bot Amarillo",
                    is_bot=True,
                    color=PlayerColor.YELLOW,
                    connection_status="CONNECTED",
                )
            )

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "s-bot",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        match_id = room_service.room.match_id
        assert match_id is not None

        dispatcher.handle_disconnect("sock-1")

        saved = match_repo.get_match_by_id(match_id)
        assert saved is not None
        assert saved.finish_reason == "DEFAULT_DISCONNECT"
        assert saved.winner_user_id is None
        assert saved.winner_name == "Bot Amarillo"
        assert room_service.room.status is RoomStatus.WAITING
        assert room_service.room.participants == []
        assert room_service.room.host_user_id is None
    finally:
        match_service.shutdown()


def test_submit_sync_time_rejects_after_aborted_sync_and_clears_berkeley_rounds() -> None:
    """Aborting SYNCING via disconnect cancels active Berkeley round and rejects stale sync samples."""
    (
        dispatcher,
        _auth,
        room_service,
        match_service,
        _urepo,
        _match_repo,
        ch1,
        ch2,
        _ch3,
    ) = _setup_stack([])

    try:
        _u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_SyncAbort")
        _u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_SyncAbort")
        for sock, tok, color in (("sock-1", tok1, "RED"), ("sock-2", tok2, "YELLOW")):
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.join",
                    "request_id": f"j-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {},
                },
            )
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.select_color",
                    "request_id": f"c-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {"color": color},
                },
            )

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "start-sync",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        sync_id = next(
            m for m in ch1.sent if m["event"] == "time.sync_request"
        )["payload"]["sync_id"]

        # Disconnecting sock-2 during SYNCING leaves 1 player -> DEFAULT_DISCONNECT resets to WAITING
        dispatcher.handle_disconnect("sock-2")
        assert room_service.room.status is RoomStatus.WAITING
        assert match_service._berkeley._rounds == {}

        # Late time.sync_client_time from sock-1 must be rejected as INVALID_PHASE
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "time.sync_client_time",
                "request_id": "late-sync",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"sync_id": sync_id, "client_time_ms": 1_000},
            },
        )
        err = ch1.sent[-1]
        assert err["event"] == "server.error"
        assert err["payload"]["code"] == ErrorCode.INVALID_PHASE.value
    finally:
        match_service.shutdown()


def test_on_bot_step_passes_turn_safely_when_execute_turn_returns_false(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """If BotPlayer.execute_turn returns False, MatchService passes turn instead of stalling."""
    from src.domain.entities import Participant

    (
        dispatcher,
        _auth,
        room_service,
        match_service,
        _urepo,
        _match_repo,
        ch1,
        _ch2,
        _ch3,
    ) = _setup_stack([1, 2, 6, 5])

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_BotFallback")
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.join",
                "request_id": "j-fb",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.select_color",
                "request_id": "c-fb",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"color": "RED"},
            },
        )
        with room_service.lock:
            room_service.room.participants.append(
                Participant(
                    participant_id="bot_yellow",
                    display_name="Bot Amarillo",
                    is_bot=True,
                    color=PlayerColor.YELLOW,
                    connection_status="CONNECTED",
                )
            )

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "s-fb",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        sync_id = next(
            m for m in ch1.sent if m["event"] == "time.sync_request"
        )["payload"]["sync_id"]
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "time.sync_client_time",
                "request_id": "sync-fb",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"sync_id": sync_id, "client_time_ms": 1_000},
            },
        )
        # Human rolls 1+2=3 while bot auto-rolls 6+5=11 -> bot_yellow starts IN_PROGRESS
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_initial",
                "request_id": "ir-fb",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )

        with room_service.lock:
            room = room_service.room
            room.turn_phase = TurnPhase.WAIT_ACTION
            match_id = room.match_id
            match_service._turn_generation += 1
            gen = match_service._turn_generation
            assert room.turn_order[room.active_turn_index] == "bot_yellow"

        monkeypatch.setattr(
            match_service._bot_player,
            "execute_turn",
            lambda *_args, **_kwargs: False,
        )
        match_service._on_bot_step(match_id, gen, "bot_yellow")

        with room_service.lock:
            assert room_service.room.turn_order[room_service.room.active_turn_index] == u1
            assert room_service.room.turn_phase is TurnPhase.WAIT_ROLL

        turn_msg = next(
            m for m in reversed(ch1.sent) if m["event"] == "match.turn_changed"
        )
        assert turn_msg["payload"]["active_participant_id"] == u1
        assert turn_msg["payload"]["reason"] == "NO_LEGAL_MOVES"
    finally:
        match_service.shutdown()


def test_waiting_disconnect_toctou_holds_room_lock_across_session_revocation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """handle_waiting_disconnect keeps room_service.lock held while revoking the socket session."""
    import threading

    (
        dispatcher,
        auth_service,
        room_service,
        match_service,
        _urepo,
        _match_repo,
        ch1,
        ch2,
        _ch3,
    ) = _setup_stack([])

    try:
        _register_and_login(dispatcher, ch1, "sock-1", "Ana_Toctou1")
        _u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_Toctou2")
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "room.join",
                "request_id": "j-toctou",
                "session_token": tok2,
                "room_id": "global",
                "payload": {},
            },
        )

        other_thread_acquired: list[bool] = []
        original_revoke = auth_service.revoke_by_socket

        def spy_revoke(socket_id: str):
            def _probe() -> None:
                acquired = room_service.lock.acquire(blocking=False)
                other_thread_acquired.append(acquired)
                if acquired:
                    room_service.lock.release()

            t = threading.Thread(target=_probe)
            t.start()
            t.join(timeout=1.0)
            return original_revoke(socket_id)

        monkeypatch.setattr(auth_service, "revoke_by_socket", spy_revoke)
        dispatcher.handle_disconnect("sock-2")

        assert other_thread_acquired == [False, False]
    finally:
        match_service.shutdown()


def test_register_us2_before_us1_preserves_logout_hook_for_active_match() -> None:
    """Registering US2 handlers before US1 still propagates auth.logout into MatchService."""
    validator = _load_outgoing_validator()
    registry = ConnectionRegistry()
    ch1 = _RecordingChannel(validator)
    ch2 = _RecordingChannel(validator)
    registry.register("sock-1", ch1)
    registry.register("sock-2", ch2)

    user_repo = MemoryUserRepository()
    match_repo = MemoryMatchRepository()
    auth_service = AuthService(user_repo)
    room_service = RoomService()
    dispatcher = EventDispatcher(registry, auth_service=auth_service)
    match_service = MatchService(
        user_repo=user_repo,
        match_repo=match_repo,
        auth_service=auth_service,
        room_service=room_service,
        dispatcher=dispatcher,
        rules_engine=RulesEngine(rng=_ScriptedRng([5, 4, 2, 1])),
    )
    # Intentionally reversed order: US2 before US1
    register_us2_handlers(dispatcher, match_service)
    register_us1_handlers(dispatcher, auth_service, room_service)

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_Order1")
        u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_Order2")
        for sock, tok, color in (("sock-1", tok1, "RED"), ("sock-2", tok2, "YELLOW")):
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.join",
                    "request_id": f"j-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {},
                },
            )
            dispatcher.dispatch(
                sock,
                {
                    "event": "room.select_color",
                    "request_id": f"c-{sock}",
                    "session_token": tok,
                    "room_id": "global",
                    "payload": {"color": color},
                },
            )
        _start_and_complete_berkeley_and_initial_roll(dispatcher, ch1, ch2, tok1, tok2)

        dispatcher.dispatch(
            "sock-2",
            {
                "event": "auth.logout",
                "request_id": "logout-order",
                "session_token": tok2,
                "payload": {},
            },
        )
        assert any(m["event"] == "match.player_disconnected" for m in ch1.sent)
        fin = next(m for m in ch1.sent if m["event"] == "match.finished")
        assert fin["payload"]["winner_participant_id"] == u1
        assert fin["payload"]["finish_reason"] == "DEFAULT_DISCONNECT"
    finally:
        match_service.shutdown()


def test_last_human_disconnect_with_multiple_bots_unlocks_room_immediately() -> None:
    """When the only human disconnects from a match with 2+ Bots, the room unlocks to WAITING cleanly."""
    (
        dispatcher,
        _auth,
        room_service,
        match_service,
        _urepo,
        _mrepo,
        ch1,
        _ch2,
        _ch3,
    ) = _setup_stack([6, 5, 1, 2, 2, 1])

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Vortex_H")
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.join",
                "request_id": "j1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.select_color",
                "request_id": "c1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"color": "GREEN"},
            },
        )
        room_service.add_bot(u1, color="RED")
        room_service.add_bot(u1, color="BLUE")

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "start-bots",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        sync_req = next(m for m in reversed(ch1.sent) if m["event"] == "time.sync_request")
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "time.sync_client_time",
                "request_id": "sync-bots",
                "session_token": tok1,
                "room_id": "global",
                "payload": {
                    "sync_id": sync_req["payload"]["sync_id"],
                    "client_time_ms": sync_req["payload"]["server_t0_ms"],
                },
            },
        )

        # Last human abruptly disconnects -> 0 humans left -> room must unlock immediately
        dispatcher.handle_disconnect("sock-1")

        assert room_service.room.status is RoomStatus.WAITING
        assert room_service.room.participants == []
        assert room_service.room.match_id is None
    finally:
        match_service.shutdown()
