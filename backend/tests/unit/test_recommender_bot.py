"""Unit tests for the heuristic move recommender and autonomous Bot player (T041)."""

from __future__ import annotations

import json
import time
from collections import deque
from pathlib import Path
from typing import Any

import jsonschema
import pytest

from src.ai.recommender import HeuristicRecommender
from src.domain.board_graph import BoardGraph
from src.domain.entities import GameRoom, MoveRecommendation, Participant, Token
from src.domain.enums import ErrorCode, PlayerColor, RoomStatus, TurnPhase
from src.domain.rules_engine import RulesEngine
from src.network.client_thread import ConnectionRegistry
from src.network.dispatcher import (
    EventDispatcher,
    register_us1_handlers,
    register_us2_handlers,
)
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


class _ScriptedRng:
    """Deterministic RNG stand-in returning scripted randint(1, 6) die values."""

    def __init__(self, values: list[int]) -> None:
        self._values = deque(values)

    def randint(self, low: int, high: int) -> int:
        assert low == 1 and high == 6
        if not self._values:
            raise AssertionError("Scripted RNG exhausted")
        return self._values.popleft()


class _RecordingChannel:
    """In-memory channel validating all outgoing envelopes against events.schema.json."""

    def __init__(self, validator: jsonschema.Draft202012Validator) -> None:
        self.sent: list[dict[str, Any]] = []
        self.closed = False
        self._validator = validator

    def send_json(self, payload: dict[str, Any]) -> None:
        self._validator.validate(payload)
        self.sent.append(payload)

    def close(self) -> None:
        self.closed = True


def _load_outgoing_validator() -> jsonschema.Draft202012Validator:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    return jsonschema.Draft202012Validator(
        {
            "$schema": schema["$schema"],
            "$defs": schema["$defs"],
            "$ref": "#/$defs/ServerToClientEnvelope",
        }
    )


def _steps_for_node(graph: BoardGraph, color: PlayerColor, node_id: str) -> int:
    if node_id == graph.jail_for(color):
        return -1
    if node_id == "META":
        return 71
    cur = graph.salida_for(color)
    for steps in range(72):
        if cur == node_id:
            return steps
        nxt = graph.next_node(cur, color)
        if nxt is None:
            break
        cur = nxt
    raise ValueError(f"Node {node_id!r} unreachable for color {color.value}")


def _make_token(
    graph: BoardGraph,
    token_id: int,
    color: PlayerColor,
    node_id: str | None = None,
) -> Token:
    resolved_node = node_id if node_id is not None else graph.jail_for(color)
    steps = _steps_for_node(graph, color, resolved_node)
    return Token(
        token_id=token_id,
        owner_color=color,
        node_id=resolved_node,
        steps_from_salida=steps,
        is_finished=(resolved_node == "META"),
    )


def _make_room_with_tokens(
    specs: list[tuple[str, str, PlayerColor, bool, list[str | None]]],
    *,
    pending_dice: tuple[int, int] | None = (2, 3),
    turn_phase: TurnPhase = TurnPhase.WAIT_ACTION,
    active_turn_index: int = 0,
    consecutive_pairs: int = 0,
) -> tuple[BoardGraph, GameRoom]:
    graph = BoardGraph()
    participants: list[Participant] = []
    for pid, name, color, is_bot, node_ids in specs:
        assert len(node_ids) == 4
        tokens = [_make_token(graph, idx, color, node_ids[idx]) for idx in range(4)]
        participants.append(
            Participant(
                participant_id=pid,
                display_name=name,
                is_bot=is_bot,
                color=color,
                connection_status="CONNECTED",
                tokens=tokens,
            )
        )
    turn_order = RulesEngine(graph).compute_turn_order(participants)
    room = GameRoom(
        room_id="global",
        status=RoomStatus.IN_PROGRESS,
        host_user_id=next(
            (p.participant_id for p in participants if not p.is_bot), None
        ),
        participants=participants,
        turn_order=turn_order,
        active_turn_index=active_turn_index,
        turn_phase=turn_phase,
        pending_dice=pending_dice,
        consecutive_pairs=consecutive_pairs,
        jail_attempts_left=1,
    )
    return graph, room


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


