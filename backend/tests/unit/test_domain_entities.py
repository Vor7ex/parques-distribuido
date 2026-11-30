"""Unit tests for domain entities and data-model invariants (T007)."""

import pytest

from src.domain.entities import (
    ClientSession,
    GameRoom,
    MatchParticipantRecord,
    MatchRecord,
    MoveRecommendation,
    Participant,
    PlannedStep,
    PlayerAccount,
    Token,
)
from src.domain.enums import PlayerColor, RoomStatus, TurnPhase


def test_player_account_valid_and_invariants() -> None:
    """PlayerAccount enforces username format, non-negative counts, and won <= played."""
    account = PlayerAccount(
        user_id="user-1",
        username="ana_01",
        password_hash="deadbeef",
        password_salt="cafebabe",
        created_at_ms=1_795_980_000_000,
    )
    assert account.matches_played == 0
    assert account.matches_won == 0

    with pytest.raises(ValueError):
        PlayerAccount(
            user_id="user-2",
            username="ab",
            password_hash="deadbeef",
            password_salt="cafebabe",
            created_at_ms=1_795_980_000_000,
        )

    with pytest.raises(ValueError):
        PlayerAccount(
            user_id="user-3",
            username="ana 01",
            password_hash="deadbeef",
            password_salt="cafebabe",
            created_at_ms=1_795_980_000_000,
        )

    with pytest.raises(ValueError):
        PlayerAccount(
            user_id="user-4",
            username="carlos",
            password_hash="deadbeef",
            password_salt="cafebabe",
            matches_played=2,
            matches_won=3,
            created_at_ms=1_795_980_000_000,
        )

    with pytest.raises(ValueError):
        PlayerAccount(
            user_id="user-5",
            username="carlos",
            password_hash="deadbeef",
            password_salt="cafebabe",
            matches_played=-1,
            created_at_ms=1_795_980_000_000,
        )


def test_client_session_defaults_and_required_fields() -> None:
    """ClientSession defaults clock_offset_ms to 0 and rejects blank identifiers."""
    session = ClientSession(
        session_token="tok_abc123",
        user_id="user-1",
        username="ana_01",
        socket_id="sock-1",
        last_seen_ms=1_795_980_000_000,
    )
    assert session.clock_offset_ms == 0

    for bad_kwargs in (
        {"session_token": ""},
        {"user_id": "  "},
        {"username": ""},
        {"socket_id": ""},
    ):
        params = {
            "session_token": "tok_abc123",
            "user_id": "user-1",
            "username": "ana_01",
            "socket_id": "sock-1",
            "last_seen_ms": 1_795_980_000_000,
            **bad_kwargs,
        }
        with pytest.raises(ValueError):
            ClientSession(**params)


def test_token_lifecycle_and_meta_consistency() -> None:
    """Token validates token_id, steps_from_salida range, and META consistency."""
    jail_token = Token(
        token_id=0,
        owner_color=PlayerColor.RED,
        node_id="JAIL_RED",
        steps_from_salida=-1,
        is_finished=False,
    )
    board_token = Token(
        token_id=1,
        owner_color=PlayerColor.RED,
        node_id="TRACK_00",
        steps_from_salida=0,
        is_finished=False,
    )
    meta_token = Token(
        token_id=2,
        owner_color=PlayerColor.RED,
        node_id="META",
        steps_from_salida=71,
        is_finished=True,
    )
    assert jail_token.steps_from_salida == -1
    assert not board_token.is_finished
    assert meta_token.is_finished

    with pytest.raises(ValueError):
        Token(
            token_id=4,
            owner_color=PlayerColor.RED,
            node_id="JAIL_RED",
            steps_from_salida=-1,
            is_finished=False,
        )

    with pytest.raises(ValueError):
        Token(
            token_id=0,
            owner_color=PlayerColor.RED,
            node_id="TRACK_00",
            steps_from_salida=72,
            is_finished=False,
        )

    with pytest.raises(ValueError):
        Token(
            token_id=0,
            owner_color=PlayerColor.RED,
            node_id="META",
            steps_from_salida=71,
            is_finished=False,
        )

    with pytest.raises(ValueError):
        Token(
            token_id=0,
            owner_color=PlayerColor.RED,
            node_id="HOME_RED_6",
            steps_from_salida=70,
            is_finished=True,
        )


