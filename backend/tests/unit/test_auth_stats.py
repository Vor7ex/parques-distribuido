"""Unit tests for US1 authentication, sessions, global room, and dispatcher wiring (T019)."""

from __future__ import annotations

import hashlib
from typing import Any

import pytest

from src.domain.enums import ErrorCode, PlayerColor, RoomStatus
from src.domain.exceptions import DomainError
from src.network.client_thread import ConnectionRegistry
from src.network.dispatcher import EventDispatcher
from src.repositories.memory_repo import MemoryUserRepository
from src.services.auth_service import AuthService


class _RecordingChannel:
    """In-memory WebSocketChannel stand-in capturing outgoing envelopes."""

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.closed = False

    def send_json(self, payload: dict[str, Any]) -> None:
        self.sent.append(payload)

    def close(self) -> None:
        self.closed = True


def _make_auth_service() -> AuthService:
    return AuthService(MemoryUserRepository())


def _make_room_service():
    from src.services.room_service import RoomService

    return RoomService()


# ---------------------------------------------------------------------------
# AuthService tests (prepares T020)
# ---------------------------------------------------------------------------


def test_register_creates_account_with_salted_pbkdf2_hash() -> None:
    """Register stores PBKDF2-HMAC-SHA256 (310k) salted hashes unique per user."""
    service = _make_auth_service()

    acc1 = service.register("Ana_01", "secret123")
    acc2 = service.register("Carlos_02", "secret123")

    assert acc1.username == "Ana_01"
    assert acc1.password_hash != "secret123"
    assert acc1.password_salt != acc2.password_salt
    assert acc1.password_hash != acc2.password_hash
    assert len(bytes.fromhex(acc1.password_salt)) == 16

    expected_hash = hashlib.pbkdf2_hmac(
        "sha256",
        b"secret123",
        bytes.fromhex(acc1.password_salt),
        310_000,
    ).hex()
    assert acc1.password_hash == expected_hash


@pytest.mark.parametrize(
    ("username", "password"),
    [
        ("ab", "secret123"),
        ("a" * 25, "secret123"),
        ("ana space", "secret123"),
        ("ana!", "secret123"),
        ("ana_01", "12345"),
        ("ana_01", "x" * 129),
    ],
)
def test_register_rejects_invalid_username_or_password(
    username: str, password: str
) -> None:
    """Invalid username format/length or password length raises INVALID_PAYLOAD."""
    service = _make_auth_service()

    with pytest.raises(DomainError) as exc_info:
        service.register(username, password)

    assert exc_info.value.code is ErrorCode.INVALID_PAYLOAD


def test_register_rejects_case_insensitive_duplicates() -> None:
    """Duplicate usernames differing only in case or outer spaces raise USERNAME_TAKEN."""
    service = _make_auth_service()
    service.register("Ana_01", "secret123")

    for candidate in ("ana_01", "ANA_01", "  Ana_01  "):
        with pytest.raises(DomainError) as exc_info:
            service.register(candidate, "other_pass")
        assert exc_info.value.code is ErrorCode.USERNAME_TAKEN


def test_login_success_creates_unique_session_and_rejects_bad_credentials() -> None:
    """Valid login yields unique ClientSession bound to socket; bad credentials fail."""
    service = _make_auth_service()
    account = service.register("Ana_01", "secret123")

    session1 = service.login("ana_01", "secret123", socket_id="sock-1")
    session2 = service.login("Ana_01", "secret123", socket_id="sock-2")

    assert session1.user_id == account.user_id
    assert session1.username == "Ana_01"
    assert session1.socket_id == "sock-1"
    assert session1.session_token != session2.session_token
    assert len(session1.session_token) >= 32
    assert session1.clock_offset_ms == 0

    with pytest.raises(DomainError) as bad_pass:
        service.login("Ana_01", "wrong_pass", socket_id="sock-3")
    assert bad_pass.value.code is ErrorCode.INVALID_CREDENTIALS

    with pytest.raises(DomainError) as missing_user:
        service.login("nobody", "secret123", socket_id="sock-3")
    assert missing_user.value.code is ErrorCode.INVALID_CREDENTIALS