def _setup_us4_stack(
    dice_values: list[int],
    *,
    bot_delay_seconds: float = 0.0,
    use_bots: bool = True,
) -> tuple[
    EventDispatcher,
    AuthService,
    RoomService,
    MatchService,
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
    recommender = HeuristicRecommender(graph=rules_engine.graph)
    extra_kwargs: dict[str, Any] = {}
    if use_bots:
        from src.ai.bot_player import BotPlayer

        extra_kwargs["bot_player"] = BotPlayer(
            recommender=recommender, delay_seconds=bot_delay_seconds
        )
    match_service = MatchService(
        user_repo=user_repo,
        match_repo=match_repo,
        auth_service=auth_service,
        room_service=room_service,
        dispatcher=dispatcher,
        rules_engine=rules_engine,
        recommender=recommender,
        turn_timeout_seconds=60.0,
        berkeley_timeout_ms=1_500,
        **extra_kwargs,
    )
    register_us1_handlers(dispatcher, auth_service, room_service)
    register_us2_handlers(dispatcher, match_service)
    if use_bots:
        from src.network.dispatcher import register_us4_handlers

        register_us4_handlers(dispatcher, room_service)
    return dispatcher, auth_service, room_service, match_service, ch1, ch2, ch3


# ---------------------------------------------------------------------------
# HeuristicRecommender unit tests
# ---------------------------------------------------------------------------


def test_recommender_prioritizes_meta_entry_over_regular_track_move() -> None:
    """Entering META by exact count outranks ordinary advancement on the ring."""
    graph, room = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["HOME_RED_3", "TRACK_01", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_25", None, None, None]),
        ],
        pending_dice=(3, 1),
    )
    recommender = HeuristicRecommender(graph)

    rec = recommender.recommend(room, "p1")

    assert isinstance(rec, MoveRecommendation)
    assert rec.participant_id == "p1"
    assert rec.dice == (3, 1)
    assert any(step.token_id == 0 and step.to_node == "META" for step in rec.moves)
    assert rec.justification.strip() != ""
    assert "meta" in rec.justification.lower()


def test_recommender_prioritizes_capturing_rival_on_ordinary_destination() -> None:
    """Landing on a rival token on an ORDINARY node is preferred over a non-capturing move."""
    graph, room = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_01", "TRACK_18", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_06", None, None, None]),
        ],
        pending_dice=(2, 3),
    )
    recommender = HeuristicRecommender(graph)

    rec = recommender.recommend(room, "p1")

    assert rec is not None
    assert rec.action_kind == "MOVE_SUM"
    assert len(rec.moves) == 1
    assert rec.moves[0].token_id == 0
    assert rec.moves[0].from_node == "TRACK_01"
    assert rec.moves[0].to_node == "TRACK_06"
    assert rec.moves[0].steps == 5
    assert "captura" in rec.justification.lower()


def test_recommender_ignores_intermediate_rival_and_picks_actual_final_capture() -> None:
    """Intermediate pass over a rival during MOVE_SUM does not capture; final landing does."""
    # Dice (4, 1) -> sum 5:
    # - Token 0 on TRACK_01 passes over TRACK_03 without landing on it (TRACK_06 final, no capture).
    # - Token 1 on TRACK_20 lands on TRACK_25 (ORDINARY) capturing YELLOW's token at final stop.
    graph, room = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_01", "TRACK_20", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_03", "TRACK_25", None, None]),
        ],
        pending_dice=(4, 1),
    )
    recommender = HeuristicRecommender(graph)

    rec = recommender.recommend(room, "p1")

    assert rec is not None
    assert any(step.token_id == 1 and step.to_node == "TRACK_25" for step in rec.moves)


def test_recommender_prefers_entering_home_lane_over_exposed_ordinary_square() -> None:
    """Advancing into the safe colored home lane outranks moving onto an exposed ordinary square."""
    graph, room = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_62", "TRACK_18", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_40", None, None, None]),
        ],
        pending_dice=(2, 3),
    )
    recommender = HeuristicRecommender(graph)

    rec = recommender.recommend(room, "p1")

    assert rec is not None
    assert any(
        step.token_id == 0 and step.to_node.startswith("HOME_RED_")
        for step in rec.moves
    )
    assert rec.justification.strip() != ""


def test_recommender_protects_threatened_token_onto_seguro() -> None:
    """A token threatened within <= 12 steps behind prefers moving onto a SEGURO square."""
    # YELLOW token on TRACK_66 is 4 steps behind RED token 0 on TRACK_02 (<= 12 steps threat).
    # RED token 0 + 5 lands on TRACK_07 (SEGURO); RED token 1 + 5 lands on TRACK_25 (ORDINARY).
    graph, room = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_02", "TRACK_20", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_66", None, None, None]),
        ],
        pending_dice=(2, 3),
    )
    recommender = HeuristicRecommender(graph)

    rec = recommender.recommend(room, "p1")

    assert rec is not None
    assert any(step.token_id == 0 and step.to_node == "TRACK_07" for step in rec.moves)
    assert rec.justification.strip() != ""