def test_participant_and_game_room_constraints() -> None:
    """GameRoom enforces singleton 'global', max 4 participants, unique colors, and bounds."""
    p1 = Participant(
        participant_id="u1",
        display_name="ana",
        is_bot=False,
        color=PlayerColor.RED,
        connection_status="CONNECTED",
    )
    p2 = Participant(
        participant_id="bot_yellow",
        display_name="Bot Amarillo",
        is_bot=True,
        color=PlayerColor.YELLOW,
        connection_status="CONNECTED",
    )

    room = GameRoom(host_user_id="u1", participants=[p1, p2])
    assert room.room_id == "global"
    assert room.status is RoomStatus.WAITING
    assert room.turn_phase is TurnPhase.WAIT_INITIAL_ROLL
    assert room.consecutive_pairs == 0
    assert room.jail_attempts_left == 0

    with pytest.raises(ValueError):
        GameRoom(room_id="other")

    with pytest.raises(ValueError):
        dup = Participant(
            participant_id="u2",
            display_name="luis",
            is_bot=False,
            color=PlayerColor.RED,
            connection_status="CONNECTED",
        )
        GameRoom(participants=[p1, dup])

    with pytest.raises(ValueError):
        too_many = [
            Participant("u1", "a", False, PlayerColor.RED, "CONNECTED"),
            Participant("u2", "b", False, PlayerColor.YELLOW, "CONNECTED"),
            Participant("u3", "c", False, PlayerColor.BLUE, "CONNECTED"),
            Participant("u4", "d", False, PlayerColor.GREEN, "CONNECTED"),
            Participant("u5", "e", False, None, "CONNECTED"),
        ]
        GameRoom(participants=too_many)

    with pytest.raises(ValueError):
        GameRoom(pending_dice=(0, 6))

    with pytest.raises(ValueError):
        GameRoom(consecutive_pairs=4)

    with pytest.raises(ValueError):
        GameRoom(jail_attempts_left=4)


def test_move_recommendation_structure_and_validation() -> None:
    """MoveRecommendation stores tactical move plan and validates dice, action, and text."""
    step = PlannedStep(
        token_id=0,
        from_node="TRACK_03",
        to_node="TRACK_09",
        steps=6,
    )
    rec = MoveRecommendation(
        recommendation_id="rec-1",
        participant_id="u1",
        dice=(4, 2),
        action_kind="MOVE_SUM",
        moves=[step],
        justification="Captura la ficha rival en TRACK_09 y avanza 6 casillas.",
        score=120.5,
    )
    assert rec.action_kind == "MOVE_SUM"
    assert rec.moves[0].to_node == "TRACK_09"

    with pytest.raises(ValueError):
        MoveRecommendation(
            recommendation_id="rec-2",
            participant_id="u1",
            dice=(7, 2),
            action_kind="MOVE_SUM",
            moves=[step],
            justification="Texto válido.",
            score=10.0,
        )

    with pytest.raises(ValueError):
        MoveRecommendation(
            recommendation_id="rec-3",
            participant_id="u1",
            dice=(4, 2),
            action_kind="INVALID_ACTION",
            moves=[step],
            justification="Texto válido.",
            score=10.0,
        )

    with pytest.raises(ValueError):
        MoveRecommendation(
            recommendation_id="rec-4",
            participant_id="u1",
            dice=(4, 2),
            action_kind="MOVE_SUM",
            moves=[step],
            justification="   ",
            score=10.0,
        )


def test_match_record_and_participant_record_validation() -> None:
    """MatchRecord and MatchParticipantRecord enforce temporal order and outcome bounds."""
    record = MatchRecord(
        match_id="m-1",
        started_at_ms=1_000,
        ended_at_ms=5_000,
        winner_user_id=None,
        winner_name="Bot Amarillo",
        winner_color=PlayerColor.YELLOW,
        finish_reason="FOUR_TOKENS_META",
    )
    participant_rec = MatchParticipantRecord(
        match_id="m-1",
        user_id=None,
        display_name="Bot Amarillo",
        color=PlayerColor.YELLOW,
        is_bot=True,
        tokens_in_meta=4,
        captures_made=2,
        final_status="WON",
    )
    assert record.winner_user_id is None
    assert participant_rec.final_status == "WON"

    with pytest.raises(ValueError):
        MatchRecord(
            match_id="m-2",
            started_at_ms=5_000,
            ended_at_ms=4_000,
            winner_user_id="u1",
            winner_name="ana",
            winner_color=PlayerColor.RED,
            finish_reason="FOUR_TOKENS_META",
        )

    with pytest.raises(ValueError):
        MatchRecord(
            match_id="m-3",
            started_at_ms=1_000,
            ended_at_ms=2_000,
            winner_user_id="u1",
            winner_name="ana",
            winner_color=PlayerColor.RED,
            finish_reason="UNKNOWN_REASON",
        )

    with pytest.raises(ValueError):
        MatchParticipantRecord(
            match_id="m-1",
            user_id="u1",
            display_name="ana",
            color=PlayerColor.RED,
            is_bot=False,
            tokens_in_meta=5,
            captures_made=0,
            final_status="LOST",
        )

    with pytest.raises(ValueError):
        MatchParticipantRecord(
            match_id="m-1",
            user_id="u1",
            display_name="ana",
            color=PlayerColor.RED,
            is_bot=False,
            tokens_in_meta=1,
            captures_made=-1,
            final_status="LOST",
        )

    with pytest.raises(ValueError):
        MatchParticipantRecord(
            match_id="m-1",
            user_id="u1",
            display_name="ana",
            color=PlayerColor.RED,
            is_bot=False,
            tokens_in_meta=1,
            captures_made=0,
            final_status="INVALID_STATUS",
        )