def test_session_lookup_and_logout_revokes_token() -> None:
    """Active sessions validate cleanly and are rejected once logged out."""
    service = _make_auth_service()
    service.register("Ana_01", "secret123")
    session = service.login("Ana_01", "secret123", socket_id="sock-1")

    validated = service.validate_session(session.session_token, socket_id="sock-1")
    assert validated.user_id == session.user_id

    with pytest.raises(DomainError) as wrong_socket:
        service.validate_session(session.session_token, socket_id="sock-other")
    assert wrong_socket.value.code is ErrorCode.UNAUTHENTICATED

    logged_out = service.logout(session.session_token)
    assert logged_out.username == "Ana_01"

    with pytest.raises(DomainError) as after_logout:
        service.validate_session(session.session_token)
    assert after_logout.value.code is ErrorCode.UNAUTHENTICATED

    with pytest.raises(DomainError) as missing_tok:
        service.validate_session("nonexistent-token")
    assert missing_tok.value.code is ErrorCode.UNAUTHENTICATED


# ---------------------------------------------------------------------------
# RoomService tests (prepares T021)
# ---------------------------------------------------------------------------


def test_join_global_room_assigns_first_human_as_host_and_tracks_order() -> None:
    """First human joining global room becomes host; participants preserve arrival order."""
    room_service = _make_room_service()

    room = room_service.join_room("u1", "Ana_01")
    assert room.room_id == "global"
    assert room.status is RoomStatus.WAITING
    assert room.host_user_id == "u1"
    assert len(room.participants) == 1
    assert room.participants[0].participant_id == "u1"
    assert room.participants[0].color is None
    assert room.participants[0].connection_status == "CONNECTED"

    room = room_service.join_room("u2", "Carlos")
    assert room.host_user_id == "u1"
    assert [p.participant_id for p in room.participants] == ["u1", "u2"]


def test_join_rejects_duplicate_user_full_room_and_locked_room() -> None:
    """Room enforces uniqueness, max 4 capacity, and WAITING-only admission."""
    room_service = _make_room_service()
    room_service.join_room("u1", "P1")

    with pytest.raises(DomainError) as dup_err:
        room_service.join_room("u1", "P1")
    assert dup_err.value.code is ErrorCode.ALREADY_IN_ROOM

    room_service.join_room("u2", "P2")
    room_service.join_room("u3", "P3")
    room_service.join_room("u4", "P4")

    with pytest.raises(DomainError) as full_err:
        room_service.join_room("u5", "P5")
    assert full_err.value.code is ErrorCode.ROOM_FULL

    room_service.leave_room("u4")
    room_service.room.status = RoomStatus.IN_PROGRESS

    with pytest.raises(DomainError) as locked_err:
        room_service.join_room("u5", "P5")
    assert locked_err.value.code is ErrorCode.ROOM_LOCKED


def test_select_color_enforces_uniqueness_and_waiting_phase() -> None:
    """Selecting a free color succeeds, collisions raise COLOR_TAKEN, and switching frees old color."""
    room_service = _make_room_service()
    room_service.join_room("u1", "P1")
    room_service.join_room("u2", "P2")

    room = room_service.select_color("u1", PlayerColor.RED)
    assert room.participants[0].color is PlayerColor.RED

    with pytest.raises(DomainError) as taken_err:
        room_service.select_color("u2", PlayerColor.RED)
    assert taken_err.value.code is ErrorCode.COLOR_TAKEN

    room = room_service.select_color("u1", PlayerColor.BLUE)
    assert room.participants[0].color is PlayerColor.BLUE

    room = room_service.select_color("u2", PlayerColor.RED)
    assert room.participants[1].color is PlayerColor.RED

    room_service.room.status = RoomStatus.SYNCING
    with pytest.raises(DomainError) as phase_err:
        room_service.select_color("u2", PlayerColor.GREEN)
    assert phase_err.value.code is ErrorCode.INVALID_PHASE


def test_leave_room_reassigns_host_to_next_human_and_clears_empty_room() -> None:
    """Host departure reassigns host_user_id to next human (skipping bots) or None if empty."""
    from src.domain.entities import Participant

    room_service = _make_room_service()
    room_service.join_room("u1", "P1")
    room_service.room.participants.append(
        Participant(
            participant_id="bot_1",
            display_name="Bot Amarillo",
            is_bot=True,
            color=PlayerColor.YELLOW,
        )
    )
    room_service.join_room("u2", "P2")

    room = room_service.leave_room("u1")
    assert room.host_user_id == "u2"
    assert [p.participant_id for p in room.participants] == ["bot_1", "u2"]

    room = room_service.leave_room("u2")
    assert room.host_user_id is None