def test_recommender_handles_jail_exit_three_in_jail_and_one_or_two_in_jail() -> None:
    """With 2-3 tokens in jail recommender picks EXIT_ALL; with 1 in jail + onboard it picks EXIT_ONE_AND_MOVE."""
    graph, room_three_jailed = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, [None, None, None, "TRACK_18"]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_45", None, None, None]),
        ],
        pending_dice=(4, 4),
    )
    recommender = HeuristicRecommender(graph)

    rec_three = recommender.recommend(room_three_jailed, "p1")

    assert rec_three is not None
    assert rec_three.action_kind == "JAIL_EXIT_ALL"
    assert len(rec_three.moves) == 3
    assert all(step.to_node == "TRACK_00" for step in rec_three.moves)

    # With 2 tokens in jail and 2 onboard, only EXIT_ALL applies under Regla #3.
    _, room_two_jailed = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, [None, None, "HOME_RED_3", "TRACK_10"]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_45", None, None, None]),
        ],
        pending_dice=(4, 4),
    )
    rec_two = recommender.recommend(room_two_jailed, "p1")
    assert rec_two is not None
    assert rec_two.action_kind == "JAIL_EXIT_ALL"
    assert len(rec_two.moves) == 2

    # With 1 token in jail and token 2 on HOME_RED_3, EXIT_ONE_AND_MOVE reaches META!
    _, room_one_jailed = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, [None, "TRACK_05", "HOME_RED_3", "TRACK_10"]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_45", None, None, None]),
        ],
        pending_dice=(4, 4),
    )
    rec_one = recommender.recommend(room_one_jailed, "p1")

    assert rec_one is not None
    assert rec_one.action_kind == "JAIL_EXIT_ONE_AND_MOVE"
    assert any(step.to_node == "TRACK_00" for step in rec_one.moves)
    assert any(step.token_id == 2 and step.to_node == "META" for step in rec_one.moves)


def test_recommender_supports_split_single_die_crown_and_no_legal_moves() -> None:
    """Supports MOVE_SPLIT, MOVE_SINGLE fallback, CROWN on 3 pairs, and None when blocked."""
    # MOVE_SPLIT: token 0 on TRACK_01 + 2 -> TRACK_03 captures YELLOW; token 1 on HOME_RED_4 + 3 -> META.
    graph, room_split = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_01", "HOME_RED_4", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_03", None, None, None]),
        ],
        pending_dice=(2, 3),
    )
    recommender = HeuristicRecommender(graph)
    rec_split = recommender.recommend(room_split, "p1")

    assert rec_split is not None
    assert rec_split.action_kind == "MOVE_SPLIT"
    assert {(s.token_id, s.to_node) for s in rec_split.moves} == {
        (0, "TRACK_03"),
        (1, "META"),
    }

    # MOVE_SINGLE: only token 0 is unfinished at HOME_RED_4 (3 steps to META), dice=(3, 5).
    _, room_single = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["HOME_RED_4", "META", "META", "META"]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_20", None, None, None]),
        ],
        pending_dice=(3, 5),
    )
    rec_single = recommender.recommend(room_single, "p1")

    assert rec_single is not None
    assert rec_single.action_kind == "MOVE_SINGLE"
    assert len(rec_single.moves) == 1
    assert rec_single.moves[0].token_id == 0
    assert rec_single.moves[0].to_node == "META"
    assert rec_single.moves[0].steps == 3

    # WAIT_CROWN_CHOICE after 3 consecutive pairs -> CROWN an unfinished token to META
    # even when RulesEngine cleared room.pending_dice to None.
    _, room_crown = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["META", "TRACK_10", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_20", None, None, None]),
        ],
        pending_dice=None,
        turn_phase=TurnPhase.WAIT_CROWN_CHOICE,
        consecutive_pairs=3,
    )
    rec_crown = recommender.recommend(room_crown, "p1", dice=(4, 4))

    assert rec_crown is not None
    assert rec_crown.action_kind == "CROWN"
    assert rec_crown.dice == (4, 4)
    assert len(rec_crown.moves) == 1
    assert rec_crown.moves[0].token_id != 0
    assert rec_crown.moves[0].to_node == "META"
    assert 0 <= rec_crown.moves[0].steps <= 12

    # No legal moves when only active token needs 2 steps and dice are (4, 6).
    _, room_blocked = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["HOME_RED_5", "META", "META", "META"]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_20", None, None, None]),
        ],
        pending_dice=(4, 6),
    )
    assert recommender.recommend(room_blocked, "p1") is None


