"""Contract tests verifying all 16 incoming and 16 outgoing events against JSON Schema (T013)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import jsonschema
import pytest

from src.network.client_thread import ConnectionRegistry
from src.network.dispatcher import EventDispatcher

SCHEMA_PATH = (
    Path(__file__).resolve().parents[3]
    / "specs"
    / "001-parques-distribuido"
    / "contracts"
    / "events.schema.json"
)


def _load_validators() -> tuple[
    jsonschema.Draft202012Validator, jsonschema.Draft202012Validator
]:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    incoming_schema = {
        "$schema": schema["$schema"],
        "$defs": schema["$defs"],
        "$ref": "#/$defs/ClientToServerEnvelope",
    }
    outgoing_schema = {
        "$schema": schema["$schema"],
        "$defs": schema["$defs"],
        "$ref": "#/$defs/ServerToClientEnvelope",
    }
    return (
        jsonschema.Draft202012Validator(incoming_schema),
        jsonschema.Draft202012Validator(outgoing_schema),
    )


INCOMING_VALIDATOR, OUTGOING_VALIDATOR = _load_validators()

VALID_INCOMING_SAMPLES: list[dict[str, Any]] = [
    {
        "event": "auth.register",
        "request_id": "req-01",
        "payload": {"username": "ana_01", "password": "secret123"},
    },
    {
        "event": "auth.login",
        "request_id": "req-02",
        "payload": {"username": "ana_01", "password": "secret123"},
    },
    {
        "event": "auth.logout",
        "request_id": "req-03",
        "session_token": "tok_1",
        "payload": {},
    },
    {
        "event": "room.join",
        "request_id": "req-04",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {},
    },
    {
        "event": "room.leave",
        "request_id": "req-05",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {},
    },
    {
        "event": "room.select_color",
        "request_id": "req-06",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {"color": "RED"},
    },
    {
        "event": "room.add_bot",
        "request_id": "req-07",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {"color": "YELLOW"},
    },
    {
        "event": "room.remove_bot",
        "request_id": "req-08",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {"participant_id": "bot_1"},
    },
    {
        "event": "room.start_match",
        "request_id": "req-09",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {},
    },
    {
        "event": "time.sync_client_time",
        "request_id": "req-10",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {"sync_id": "s1", "client_time_ms": 1_795_980_000_050},
    },
    {
        "event": "match.roll_initial",
        "request_id": "req-11",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {},
    },
    {
        "event": "match.roll_dice",
        "request_id": "req-12",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {},
    },
    {
        "event": "match.move_token",
        "request_id": "req-13",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {"moves": [{"token_id": 0, "to_node_id": "TRACK_09"}]},
    },
    {
        "event": "match.jail_choice",
        "request_id": "req-14",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {
            "choice": "EXIT_ONE_AND_MOVE",
            "move": {"token_id": 2, "to_node_id": "TRACK_19"},
        },
    },
    {
        "event": "match.crown_token",
        "request_id": "req-15",
        "session_token": "tok_1",
        "room_id": "global",
        "payload": {"token_id": 1},
    },
    {
        "event": "stats.query",
        "request_id": "req-16",
        "session_token": "tok_1",
        "payload": {"target_username": "ana_01"},
    },
]

_TOKENS_8 = [
    {
        "participant_id": "u1",
        "token_id": i,
        "color": "RED",
        "node_id": "JAIL_RED",
        "steps_from_salida": -1,
    }
    for i in range(4)
] + [
    {
        "participant_id": "bot_1",
        "token_id": i,
        "color": "YELLOW",
        "node_id": "JAIL_YELLOW",
        "steps_from_salida": -1,
    }
    for i in range(4)
]

VALID_OUTGOING_SAMPLES: list[dict[str, Any]] = [
    {
        "event": "auth.registered",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "request_id": "req-01",
        "payload": {"user_id": "u1", "username": "ana_01"},
    },
    {
        "event": "auth.authenticated",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "request_id": "req-02",
        "payload": {"session_token": "tok_1", "user_id": "u1", "username": "ana_01"},
    },
    {
        "event": "auth.logged_out",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "request_id": "req-03",
        "payload": {"username": "ana_01"},
    },
    {
        "event": "time.sync_request",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "request_id": None,
        "payload": {"sync_id": "s1", "server_t0_ms": 1_795_980_000_000},
    },
    {
        "event": "time.sync_adjustment",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "request_id": "req-10",
        "payload": {
            "sync_id": "s1",
            "offset_ms": -12,
            "synced_epoch_ms": 1_795_980_000_040,
            "rtt_ms": 18,
        },
    },
    {
        "event": "match.move_recommendation",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "request_id": "req-12",
        "payload": {
            "recommendation_id": "rec-1",
            "dice": [4, 2],
            "action_kind": "MOVE_SUM",
            "suggested_moves": [
                {
                    "token_id": 0,
                    "from_node_id": "TRACK_03",
                    "to_node_id": "TRACK_09",
                    "steps": 6,
                }
            ],
            "justification": "Captura la ficha rival en TRACK_09.",
        },
    },
    {
        "event": "stats.response",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "request_id": "req-16",
        "payload": {
            "personal_history": [
                {
                    "match_id": "m1",
                    "ended_at_ms": 1_795_979_000_000,
                    "color": "RED",
                    "outcome": "WON",
                    "winner_name": "ana_01",
                    "tokens_in_meta": 4,
                }
            ],
            "leaderboard": [
                {
                    "username": "ana_01",
                    "matches_won": 5,
                    "matches_played": 7,
                    "win_rate_pct": 71.43,
                }
            ],
            "target_probability": {
                "username": "ana_01",
                "matches_played": 7,
                "matches_won": 5,
                "win_probability_pct": 71.43,
                "has_history": True,
            },
        },
    },
    {
        "event": "server.error",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "request_id": "req-12",
        "payload": {
            "code": "NOT_YOUR_TURN",
            "message": "No es tu turno en este momento.",
            "related_event": "match.roll_dice",
        },
    },
    {
        "event": "room.state_updated",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "request_id": "req-04",
        "payload": {
            "status": "WAITING",
            "locked": False,
            "host_user_id": "u1",
            "participants": [
                {
                    "participant_id": "u1",
                    "display_name": "ana_01",
                    "is_bot": False,
                    "color": "RED",
                    "connection_status": "CONNECTED",
                }
            ],
        },
    },
    {
        "event": "match.started",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "request_id": "req-09",
        "payload": {
            "match_id": "m1",
            "started_at_ms": 1_795_980_000_100,
            "phase": "INITIAL_ROLL",
            "turn_order": ["u1", "bot_1"],
            "tokens_snapshot": _TOKENS_8,
        },
    },
    {
        "event": "match.initial_roll_result",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "request_id": "req-11",
        "payload": {
            "participant_id": "u1",
            "display_name": "ana_01",
            "dice": [5, 4],
            "total": 9,
            "tie_break_round": 0,
            "pending_participants": ["bot_1"],
            "winner_participant_id": None,
        },
    },
    {
        "event": "match.turn_changed",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "request_id": None,
        "payload": {
            "active_participant_id": "u1",
            "active_color": "RED",
            "turn_phase": "WAIT_ROLL",
            "turn_deadline_ms": 1_795_980_060_200,
            "jail_attempts_left": 3,
            "consecutive_pairs": 0,
            "reason": "INITIAL_WINNER",
            "notice_text": "Turno de ana_01 (Rojo).",
        },
    },
    {
        "event": "match.dice_rolled",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "request_id": "req-12",
        "payload": {
            "participant_id": "u1",
            "is_bot": False,
            "dice": [3, 3],
            "is_pair": True,
            "consecutive_pairs": 1,
            "jail_attempts_left": 2,
            "has_legal_moves": True,
            "turn_phase": "WAIT_ACTION",
            "notice_text": "ana_01 sacó pares (3-3).",
        },
    },
    {
        "event": "match.board_updated",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "request_id": "req-13",
        "payload": {
            "actor_participant_id": "u1",
            "is_bot": False,
            "action_kind": "MOVE_SUM",
            "moved_tokens": [
                {
                    "participant_id": "u1",
                    "token_id": 0,
                    "color": "RED",
                    "from_node_id": "TRACK_00",
                    "to_node_id": "TRACK_06",
                    "steps_from_salida": 6,
                }
            ],
            "captures": [],
            "tokens_snapshot": _TOKENS_8[:4],
            "notice_text": "ana_01 movió ficha #1 a TRACK_06.",
        },
    },
    {
        "event": "match.player_disconnected",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "request_id": None,
        "payload": {
            "disconnected_participant_id": "u2",
            "display_name": "carlos",
            "removed_tokens": [{"token_id": 0, "from_node_id": "TRACK_21"}],
            "new_host_user_id": "u1",
            "remaining_active_count": 1,
            "notice_text": "carlos se desconectó; sus fichas fueron retiradas.",
        },
    },
    {
        "event": "match.finished",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "request_id": "req-13",
        "payload": {
            "match_id": "m1",
            "winner_participant_id": "u1",
            "winner_name": "ana_01",
            "winner_color": "RED",
            "finish_reason": "FOUR_TOKENS_META",
            "summary": [
                {
                    "participant_id": "u1",
                    "display_name": "ana_01",
                    "color": "RED",
                    "is_bot": False,
                    "tokens_in_meta": 4,
                    "captures_made": 1,
                    "final_status": "WON",
                },
                {
                    "participant_id": "bot_1",
                    "display_name": "Bot Amarillo",
                    "color": "YELLOW",
                    "is_bot": True,
                    "tokens_in_meta": 0,
                    "captures_made": 0,
                    "final_status": "LOST",
                },
            ],
            "room_unlocked": True,
        },
    },
]


def test_all_16_incoming_events_match_schema() -> None:
    """Every incoming client event in events.schema.json passes validation."""
    assert len(VALID_INCOMING_SAMPLES) == 16
    for sample in VALID_INCOMING_SAMPLES:
        INCOMING_VALIDATOR.validate(sample)


def test_all_16_outgoing_events_match_schema() -> None:
    """Every outgoing server event passes validation with unicast/broadcast rules."""
    assert len(VALID_OUTGOING_SAMPLES) == 16
    for sample in VALID_OUTGOING_SAMPLES:
        OUTGOING_VALIDATOR.validate(sample)


@pytest.mark.parametrize(
    "invalid_incoming",
    [
        {
            "event": "auth.login",
            "payload": {"username": "ana_01", "password": "secret123", "extra": 1},
        },
        {
            "event": "room.join",
            "session_token": "tok_1",
            "room_id": "other_room",
            "payload": {},
        },
        {
            "event": "match.jail_choice",
            "session_token": "tok_1",
            "room_id": "global",
            "payload": {"choice": "EXIT_ONE_AND_MOVE"},
        },
    ],
)
def test_invalid_incoming_envelopes_fail_schema(invalid_incoming: dict) -> None:
    """Schema rejects extra fields, non-global room_id, and missing conditional fields."""
    with pytest.raises(jsonschema.ValidationError):
        INCOMING_VALIDATOR.validate(invalid_incoming)


def test_invalid_outgoing_delivery_mismatch_fails_schema() -> None:
    """Private events cannot use broadcast and shared events cannot omit room_id='global'."""
    bad_unicast = {
        "event": "server.error",
        "delivery": "broadcast",
        "timestamp_ms": 1_795_980_000_100,
        "room_id": "global",
        "payload": {"code": "INVALID_PAYLOAD", "message": "Bad"},
    }
    bad_broadcast = {
        "event": "room.state_updated",
        "delivery": "unicast",
        "timestamp_ms": 1_795_980_000_100,
        "payload": {
            "status": "WAITING",
            "locked": False,
            "host_user_id": None,
            "participants": [],
        },
    }
    with pytest.raises(jsonschema.ValidationError):
        OUTGOING_VALIDATOR.validate(bad_unicast)
    with pytest.raises(jsonschema.ValidationError):
        OUTGOING_VALIDATOR.validate(bad_broadcast)


def test_dispatcher_emits_schema_valid_server_error_on_invalid_payload() -> None:
    """Dispatcher rejects schema-invalid incoming envelopes with valid unicast server.error."""
    sent: list[tuple[str, dict[str, Any]]] = []

    class _FakeRegistry(ConnectionRegistry):
        def unicast(self, socket_id: str, payload: dict[str, Any]) -> bool:
            sent.append((socket_id, payload))
            return True

    dispatcher = EventDispatcher(_FakeRegistry())
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.select_color",
            "request_id": "req-bad",
            "session_token": "tok_1",
            "room_id": "global",
            "payload": {"color": "PURPLE"},
        },
    )

    assert len(sent) == 1
    target_sid, envelope = sent[0]
    assert target_sid == "sock-1"
    OUTGOING_VALIDATOR.validate(envelope)
    assert envelope["event"] == "server.error"
    assert envelope["delivery"] == "unicast"
    assert envelope["request_id"] == "req-bad"
    assert envelope["payload"]["code"] == "INVALID_PAYLOAD"


def test_dispatcher_logs_outgoing_envelope_error_separately_from_client_payload_errors(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Broken server outgoing envelopes log as server exceptions rather than client payload errors."""
    import logging

    sent: list[tuple[str, dict[str, Any]]] = []

    class _FakeRegistry(ConnectionRegistry):
        def unicast(self, socket_id: str, payload: dict[str, Any]) -> bool:
            sent.append((socket_id, payload))
            return True

    dispatcher = EventDispatcher(_FakeRegistry())

    def buggy_handler(
        _socket_id: str, _envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        disp.send_broadcast(
            event="room.state_updated",
            payload={"unexpected_broken_field": True},
        )

    dispatcher.register_handler("auth.login", buggy_handler, requires_auth=False)

    caplog.set_level(logging.ERROR)
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "auth.login",
            "request_id": "req-out-err",
            "payload": {"username": "ana_01", "password": "secret123"},
        },
    )

    assert len(sent) == 1
    _sid, err = sent[0]
    OUTGOING_VALIDATOR.validate(err)
    assert err["event"] == "server.error"
    assert err["request_id"] == "req-out-err"
    assert "Error interno del servidor" in err["payload"]["message"]
    assert any(
        "outgoing envelope" in rec.message.lower()
        for rec in caplog.records
        if rec.levelno >= logging.ERROR
    )