def test_validate_can_start_checks_host_player_count_and_colors() -> None:
    """Start preconditions enforce host role, 2..4 participants, and assigned colors."""
    room_service = _make_room_service()
    room_service.join_room("u1", "P1")

    with pytest.raises(DomainError) as few_err:
        room_service.validate_can_start("u1")
    assert few_err.value.code is ErrorCode.NOT_ENOUGH_PLAYERS

    room_service.join_room("u2", "P2")

    with pytest.raises(DomainError) as not_host_err:
        room_service.validate_can_start("u2")
    assert not_host_err.value.code is ErrorCode.FORBIDDEN_NOT_HOST

    with pytest.raises(DomainError) as color_err:
        room_service.validate_can_start("u1")
    assert color_err.value.code is ErrorCode.COLOR_REQUIRED

    room_service.select_color("u1", PlayerColor.RED)
    room_service.select_color("u2", PlayerColor.YELLOW)

    ready_room = room_service.validate_can_start("u1")
    assert ready_room.host_user_id == "u1"


# ---------------------------------------------------------------------------
# Dispatcher US1 wiring tests (prepares T022)
# ---------------------------------------------------------------------------


def test_us1_dispatcher_routes_unicast_responses_and_room_broadcast() -> None:
    """US1 events emit schema-valid unicast auth replies, room.state_updated broadcasts, and unicast errors."""
    from src.network.dispatcher import register_us1_handlers

    registry = ConnectionRegistry()
    ch1 = _RecordingChannel()
    ch2 = _RecordingChannel()
    registry.register("sock-1", ch1)
    registry.register("sock-2", ch2)

    dispatcher = EventDispatcher(registry)
    auth_service = _make_auth_service()
    room_service = _make_room_service()
    register_us1_handlers(dispatcher, auth_service, room_service)

    # 1. Register & login user 1 (unicast only to sock-1)
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "auth.register",
            "request_id": "req-1",
            "payload": {"username": "Ana_01", "password": "secret123"},
        },
    )
    assert len(ch1.sent) == 1
    assert len(ch2.sent) == 0
    assert ch1.sent[-1]["event"] == "auth.registered"
    assert ch1.sent[-1]["delivery"] == "unicast"
    assert ch1.sent[-1]["request_id"] == "req-1"

    dispatcher.dispatch(
        "sock-1",
        {
            "event": "auth.login",
            "request_id": "req-2",
            "payload": {"username": "Ana_01", "password": "secret123"},
        },
    )
    assert ch1.sent[-1]["event"] == "auth.authenticated"
    assert ch1.sent[-1]["delivery"] == "unicast"
    assert len(ch2.sent) == 0
    tok1 = ch1.sent[-1]["payload"]["session_token"]

    # 2. Register & login user 2 (unicast only to sock-2)
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "auth.register",
            "request_id": "req-3",
            "payload": {"username": "Carlos", "password": "secret123"},
        },
    )
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "auth.login",
            "request_id": "req-4",
            "payload": {"username": "Carlos", "password": "secret123"},
        },
    )
    tok2 = ch2.sent[-1]["payload"]["session_token"]

    # 3. Join global room and select color (broadcast room.state_updated)
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.join",
            "request_id": "req-5",
            "session_token": tok1,
            "room_id": "global",
            "payload": {},
        },
    )
    assert ch1.sent[-1]["event"] == "room.state_updated"
    assert ch2.sent[-1]["event"] == "room.state_updated"
    assert ch1.sent[-1]["delivery"] == "broadcast"

    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.select_color",
            "request_id": "req-6",
            "session_token": tok1,
            "room_id": "global",
            "payload": {"color": "RED"},
        },
    )
    assert ch2.sent[-1]["payload"]["participants"][0]["color"] == "RED"

    # 4. Color collision sends unicast server.error only to sock-2
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "room.join",
            "request_id": "req-7",
            "session_token": tok2,
            "room_id": "global",
            "payload": {},
        },
    )
    ch1_count_before = len(ch1.sent)
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "room.select_color",
            "request_id": "req-8",
            "session_token": tok2,
            "room_id": "global",
            "payload": {"color": "RED"},
        },
    )
    assert len(ch1.sent) == ch1_count_before
    assert ch2.sent[-1]["event"] == "server.error"
    assert ch2.sent[-1]["delivery"] == "unicast"
    assert ch2.sent[-1]["request_id"] == "req-8"
    assert ch2.sent[-1]["payload"]["code"] == "COLOR_TAKEN"

    # 5. Logout from sock-1 removes Ana_01 from WAITING room, reassigns host, and sends unicast auth.logged_out
    ch1_before_logout = len(ch1.sent)
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "auth.logout",
            "request_id": "req-9",
            "session_token": tok1,
            "payload": {},
        },
    )
    ch1_logout_msgs = ch1.sent[ch1_before_logout:]
    logged_out_msgs = [m for m in ch1_logout_msgs if m["event"] == "auth.logged_out"]
    assert len(logged_out_msgs) == 1
    assert logged_out_msgs[0]["delivery"] == "unicast"
    assert logged_out_msgs[0]["request_id"] == "req-9"
    assert ch2.sent[-1]["event"] == "room.state_updated"
    assert ch2.sent[-1]["payload"]["host_user_id"] != ""
    assert len(ch2.sent[-1]["payload"]["participants"]) == 1
    assert ch2.sent[-1]["payload"]["participants"][0]["display_name"] == "Carlos"

    # 6. Explicit room.leave on sock-2 empties room and broadcasts room.state_updated
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "room.leave",
            "request_id": "req-10",
            "session_token": tok2,
            "room_id": "global",
            "payload": {},
        },
    )
    assert ch2.sent[-1]["event"] == "room.state_updated"
    assert ch2.sent[-1]["delivery"] == "broadcast"
    assert ch2.sent[-1]["payload"]["participants"] == []
    assert ch2.sent[-1]["payload"]["host_user_id"] is None