def test_recommender_respects_seguro_immunity_and_prefers_high_progress_victim() -> None:
    """Rivals on SEGURO are never scored as captures; advanced victims outrank newly exited ones."""
    # Rival on TRACK_07 (SEGURO) is immune; rival on TRACK_25 (ORDINARY) is a real capture.
    graph, room_immune = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_02", "TRACK_20", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_07", "TRACK_25", None, None]),
        ],
        pending_dice=(2, 3),
    )
    recommender = HeuristicRecommender(graph)
    rec_immune = recommender.recommend(room_immune, "p1")

    assert rec_immune is not None
    assert any(step.token_id == 1 and step.to_node == "TRACK_25" for step in rec_immune.moves)

    # When only safe-square landing exists over a rival, justification must not claim capture.
    _, room_safe_only = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_02", "META", "META", "META"]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_07", None, None, None]),
        ],
        pending_dice=(2, 3),
    )
    rec_safe_only = recommender.recommend(room_safe_only, "p1")

    assert rec_safe_only is not None
    assert "captura" not in rec_safe_only.justification.lower()

    # Among two ORDINARY captures, prefer capturing YELLOW at TRACK_11 (62 steps) over TRACK_18 (1 step).
    _, room_victim_progress = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_06", "TRACK_13", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_11", "TRACK_18", None, None]),
        ],
        pending_dice=(2, 3),
    )
    rec_progress = recommender.recommend(room_victim_progress, "p1")

    assert rec_progress is not None
    assert any(step.token_id == 0 and step.to_node == "TRACK_11" for step in rec_progress.moves)


def test_recommender_weights_two_dice_threat_probabilities_and_ignores_home_diversion() -> None:
    """Threat penalty reflects 2-dice reach probabilities and ignores rivals that branch into HOME."""
    # Token 0 on TRACK_02 faces YELLOW at TRACK_65 (d=5, prob 15/36 with >=2 tokens).
    # Token 1 on TRACK_36 faces YELLOW at TRACK_25 (d=11, prob 2/36). Both can reach SEGURO (+5).
    graph, room_prob = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_02", "TRACK_36", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_65", "TRACK_25", None, None]),
        ],
        pending_dice=(4, 1),
    )
    recommender = HeuristicRecommender(graph)
    rec_prob = recommender.recommend(room_prob, "p1")

    assert rec_prob is not None
    assert any(step.token_id == 0 and step.to_node == "TRACK_07" for step in rec_prob.moves)

    # Token 0 (TRACK_13 -> TRACK_17 SALIDA) has higher progress than Token 1 (TRACK_03 -> TRACK_07 SEGURO),
    # but YELLOW at TRACK_10 bifurcates to HOME_YELLOW_0 at TRACK_12 and cannot hit TRACK_13,
    # whereas BLUE at TRACK_66 IS a real d=5 threat to Token 1.
    _, room_branch = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_13", "TRACK_03", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_10", None, None, None]),
            ("p3", "Mia", PlayerColor.BLUE, False, ["TRACK_66", None, None, None]),
        ],
        pending_dice=(3, 1),
    )
    rec_branch = recommender.recommend(room_branch, "p1")

    assert rec_branch is not None
    assert any(step.token_id == 1 and step.to_node == "TRACK_07" for step in rec_branch.moves)


def test_recommender_penalizes_leaving_seguro_into_threatened_ordinary_square() -> None:
    """Avoids pulling a token out of SEGURO into a threatened square when a safe move exists."""
    graph, room = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_07", "TRACK_20", None, None]),
            ("p2", "Luis", PlayerColor.YELLOW, False, ["TRACK_04", "TRACK_06", None, None]),
        ],
        pending_dice=(2, 1),
    )
    recommender = HeuristicRecommender(graph)

    rec = recommender.recommend(room, "p1")

    assert rec is not None
    assert any(step.token_id == 1 and step.to_node == "TRACK_23" for step in rec.moves)


def test_recommender_evaluates_full_four_player_board_under_20ms() -> None:
    """Heuristic evaluation stays well within the <20 ms latency budget on a full board."""
    graph, room = _make_room_with_tokens(
        [
            ("p1", "Ana", PlayerColor.RED, False, ["TRACK_02", "TRACK_15", "HOME_RED_2", None]),
            ("p2", "Luis", PlayerColor.YELLOW, True, ["TRACK_05", "TRACK_20", "TRACK_30", None]),
            ("p3", "Mia", PlayerColor.BLUE, True, ["TRACK_38", "TRACK_49", "HOME_BLUE_1", None]),
            ("p4", "Leo", PlayerColor.GREEN, False, ["TRACK_55", "TRACK_64", None, None]),
        ],
        pending_dice=(4, 5),
    )
    recommender = HeuristicRecommender(graph)

    t0 = time.perf_counter()
    rec = recommender.recommend(room, "p1")
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert rec is not None
    assert elapsed_ms < 20.0


# ---------------------------------------------------------------------------
# Bot management & autonomous execution tests
# ---------------------------------------------------------------------------