def test_session_guard_rejects_missing_invalid_and_mismatched_socket_tokens() -> None:
    """Centralized Session Guard enforces active session & socket_id match for protected events."""
    from src.network.dispatcher import register_us1_handlers

    registry = ConnectionRegistry()
    ch1 = _RecordingChannel()
    ch2 = _RecordingChannel()
    registry.register("sock-1", ch1)
    registry.register("sock-2", ch2)

    auth_service = _make_auth_service()
    room_service = _make_room_service()
    dispatcher = EventDispatcher(registry, auth_service=auth_service)
    register_us1_handlers(dispatcher, auth_service, room_service)

    protected_calls: list[str] = []

    def handle_roll_dice(
        socket_id: str, _envelope: dict[str, Any], _disp: EventDispatcher
    ) -> None:
        protected_calls.append(socket_id)

    dispatcher.register_handler("match.roll_dice", handle_roll_dice)

    # 1. Public events (auth.register, auth.login) succeed without session_token
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "auth.register",
            "request_id": "req-pub-reg",
            "payload": {"username": "Ana_01", "password": "secret123"},
        },
    )
    assert ch1.sent[-1]["event"] == "auth.registered"

    dispatcher.dispatch(
        "sock-1",
        {
            "event": "auth.login",
            "request_id": "req-pub-log",
            "payload": {"username": "Ana_01", "password": "secret123"},
        },
    )
    assert ch1.sent[-1]["event"] == "auth.authenticated"
    tok1 = ch1.sent[-1]["payload"]["session_token"]

    # 2. Protected events fail with unicast UNAUTHENTICATED when token is missing/empty/invalid
    protected_templates: list[dict[str, Any]] = [
        {"event": "room.join", "room_id": "global", "payload": {}},
        {"event": "auth.logout", "payload": {}},
        {
            "event": "time.sync_client_time",
            "room_id": "global",
            "payload": {"sync_id": "s1", "client_time_ms": 1_795_980_000_050},
        },
        {"event": "stats.query", "payload": {}},
        {"event": "match.roll_dice", "room_id": "global", "payload": {}},
    ]

    for template in protected_templates:
        event_name = template["event"]
        variants: list[tuple[str, dict[str, Any]]] = [
            (f"req-no-tok-{event_name}", {**template}),
            (f"req-null-tok-{event_name}", {**template, "session_token": None}),
            (f"req-empty-tok-{event_name}", {**template, "session_token": ""}),
            (f"req-bad-tok-{event_name}", {**template, "session_token": "bogus_token"}),
        ]
        for req_id, env in variants:
            dispatcher.dispatch("sock-2", {"request_id": req_id, **env})
            err = ch2.sent[-1]
            assert err["event"] == "server.error"
            assert err["delivery"] == "unicast"
            assert err["request_id"] == req_id
            assert err["payload"]["code"] == "UNAUTHENTICATED"
            assert err["payload"]["related_event"] == event_name

    assert protected_calls == []
    assert room_service.room.participants == []

    # 3. Valid token belonging to sock-1 is rejected when replayed from sock-2 across protected events
    ch1_count = len(ch1.sent)
    for idx, template in enumerate(protected_templates):
        req_id = f"req-hijack-{idx}"
        dispatcher.dispatch(
            "sock-2",
            {"request_id": req_id, "session_token": tok1, **template},
        )
        assert ch2.sent[-1]["event"] == "server.error"
        assert ch2.sent[-1]["delivery"] == "unicast"
        assert ch2.sent[-1]["request_id"] == req_id
        assert ch2.sent[-1]["payload"]["code"] == "UNAUTHENTICATED"
        assert ch2.sent[-1]["payload"]["related_event"] == template["event"]
    assert len(ch1.sent) == ch1_count
    assert protected_calls == []
    assert room_service.room.participants == []

    # 4. Positive case: sock-1 with its own valid tok1 CAN invoke match.roll_dice
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "match.roll_dice",
            "request_id": "req-ok-roll",
            "session_token": tok1,
            "room_id": "global",
            "payload": {},
        },
    )
    assert protected_calls == ["sock-1"]

    # 5. After auth.logout, reusing tok1 on sock-1 is rejected with UNAUTHENTICATED across all protected events
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "auth.logout",
            "request_id": "req-logout-1",
            "session_token": tok1,
            "payload": {},
        },
    )
    assert ch1.sent[-1]["event"] == "auth.logged_out"
    assert ch1.sent[-1]["delivery"] == "unicast"

    for idx, template in enumerate(protected_templates):
        req_id = f"req-revoked-{idx}"
        dispatcher.dispatch(
            "sock-1",
            {"request_id": req_id, "session_token": tok1, **template},
        )
        err = ch1.sent[-1]
        assert err["event"] == "server.error"
        assert err["delivery"] == "unicast"
        assert err["request_id"] == req_id
        assert err["payload"]["code"] == "UNAUTHENTICATED"
        assert err["payload"]["related_event"] == template["event"]

    assert protected_calls == ["sock-1"]