def test_room_add_and_remove_bot_enforce_host_capacity_color_and_phase() -> None:
    """Only host in WAITING can add/remove Bots, respecting 4-player cap and unique colors."""
    dispatcher, _auth, room_service, _match, ch1, ch2, _ch3 = _setup_us4_stack([6, 5])
    _u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_Host")
    _u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_Guest")

    for sock, tok in (("sock-1", tok1), ("sock-2", tok2)):
        dispatcher.dispatch(
            sock,
            {
                "event": "room.join",
                "request_id": f"join-{sock}",
                "session_token": tok,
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

    # Non-host cannot add a Bot.
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "room.add_bot",
            "request_id": "add-nonhost",
            "session_token": tok2,
            "room_id": "global",
            "payload": {},
        },
    )
    assert ch2.sent[-1]["event"] == "server.error"
    assert ch2.sent[-1]["delivery"] == "unicast"
    assert ch2.sent[-1]["payload"]["code"] == ErrorCode.FORBIDDEN_NOT_HOST.value

    # Duplicate color rejected.
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.add_bot",
            "request_id": "add-dup-color",
            "session_token": tok1,
            "room_id": "global",
            "payload": {"color": "RED"},
        },
    )
    assert ch1.sent[-1]["event"] == "server.error"
    assert ch1.sent[-1]["payload"]["code"] == ErrorCode.COLOR_TAKEN.value

    # Host adds Bot with auto-assigned color + explicit GREEN Bot (reaches 4/4).
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.add_bot",
            "request_id": "add-b1",
            "session_token": tok1,
            "room_id": "global",
            "payload": {},
        },
    )
    assert ch1.sent[-1]["event"] == "room.state_updated"
    assert ch1.sent[-1]["delivery"] == "broadcast"
    bots = [p for p in ch1.sent[-1]["payload"]["participants"] if p["is_bot"]]
    assert len(bots) == 1
    bot1_id = bots[0]["participant_id"]
    assert bots[0]["color"] in {"BLUE", "GREEN"}

    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.add_bot",
            "request_id": "add-b2",
            "session_token": tok1,
            "room_id": "global",
            "payload": {"color": "BLUE" if bots[0]["color"] == "GREEN" else "GREEN"},
        },
    )
    assert len(room_service.room.participants) == 4

    # 5th participant -> ROOM_FULL.
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.add_bot",
            "request_id": "add-overflow",
            "session_token": tok1,
            "room_id": "global",
            "payload": {},
        },
    )
    assert ch1.sent[-1]["event"] == "server.error"
    assert ch1.sent[-1]["payload"]["code"] == ErrorCode.ROOM_FULL.value

    # Non-host cannot remove a Bot.
    dispatcher.dispatch(
        "sock-2",
        {
            "event": "room.remove_bot",
            "request_id": "rem-nonhost",
            "session_token": tok2,
            "room_id": "global",
            "payload": {"participant_id": bot1_id},
        },
    )
    assert ch2.sent[-1]["event"] == "server.error"
    assert ch2.sent[-1]["payload"]["code"] == ErrorCode.FORBIDDEN_NOT_HOST.value

    # Host removes Bot cleanly.
    dispatcher.dispatch(
        "sock-1",
        {
            "event": "room.remove_bot",
            "request_id": "rem-b1",
            "session_token": tok1,
            "room_id": "global",
            "payload": {"participant_id": bot1_id},
        },
    )
    assert ch1.sent[-1]["event"] == "room.state_updated"
    remaining_ids = {p["participant_id"] for p in ch1.sent[-1]["payload"]["participants"]}
    assert bot1_id not in remaining_ids


def test_human_receives_unicast_recommendation_and_bot_plays_autonomously() -> None:
    """Human active turn emits unicast recommendation; Bot rolls initial and plays turns autonomously."""
    # Sequence:
    # - Initial roll: Ana (RED) rolls (5, 4)=9, Luis (YELLOW) rolls (2, 1)=3, Bot (BLUE) rolls (3, 3)=6 -> Ana wins!
    # - Ana's turn: rolls (6, 6) -> 4 in jail auto-exit, retains turn -> rolls (2, 3) -> moves token 0.
    # - Luis's turn: 4 in jail -> rolls 3 failed attempts (1, 2), (1, 3), (1, 4) -> passes to Bot (BLUE)!
    # - Bot's turn: autonomously rolls (4, 4) -> 4 in jail auto-exit, retains turn -> rolls (2, 1) -> moves token 0!
    dice_seq = [
        5, 4,  # Ana initial
        2, 1,  # Luis initial
        3, 3,  # Bot initial (autonomous)
        6, 6,  # Ana turn 1: auto-exit all 4
        2, 3,  # Ana turn 1: regular roll -> receives unicast recommendation
        1, 2,  # Luis jail attempt 1
        1, 3,  # Luis jail attempt 2
        1, 4,  # Luis jail attempt 3 -> passes turn to Bot
        4, 4,  # Bot turn: auto-exit all 4 (autonomous)
        2, 1,  # Bot turn: regular roll -> moves autonomously!
    ]
    dispatcher, _auth, room_service, match_service, ch1, ch2, _ch3 = _setup_us4_stack(
        dice_seq, bot_delay_seconds=0.0
    )

    try:
        _u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_U4")
        _u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_U4")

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

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.add_bot",
                "request_id": "add-bot",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"color": "BLUE"},
            },
        )
        bot_id = next(p.participant_id for p in room_service.room.participants if p.is_bot)

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "start",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        # Complete Berkeley sync for both humans.
        sync1 = next(m for m in reversed(ch1.sent) if m["event"] == "time.sync_request")
        sync2 = next(m for m in reversed(ch2.sent) if m["event"] == "time.sync_request")
        sync_id = sync1["payload"]["sync_id"]
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "time.sync_client_time",
                "request_id": "s1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"sync_id": sync_id, "client_time_ms": sync1["payload"]["server_t0_ms"]},
            },
        )
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "time.sync_client_time",
                "request_id": "s2",
                "session_token": tok2,
                "room_id": "global",
                "payload": {"sync_id": sync_id, "client_time_ms": sync2["payload"]["server_t0_ms"]},
            },
        )

        # Humans submit initial rolls; Bot must roll its initial roll autonomously.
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

        bot_init = [
            m
            for m in ch1.sent
            if m["event"] == "match.initial_roll_result"
            and m["payload"]["participant_id"] == bot_id
        ]
        assert len(bot_init) == 1

        # Ana rolls (6, 6) -> auto-exit all 4, retains turn -> rolls (2, 3) -> receives unicast recommendation.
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

        ana_recs = [m for m in ch1.sent if m["event"] == "match.move_recommendation"]
        luis_recs = [m for m in ch2.sent if m["event"] == "match.move_recommendation"]
        assert len(ana_recs) == 1
        assert ana_recs[0]["delivery"] == "unicast"
        assert ana_recs[0]["payload"]["dice"] == [2, 3]
        assert luis_recs == []

        # Ana follows the recommended move.
        suggested = ana_recs[0]["payload"]["suggested_moves"]
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {
                    "moves": [
                        {"token_id": s["token_id"], "to_node_id": s["to_node_id"]}
                        for s in suggested
                    ]
                },
            },
        )

        # Luis rolls 3 failed attempts with all 4 in jail -> passes to Bot (BLUE) -> Bot acts autonomously!
        rec_count_before_luis_and_bot = len(
            [m for m in ch1.sent + ch2.sent if m["event"] == "match.move_recommendation"]
        )
        for attempt in range(3):
            dispatcher.dispatch(
                "sock-2",
                {
                    "event": "match.roll_dice",
                    "request_id": f"r3-{attempt}",
                    "session_token": tok2,
                    "room_id": "global",
                    "payload": {},
                },
            )

        # Wait briefly if Bot runs on background thread/timer even with 0.0s delay.
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            bot_board_updates = [
                m
                for m in ch1.sent
                if m["event"] == "match.board_updated"
                and m["payload"]["actor_participant_id"] == bot_id
            ]
            if len(bot_board_updates) >= 2 and (
                room_service.room.turn_order[room_service.room.active_turn_index]
                != bot_id
            ):
                break
            time.sleep(0.01)

        bot_rolls = [
            m
            for m in ch1.sent
            if m["event"] == "match.dice_rolled"
            and m["payload"]["participant_id"] == bot_id
        ]
        bot_updates = [
            m
            for m in ch1.sent
            if m["event"] == "match.board_updated"
            and m["payload"]["actor_participant_id"] == bot_id
        ]
        assert len(bot_rolls) == 2
        assert all(m["payload"]["is_bot"] is True for m in bot_rolls)
        assert len(bot_updates) == 2
        assert all(m["payload"]["is_bot"] is True for m in bot_updates)
        assert all(m["payload"]["notice_text"].strip() != "" for m in bot_updates)

        # No recommendation is ever leaked to humans for a Bot's turn.
        rec_count_after_bot = len(
            [m for m in ch1.sent + ch2.sent if m["event"] == "match.move_recommendation"]
        )
        assert rec_count_after_bot == rec_count_before_luis_and_bot

        # Turn advances back to Ana after Bot finishes.
        assert (
            room_service.room.turn_order[room_service.room.active_turn_index]
            == _u1
        )
    finally:
        match_service.shutdown()