def test_session_guard_avoids_redundant_validate_session_in_room_handlers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Room handlers consume guard-validated session without calling validate_session again."""
    from src.network.dispatcher import register_us1_handlers

    registry = ConnectionRegistry()
    ch1 = _RecordingChannel()
    registry.register("sock-1", ch1)

    auth_service = _make_auth_service()
    room_service = _make_room_service()
    dispatcher = EventDispatcher(registry, auth_service=auth_service)
    register_us1_handlers(dispatcher, auth_service, room_service)

    auth_service.register("Ana_01", "secret123")
    session = auth_service.login("Ana_01", "secret123", socket_id="sock-1")

    validate_calls = 0
    original_validate = auth_service.validate_session

    def spy_validate(
        session_token: str | None, *, socket_id: str | None = None
    ):
        nonlocal validate_calls
        validate_calls += 1
        return original_validate(session_token, socket_id=socket_id)

    monkeypatch.setattr(auth_service, "validate_session", spy_validate)

    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.join",
            "request_id": "r1",
            "session_token": session.session_token,
            "room_id": "global",
            "payload": {},
        },
    )
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.select_color",
            "request_id": "r2",
            "session_token": session.session_token,
            "room_id": "global",
            "payload": {"color": "RED"},
        },
    )
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.leave",
            "request_id": "r3",
            "session_token": session.session_token,
            "room_id": "global",
            "payload": {},
        },
    )

    assert validate_calls == 3