def test_bot_handles_three_consecutive_pairs_crown_autonomously() -> None:
    """Bot reaching 3 consecutive pairs executes CROWN autonomously and passes turn."""
    # Ana (RED) vs Bot (YELLOW):
    # - Initial: Ana (6, 5)=11, Bot (1, 1)=2 -> Ana wins.
    # - Ana rolls 3 failed jail attempts (1, 2), (1, 3), (1, 4) -> passes to Bot!
    # - Bot rolls (2, 2) -> auto-exit all 4; retains turn.
    # - Bot rolls (3, 3) -> moves token(s) 6 steps; retains turn (consecutive_pairs=2).
    # - Bot rolls (4, 4) -> 3rd consecutive pair -> WAIT_CROWN_CHOICE -> Bot crowns autonomously -> turn passes to Ana!
    dice_seq = [
        6, 5,  # Ana initial
        1, 1,  # Bot initial
        1, 2,  # Ana jail attempt 1
        1, 3,  # Ana jail attempt 2
        1, 4,  # Ana jail attempt 3 -> passes
        2, 2,  # Bot opening pair -> auto-exit all 4 (consecutive_pairs=0)
        3, 3,  # Bot pair 1 -> move
        4, 4,  # Bot pair 2 -> move
        5, 5,  # Bot pair 3 -> WAIT_CROWN_CHOICE -> autonomous CROWN (retains turn)
        1, 2,  # Bot non-pair -> moves and passes turn to Ana!
    ]
    dispatcher, _auth, room_service, match_service, ch1, _ch2, _ch3 = _setup_us4_stack(
        dice_seq, bot_delay_seconds=0.0
    )

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_Crown")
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
                "payload": {"color": "RED"},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.add_bot",
                "request_id": "ab1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"color": "YELLOW"},
            },
        )
        bot_id = next(p.participant_id for p in room_service.room.participants if p.is_bot)

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "start",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        sync1 = next(m for m in reversed(ch1.sent) if m["event"] == "time.sync_request")
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "time.sync_client_time",
                "request_id": "s1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {
                    "sync_id": sync1["payload"]["sync_id"],
                    "client_time_ms": sync1["payload"]["server_t0_ms"],
                },
            },
        )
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

        # Ana rolls 3 failed jail attempts -> passes to Bot -> Bot plays 3 pairs + CROWN autonomously.
        for attempt in range(3):
            dispatcher.dispatch(
                "sock-1",
                {
                    "event": "match.roll_dice",
                    "request_id": f"r1-{attempt}",
                    "session_token": tok1,
                    "room_id": "global",
                    "payload": {},
                },
            )

        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            crowns = [
                m
                for m in ch1.sent
                if m["event"] == "match.board_updated"
                and m["payload"]["actor_participant_id"] == bot_id
                and m["payload"]["action_kind"] == "CROWN"
            ]
            if crowns and room_service.room.turn_order[room_service.room.active_turn_index] == u1:
                break
            time.sleep(0.01)

        crowns = [
            m
            for m in ch1.sent
            if m["event"] == "match.board_updated"
            and m["payload"]["actor_participant_id"] == bot_id
            and m["payload"]["action_kind"] == "CROWN"
        ]
        assert len(crowns) == 1
        assert crowns[0]["payload"]["is_bot"] is True
        assert room_service.room.turn_order[room_service.room.active_turn_index] == u1
    finally:
        match_service.shutdown()


def test_match_service_emits_unicast_crown_recommendation_on_human_third_pair() -> None:
    """Human rolling 3 consecutive pairs receives unicast CROWN recommendation valid against schema."""
    dice_seq = [
        6, 5,  # Ana initial -> wins
        2, 1,  # Luis initial
        2, 2,  # Ana opening pair -> auto-exit all 4 (consecutive_pairs=0)
        3, 3,  # Ana pair 1 -> moves tokens
        4, 4,  # Ana pair 2 -> moves tokens
        5, 5,  # Ana pair 3 -> WAIT_CROWN_CHOICE -> unicast CROWN recommendation
    ]
    dispatcher, _auth, room_service, match_service, ch1, ch2, _ch3 = _setup_us4_stack(
        dice_seq, bot_delay_seconds=0.0, use_bots=False
    )

    try:
        _u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_H3P")
        _u2, tok2 = _register_and_login(dispatcher, ch2, "sock-2", "Luis_H3P")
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
                "request_id": "start",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        sync1 = next(m for m in reversed(ch1.sent) if m["event"] == "time.sync_request")
        sync2 = next(m for m in reversed(ch2.sent) if m["event"] == "time.sync_request")
        sync_id = sync1["payload"]["sync_id"]
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "time.sync_client_time",
                "request_id": "s1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"sync_id": sync_id, "client_time_ms": sync1["payload"]["server_t0_ms"]},
            },
        )
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "time.sync_client_time",
                "request_id": "s2",
                "session_token": tok2,
                "room_id": "global",
                "payload": {"sync_id": sync_id, "client_time_ms": sync2["payload"]["server_t0_ms"]},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.roll_initial",
                "request_id": "i1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        dispatcher.dispatch(
            "sock-2",
            {
                "event": "match.roll_initial",
                "request_id": "i2",
                "session_token": tok2,
                "room_id": "global",
                "payload": {},
            },
        )

        # Pair 1: 4 in jail -> auto-exit all 4.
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
        # Pair 1 after opening exit: regular roll -> follow recommended move.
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
        rec_pair2 = [m for m in ch1.sent if m["event"] == "match.move_recommendation"][-1]
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m2",
                "session_token": tok1,
                "room_id": "global",
                "payload": {
                    "moves": [
                        {"token_id": s["token_id"], "to_node_id": s["to_node_id"]}
                        for s in rec_pair2["payload"]["suggested_moves"]
                    ]
                },
            },
        )

        # Pair 2: regular roll -> follow recommended move.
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
        rec_pair2b = [m for m in ch1.sent if m["event"] == "match.move_recommendation"][-1]
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "match.move_token",
                "request_id": "m2b",
                "session_token": tok1,
                "room_id": "global",
                "payload": {
                    "moves": [
                        {"token_id": s["token_id"], "to_node_id": s["to_node_id"]}
                        for s in rec_pair2b["payload"]["suggested_moves"]
                    ]
                },
            },
        )

        # Pair 3: enters WAIT_CROWN_CHOICE and emits unicast CROWN recommendation only to Ana.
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

        ana_crown_recs = [
            m
            for m in ch1.sent
            if m["event"] == "match.move_recommendation"
            and m["payload"]["action_kind"] == "CROWN"
        ]
        assert len(ana_crown_recs) == 1
        assert ana_crown_recs[0]["delivery"] == "unicast"
        assert ana_crown_recs[0]["payload"]["dice"] == [5, 5]
        assert ana_crown_recs[0]["payload"]["suggested_moves"][0]["to_node_id"] == "META"
        assert [m for m in ch2.sent if m["event"] == "match.move_recommendation"] == []
    finally:
        match_service.shutdown()


def test_bot_retries_four_in_jail_up_to_three_attempts_autonomously() -> None:
    """Bot with 4 tokens in jail autonomously exhausts 3 failed attempts and passes turn."""
    dice_seq = [
        6, 5,  # Ana initial -> wins
        1, 1,  # Bot initial
        1, 2,  # Ana fail 1
        1, 3,  # Ana fail 2
        1, 4,  # Ana fail 3 -> Bot turn
        2, 3,  # Bot fail 1 (jail_attempts_left -> 2)
        3, 4,  # Bot fail 2 (jail_attempts_left -> 1)
        4, 5,  # Bot fail 3 -> passes turn back to Ana
    ]
    dispatcher, _auth, room_service, match_service, ch1, _ch2, _ch3 = _setup_us4_stack(
        dice_seq, bot_delay_seconds=0.0
    )

    try:
        u1, tok1 = _register_and_login(dispatcher, ch1, "sock-1", "Ana_Jail3")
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
                "payload": {"color": "RED"},
            },
        )
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.add_bot",
                "request_id": "ab1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {"color": "YELLOW"},
            },
        )
        bot_id = next(p.participant_id for p in room_service.room.participants if p.is_bot)

        dispatcher.dispatch(
            "sock-1",
            {
                "event": "room.start_match",
                "request_id": "start",
                "session_token": tok1,
                "room_id": "global",
                "payload": {},
            },
        )
        sync1 = next(m for m in reversed(ch1.sent) if m["event"] == "time.sync_request")
        dispatcher.dispatch(
            "sock-1",
            {
                "event": "time.sync_client_time",
                "request_id": "s1",
                "session_token": tok1,
                "room_id": "global",
                "payload": {
                    "sync_id": sync1["payload"]["sync_id"],
                    "client_time_ms": sync1["payload"]["server_t0_ms"],
                },
            },
        )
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
        for attempt in range(3):
            dispatcher.dispatch(
                "sock-1",
                {
                    "event": "match.roll_dice",
                    "request_id": f"ana-fail-{attempt}",
                    "session_token": tok1,
                    "room_id": "global",
                    "payload": {},
                },
            )

        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            bot_rolls = [
                m
                for m in ch1.sent
                if m["event"] == "match.dice_rolled"
                and m["payload"]["participant_id"] == bot_id
            ]
            if (
                len(bot_rolls) == 3
                and room_service.room.turn_order[room_service.room.active_turn_index]
                == u1
            ):
                break
            time.sleep(0.01)

        bot_rolls = [
            m
            for m in ch1.sent
            if m["event"] == "match.dice_rolled"
            and m["payload"]["participant_id"] == bot_id
        ]
        assert len(bot_rolls) == 3
        assert room_service.room.turn_order[room_service.room.active_turn_index] == u1
    finally:
        match_service.shutdown()


def test_create_server_wires_us4_bot_handlers(tmp_path: Path) -> None:
    """Composition root create_server() registers room.add_bot and room.remove_bot."""
    from src.config import ServerConfig
    from src.server import create_server

    server = create_server(
        ServerConfig(host="127.0.0.1", port=0, db_path=tmp_path / "us4.db")
    )
    try:
        assert server.dispatcher.get_handler("room.add_bot") is not None
        assert server.dispatcher.get_handler("room.remove_bot") is not None
    finally:
        server.shutdown()
