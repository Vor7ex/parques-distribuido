"""Unit tests for the deterministic Parqués rules engine (T027)."""

from __future__ import annotations

from collections import deque

import pytest

from src.domain.board_graph import BoardGraph
from src.domain.entities import GameRoom, Participant, Token
from src.domain.enums import ErrorCode, PlayerColor, RoomStatus, TurnPhase
from src.domain.exceptions import DomainError
from src.domain.rules_engine import RulesEngine


class _ScriptedRng:
    """Deterministic RNG stand-in returning scripted randint(1, 6) die values."""

    def __init__(self, values: list[int]) -> None:
        self._values = deque(values)

    def randint(self, low: int, high: int) -> int:
        assert low == 1 and high == 6
        if not self._values:
            raise AssertionError("Scripted RNG exhausted")
        return self._values.popleft()


def _make_room(
    colors: list[tuple[str, str, PlayerColor]],
    *,
    status: RoomStatus = RoomStatus.IN_PROGRESS,
    turn_phase: TurnPhase = TurnPhase.WAIT_ROLL,
) -> GameRoom:
    graph = BoardGraph()
    participants = [
        Participant(
            participant_id=pid,
            display_name=name,
            is_bot=False,
            color=color,
            connection_status="CONNECTED",
            tokens=[
                Token(
                    token_id=tid,
                    owner_color=color,
                    node_id=graph.jail_for(color),
                    steps_from_salida=-1,
                    is_finished=False,
                )
                for tid in range(4)
            ],
        )
        for pid, name, color in colors
    ]
    ordered = RulesEngine(graph).compute_turn_order(participants)
    return GameRoom(
        room_id="global",
        status=status,
        host_user_id=participants[0].participant_id,
        participants=participants,
        turn_order=ordered,
        active_turn_index=0,
        turn_phase=turn_phase,
        jail_attempts_left=3,
    )


def _get_participant(room: GameRoom, participant_id: str) -> Participant:
    return next(p for p in room.participants if p.participant_id == participant_id)


def test_turn_order_follows_rightward_color_sequence() -> None:
    """Turn order always sorts participants rightward: RED -> YELLOW -> BLUE -> GREEN."""
    engine = RulesEngine()
    participants = [
        Participant(participant_id="p_green", display_name="G", color=PlayerColor.GREEN),
        Participant(participant_id="p_red", display_name="R", color=PlayerColor.RED),
        Participant(participant_id="p_blue", display_name="B", color=PlayerColor.BLUE),
        Participant(participant_id="p_yellow", display_name="Y", color=PlayerColor.YELLOW),
    ]

    assert engine.compute_turn_order(participants) == [
        "p_red",
        "p_yellow",
        "p_blue",
        "p_green",
    ]


def test_initial_roll_handles_ties_and_rerolls_only_tied_participants() -> None:
    """Initial 2-dice roll resolves highest sum and restricts tie-break rounds to tied players."""
    rng = _ScriptedRng(
        [
            4, 5,  # p1 -> 9
            3, 6,  # p2 -> 9 (tie!)
            1, 3,  # p3 -> 4 (eliminated)
            2, 4,  # p1 tie-break -> 6
            5, 5,  # p2 tie-break -> 10 (winner!)
        ]
    )
    engine = RulesEngine(rng=rng)
    room = _make_room(
        [
            ("p1", "Ana", PlayerColor.RED),
            ("p2", "Luis", PlayerColor.YELLOW),
            ("p3", "Mia", PlayerColor.BLUE),
        ],
        status=RoomStatus.INITIAL_ROLL,
        turn_phase=TurnPhase.WAIT_INITIAL_ROLL,
    )

    r1 = engine.roll_initial(room, "p1")
    assert r1.total == 9
    assert r1.winner_participant_id is None
    assert set(r1.pending_participants) == {"p2", "p3"}

    r2 = engine.roll_initial(room, "p2")
    assert r2.total == 9
    assert r2.winner_participant_id is None

    r3 = engine.roll_initial(room, "p3")
    assert r3.total == 4
    assert r3.winner_participant_id is None
    assert r3.tie_break_round == 1
    assert set(r3.pending_participants) == {"p1", "p2"}

    # Eliminated non-tied player cannot roll in the tie-break round
    with pytest.raises(DomainError) as err_non_tied:
        engine.roll_initial(room, "p3")
    assert err_non_tied.value.code in {ErrorCode.INVALID_PHASE, ErrorCode.ILLEGAL_MOVE}

    r1_tie = engine.roll_initial(room, "p1")
    assert r1_tie.total == 6
    assert r1_tie.winner_participant_id is None

    r2_tie = engine.roll_initial(room, "p2")
    assert r2_tie.total == 10
    assert r2_tie.winner_participant_id == "p2"
    assert room.status is RoomStatus.IN_PROGRESS
    assert room.turn_order[room.active_turn_index] == "p2"
    assert room.turn_phase is TurnPhase.WAIT_ROLL
    assert room.jail_attempts_left == 3


def test_four_tokens_in_jail_three_attempts_and_auto_exit_on_pairs() -> None:
    """4 tokens in jail get 3 attempts; failing 3 passes turn, rolling pairs auto-exits all 4."""
    rng = _ScriptedRng(
        [
            1, 2,  # p1 attempt 1 -> miss (2 left)
            3, 4,  # p1 attempt 2 -> miss (1 left)
            5, 2,  # p1 attempt 3 -> miss (pass to p2)
            2, 1,  # p2 attempt 1 -> miss (2 left)
            4, 4,  # p2 attempt 2 -> pairs! all 4 auto-exit to TRACK_17
        ]
    )
    engine = RulesEngine(rng=rng)
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )

    out1 = engine.roll_dice(room, "p1")
    assert out1.jail_attempts_left == 2
    assert room.turn_order[room.active_turn_index] == "p1"
    assert room.turn_phase is TurnPhase.WAIT_ROLL

    out2 = engine.roll_dice(room, "p1")
    assert out2.jail_attempts_left == 1
    assert room.turn_order[room.active_turn_index] == "p1"

    out3 = engine.roll_dice(room, "p1")
    assert out3.jail_attempts_left == 0
    assert out3.has_legal_moves is False
    assert room.turn_order[room.active_turn_index] == "p2"
    assert room.turn_phase is TurnPhase.WAIT_ROLL
    assert room.jail_attempts_left == 3

    p2_miss = engine.roll_dice(room, "p2")
    assert p2_miss.jail_attempts_left == 2

    p2_pair = engine.roll_dice(room, "p2")
    assert p2_pair.is_pair is True
    assert p2_pair.consecutive_pairs == 0
    assert p2_pair.turn_reason == "PAIRS_RETAIN"
    assert room.turn_order[room.active_turn_index] == "p2"
    assert room.turn_phase is TurnPhase.WAIT_ROLL

    p2_tokens = _get_participant(room, "p2").tokens
    assert all(tok.node_id == "TRACK_17" for tok in p2_tokens)
    assert all(tok.steps_from_salida == 0 for tok in p2_tokens)


def test_three_tokens_in_jail_pair_permits_only_exit_all() -> None:
    """With 3 tokens in jail and 1 on-board, pairs allow only EXIT_ALL and retain turn."""
    rng = _ScriptedRng([3, 3])
    engine = RulesEngine(rng=rng)
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    p1.tokens[0].node_id = "TRACK_02"
    p1.tokens[0].steps_from_salida = 2
    room.jail_attempts_left = 1

    rolled = engine.roll_dice(room, "p1")
    assert rolled.is_pair is True
    assert rolled.turn_phase is TurnPhase.WAIT_ACTION

    with pytest.raises(DomainError) as bad_choice:
        engine.apply_jail_choice(
            room,
            "p1",
            choice="EXIT_ONE_AND_MOVE",
            move={"token_id": 0, "to_node_id": "TRACK_05"},
        )
    assert bad_choice.value.code is ErrorCode.ILLEGAL_MOVE

    outcome = engine.apply_jail_choice(room, "p1", choice="EXIT_ALL")
    assert outcome.action_kind == "JAIL_EXIT_ALL"
    assert [t.node_id for t in p1.tokens] == ["TRACK_02", "TRACK_00", "TRACK_00", "TRACK_00"]
    assert all(t.steps_from_salida == 0 for t in p1.tokens[1:])
    assert room.turn_order[room.active_turn_index] == "p1"
    assert room.turn_phase is TurnPhase.WAIT_ROLL


def test_one_or_two_tokens_in_jail_supports_exit_all_and_exit_one_and_move() -> None:
    """With 1 token in jail + onboard, pairs use EXIT_ONE_AND_MOVE (or EXIT_ALL if blocked); 2+ in jail only EXIT_ALL."""
    # Case A: 1 token in jail + onboard tokens -> EXIT_ONE_AND_MOVE captures rival on destination
    rng_a = _ScriptedRng([2, 2])
    engine_a = RulesEngine(rng=rng_a)
    room_a = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room_a, "p1")
    p2 = _get_participant(room_a, "p2")
    p1.tokens[0].node_id = "TRACK_02"
    p1.tokens[0].steps_from_salida = 2
    p1.tokens[1].node_id = "TRACK_05"
    p1.tokens[1].steps_from_salida = 5
    p1.tokens[2].node_id = "TRACK_08"
    p1.tokens[2].steps_from_salida = 8
    p2.tokens[0].node_id = "TRACK_04"
    p2.tokens[0].steps_from_salida = 55

    engine_a.roll_dice(room_a, "p1")
    outcome_a = engine_a.apply_jail_choice(
        room_a,
        "p1",
        choice="EXIT_ONE_AND_MOVE",
        move={"token_id": 0, "to_node_id": "TRACK_04"},
    )
    assert outcome_a.action_kind == "JAIL_EXIT_ONE_AND_MOVE"
    assert p1.tokens[0].node_id == "TRACK_04"
    assert p1.tokens[0].steps_from_salida == 4
    assert p1.tokens[3].node_id == "TRACK_00"
    assert p2.tokens[0].node_id == "JAIL_YELLOW"
    assert p2.tokens[0].steps_from_salida == -1
    assert len(outcome_a.captures) == 1
    assert room_a.turn_order[room_a.active_turn_index] == "p1"
    assert room_a.turn_phase is TurnPhase.WAIT_ROLL

    # Case B: 1 token in jail, on-board token cannot move d1 steps -> EXIT_ONE_AND_MOVE rejected, EXIT_ALL works
    rng_b = _ScriptedRng([5, 5])
    engine_b = RulesEngine(rng=rng_b)
    room_b = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1_b = _get_participant(room_b, "p1")
    p1_b.tokens[0].node_id = "HOME_RED_6"
    p1_b.tokens[0].steps_from_salida = 70
    p1_b.tokens[1].node_id = "META"
    p1_b.tokens[1].steps_from_salida = 71
    p1_b.tokens[1].is_finished = True
    p1_b.tokens[2].node_id = "META"
    p1_b.tokens[2].steps_from_salida = 71
    p1_b.tokens[2].is_finished = True

    engine_b.roll_dice(room_b, "p1")
    with pytest.raises(DomainError) as err_overshoot:
        engine_b.apply_jail_choice(
            room_b,
            "p1",
            choice="EXIT_ONE_AND_MOVE",
            move={"token_id": 0, "to_node_id": "META"},
        )
    assert err_overshoot.value.code is ErrorCode.ILLEGAL_MOVE

    out_all = engine_b.apply_jail_choice(room_b, "p1", choice="EXIT_ALL")
    assert out_all.action_kind == "JAIL_EXIT_ALL"
    assert p1_b.tokens[3].node_id == "TRACK_00"

    # Case C: 2 tokens in jail + 2 onboard -> only EXIT_ALL allowed
    rng_c = _ScriptedRng([2, 2])
    engine_c = RulesEngine(rng=rng_c)
    room_c = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1_c = _get_participant(room_c, "p1")
    p1_c.tokens[0].node_id = "TRACK_02"
    p1_c.tokens[0].steps_from_salida = 2
    p1_c.tokens[1].node_id = "TRACK_05"
    p1_c.tokens[1].steps_from_salida = 5
    engine_c.roll_dice(room_c, "p1")
    with pytest.raises(DomainError) as err_two:
        engine_c.apply_jail_choice(
            room_c,
            "p1",
            choice="EXIT_ONE_AND_MOVE",
            move={"token_id": 0, "to_node_id": "TRACK_04"},
        )
    assert err_two.value.code is ErrorCode.ILLEGAL_MOVE
    out_two = engine_c.apply_jail_choice(room_c, "p1", choice="EXIT_ALL")
    assert out_two.action_kind == "JAIL_EXIT_ALL"
    assert p1_c.tokens[2].node_id == "TRACK_00"
    assert p1_c.tokens[3].node_id == "TRACK_00"


def test_regular_move_sum_split_and_single_die_fallback() -> None:
    """Engine supports MOVE_SUM and MOVE_SPLIT; MOVE_SINGLE is allowed only when full 2-dice moves fail."""
    # 1. MOVE_SUM vs invalid partial MOVE_SINGLE when full move is legal
    engine_sum = RulesEngine(rng=_ScriptedRng([4, 3]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    p1.tokens[0].node_id = "TRACK_00"
    p1.tokens[0].steps_from_salida = 0
    p1.tokens[1].node_id = "TRACK_01"
    p1.tokens[1].steps_from_salida = 1

    engine_sum.roll_dice(room, "p1")

    with pytest.raises(DomainError) as err_partial:
        engine_sum.apply_move_token(
            room, "p1", [{"token_id": 0, "to_node_id": "TRACK_04"}]
        )
    assert err_partial.value.code is ErrorCode.ILLEGAL_MOVE

    with pytest.raises(DomainError) as err_same_token_split:
        engine_sum.apply_move_token(
            room,
            "p1",
            [
                {"token_id": 0, "to_node_id": "TRACK_04"},
                {"token_id": 0, "to_node_id": "TRACK_03"},
            ],
        )
    assert err_same_token_split.value.code is ErrorCode.ILLEGAL_MOVE

    sum_out = engine_sum.apply_move_token(
        room, "p1", [{"token_id": 0, "to_node_id": "TRACK_07"}]
    )
    assert sum_out.action_kind == "MOVE_SUM"
    assert p1.tokens[0].node_id == "TRACK_07"
    assert p1.tokens[0].steps_from_salida == 7
    assert room.turn_order[room.active_turn_index] == "p2"

    # 2. MOVE_SPLIT across 2 distinct tokens
    engine_split = RulesEngine(rng=_ScriptedRng([2, 5]))
    room_split = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1_s = _get_participant(room_split, "p1")
    p1_s.tokens[0].node_id = "TRACK_00"
    p1_s.tokens[0].steps_from_salida = 0
    p1_s.tokens[1].node_id = "TRACK_10"
    p1_s.tokens[1].steps_from_salida = 10

    engine_split.roll_dice(room_split, "p1")
    split_out = engine_split.apply_move_token(
        room_split,
        "p1",
        [
            {"token_id": 0, "to_node_id": "TRACK_05"},
            {"token_id": 1, "to_node_id": "TRACK_12"},
        ],
    )
    assert split_out.action_kind == "MOVE_SPLIT"
    assert p1_s.tokens[0].node_id == "TRACK_05"
    assert p1_s.tokens[1].node_id == "TRACK_12"

    # 3. MOVE_SINGLE fallback when only 1 die fits exact entry to META
    engine_single = RulesEngine(rng=_ScriptedRng([3, 5]))
    room_single = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1_single = _get_participant(room_single, "p1")
    for tid in range(3):
        p1_single.tokens[tid].node_id = "META"
        p1_single.tokens[tid].steps_from_salida = 71
        p1_single.tokens[tid].is_finished = True
    p1_single.tokens[3].node_id = "HOME_RED_4"
    p1_single.tokens[3].steps_from_salida = 68

    rolled_single = engine_single.roll_dice(room_single, "p1")
    assert rolled_single.has_legal_moves is True
    single_out = engine_single.apply_move_token(
        room_single, "p1", [{"token_id": 3, "to_node_id": "META"}]
    )
    assert single_out.action_kind == "MOVE_SINGLE"
    assert p1_single.tokens[3].is_finished is True
    assert single_out.winner_participant_id == "p1"
    assert room_single.status is RoomStatus.FINISHED

    # 4. Zero legal moves passes turn automatically
    engine_none = RulesEngine(rng=_ScriptedRng([4, 5]))
    room_none = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1_none = _get_participant(room_none, "p1")
    p1_none.tokens[0].node_id = "HOME_RED_6"
    p1_none.tokens[0].steps_from_salida = 70
    rolled_none = engine_none.roll_dice(room_none, "p1")
    assert rolled_none.has_legal_moves is False
    assert room_none.turn_order[room_none.active_turn_index] == "p2"


def test_capture_occurs_only_at_final_destination_never_on_intermediate_step() -> None:
    """Summing 2 dice passes over rival tokens on ordinary cells without capturing them."""
    engine = RulesEngine(rng=_ScriptedRng([3, 2]))
    room = _make_room(
        [
            ("p1", "Ana", PlayerColor.RED),
            ("p2", "Luis", PlayerColor.YELLOW),
            ("p3", "Mia", PlayerColor.BLUE),
        ]
    )
    p1 = _get_participant(room, "p1")
    p2 = _get_participant(room, "p2")
    p3 = _get_participant(room, "p3")

    p1.tokens[0].node_id = "TRACK_01"
    p1.tokens[0].steps_from_salida = 1
    p2.tokens[0].node_id = "TRACK_04"  # intermediate node after +3
    p2.tokens[0].steps_from_salida = 55
    p3.tokens[0].node_id = "TRACK_06"  # final destination after +5
    p3.tokens[0].steps_from_salida = 40

    engine.roll_dice(room, "p1")
    outcome = engine.apply_move_token(
        room, "p1", [{"token_id": 0, "to_node_id": "TRACK_06"}]
    )

    assert p2.tokens[0].node_id == "TRACK_04"
    assert p3.tokens[0].node_id == "JAIL_BLUE"
    assert p3.tokens[0].steps_from_salida == -1
    assert len(outcome.captures) == 1
    assert outcome.captures[0]["victim_participant_id"] == "p3"


def test_immune_zones_and_same_color_tokens_never_capture() -> None:
    """SALIDA, SEGURO, HOME_LANE, META, and friendly tokens are immune to capture."""
    engine = RulesEngine(rng=_ScriptedRng([2, 3, 2, 3, 1, 2]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    p2 = _get_participant(room, "p2")

    # Land on lateral SEGURO (TRACK_07) occupied by rival
    p1.tokens[0].node_id = "TRACK_02"
    p1.tokens[0].steps_from_salida = 2
    p1.tokens[1].node_id = "TRACK_09"
    p1.tokens[1].steps_from_salida = 9
    p2.tokens[0].node_id = "TRACK_07"
    p2.tokens[0].steps_from_salida = 58
    p2.tokens[1].node_id = "TRACK_17"  # Yellow SALIDA
    p2.tokens[1].steps_from_salida = 0
    p2.tokens[2].node_id = "TRACK_14"
    p2.tokens[2].steps_from_salida = 65

    engine.roll_dice(room, "p1")
    out_seguro = engine.apply_move_token(
        room, "p1", [{"token_id": 0, "to_node_id": "TRACK_07"}]
    )
    assert out_seguro.captures == []
    assert p2.tokens[0].node_id == "TRACK_07"

    # p2 moves harmlessly on TRACK_14 -> TRACK_19
    engine.roll_dice(room, "p2")
    engine.apply_move_token(room, "p2", [{"token_id": 2, "to_node_id": "TRACK_19"}])

    # p1 lands on rival's SALIDA (TRACK_17) without capturing
    p1.tokens[1].node_id = "TRACK_14"
    p1.tokens[1].steps_from_salida = 14
    engine.roll_dice(room, "p1")
    out_salida = engine.apply_move_token(
        room, "p1", [{"token_id": 1, "to_node_id": "TRACK_17"}]
    )
    assert out_salida.captures == []
    assert p1.tokens[1].node_id == "TRACK_17"
    assert p2.tokens[1].node_id == "TRACK_17"


def test_three_consecutive_pairs_triggers_crowning_and_retains_turn() -> None:
    """3 consecutive pairs open WAIT_CROWN_CHOICE; crowning moves token to META, resets streak, and retains turn."""
    rng = _ScriptedRng([1, 1, 2, 2, 3, 3])
    engine = RulesEngine(rng=rng)
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    p1.tokens[0].node_id = "META"
    p1.tokens[0].steps_from_salida = 71
    p1.tokens[0].is_finished = True
    p1.tokens[1].node_id = "TRACK_00"
    p1.tokens[1].steps_from_salida = 0

    # Pair 1: [1, 1]
    r1 = engine.roll_dice(room, "p1")
    assert r1.consecutive_pairs == 1
    engine.apply_move_token(room, "p1", [{"token_id": 1, "to_node_id": "TRACK_02"}])
    assert room.turn_phase is TurnPhase.WAIT_ROLL
    assert room.turn_order[room.active_turn_index] == "p1"

    # Pair 2: [2, 2]
    r2 = engine.roll_dice(room, "p1")
    assert r2.consecutive_pairs == 2
    engine.apply_move_token(room, "p1", [{"token_id": 1, "to_node_id": "TRACK_06"}])
    assert room.turn_phase is TurnPhase.WAIT_ROLL

    # Pair 3: [3, 3] -> immediate WAIT_CROWN_CHOICE
    r3 = engine.roll_dice(room, "p1")
    assert r3.consecutive_pairs == 3
    assert r3.turn_phase is TurnPhase.WAIT_CROWN_CHOICE
    assert room.turn_phase is TurnPhase.WAIT_CROWN_CHOICE

    # Cannot crown an already finished token
    with pytest.raises(DomainError) as err_finished:
        engine.apply_crown_token(room, "p1", token_id=0)
    assert err_finished.value.code is ErrorCode.ILLEGAL_MOVE

    crowned = engine.apply_crown_token(room, "p1", token_id=1)
    assert crowned.action_kind == "CROWN"
    assert crowned.turn_retained is True
    assert crowned.turn_reason == "PAIRS_RETAIN"
    assert p1.tokens[1].node_id == "META"
    assert p1.tokens[1].steps_from_salida == 71
    assert p1.tokens[1].is_finished is True
    assert room.consecutive_pairs == 0
    assert room.turn_order[room.active_turn_index] == "p1"
    assert room.turn_phase is TurnPhase.WAIT_ROLL


def test_out_of_turn_and_wrong_phase_actions_raise_domain_errors() -> None:
    """RulesEngine rejects non-active players with NOT_YOUR_TURN and wrong phase with INVALID_PHASE."""
    engine = RulesEngine(rng=_ScriptedRng([2, 3]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )

    with pytest.raises(DomainError) as not_turn:
        engine.roll_dice(room, "p2")
    assert not_turn.value.code is ErrorCode.NOT_YOUR_TURN

    with pytest.raises(DomainError) as wrong_phase:
        engine.apply_move_token(room, "p1", [{"token_id": 0, "to_node_id": "TRACK_05"}])
    assert wrong_phase.value.code is ErrorCode.INVALID_PHASE


def test_jail_exit_captures_rivals_on_own_salida() -> None:
    """Exiting jail with pairs captures all rival tokens sitting on the actor's SALIDA."""
    engine = RulesEngine(rng=_ScriptedRng([4, 4, 2, 2]))
    room = _make_room(
        [
            ("p1", "Ana", PlayerColor.RED),
            ("p2", "Luis", PlayerColor.YELLOW),
            ("p3", "Mia", PlayerColor.BLUE),
        ]
    )
    p1 = _get_participant(room, "p1")
    p2 = _get_participant(room, "p2")
    p3 = _get_participant(room, "p3")

    # Rival tokens occupying RED's SALIDA (TRACK_00)
    p2.tokens[0].node_id = "TRACK_00"
    p2.tokens[0].steps_from_salida = 51
    p3.tokens[0].node_id = "TRACK_00"
    p3.tokens[0].steps_from_salida = 34

    # 4 in jail auto-exit captures both rivals simultaneously
    roll_auto = engine.roll_dice(room, "p1")
    assert len(roll_auto.auto_exit_captures) == 2
    assert p2.tokens[0].node_id == "JAIL_YELLOW"
    assert p3.tokens[0].node_id == "JAIL_BLUE"

    # Also test EXIT_ONE_AND_MOVE captures rival on SALIDA
    p1.tokens[3].node_id = "JAIL_RED"
    p1.tokens[3].steps_from_salida = -1
    p2.tokens[1].node_id = "TRACK_00"
    p2.tokens[1].steps_from_salida = 51
    engine.roll_dice(room, "p1")
    out_choice = engine.apply_jail_choice(
        room,
        "p1",
        choice="EXIT_ONE_AND_MOVE",
        move={"token_id": 0, "to_node_id": "TRACK_02"},
    )
    assert len(out_choice.captures) == 1
    assert p2.tokens[1].node_id == "JAIL_YELLOW"


def test_three_jail_attempts_when_all_active_tokens_in_jail_and_others_in_meta() -> None:
    """Player with 3 tokens in META and 1 in jail gets 3 jail roll attempts."""
    engine = RulesEngine(rng=_ScriptedRng([1, 2, 3, 4, 5, 6]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    for tid in range(3):
        p1.tokens[tid].node_id = "META"
        p1.tokens[tid].steps_from_salida = 71
        p1.tokens[tid].is_finished = True
    room.jail_attempts_left = 3

    out1 = engine.roll_dice(room, "p1")
    assert out1.jail_attempts_left == 2
    assert room.turn_order[room.active_turn_index] == "p1"

    out2 = engine.roll_dice(room, "p1")
    assert out2.jail_attempts_left == 1
    assert room.turn_order[room.active_turn_index] == "p1"

    out3 = engine.roll_dice(room, "p1")
    assert out3.jail_attempts_left == 0
    assert out3.has_legal_moves is False
    assert room.turn_order[room.active_turn_index] == "p2"


def test_single_die_endgame_roll_within_six_steps_of_meta() -> None:
    """With 3 tokens in META and 1 token <= 6 steps away, roll_dice uses 1 die and handles overshoot/exact META."""
    engine = RulesEngine(rng=_ScriptedRng([5, 3]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    for tid in range(3):
        p1.tokens[tid].node_id = "META"
        p1.tokens[tid].steps_from_salida = 71
        p1.tokens[tid].is_finished = True
    p1.tokens[3].node_id = "HOME_RED_4"
    p1.tokens[3].steps_from_salida = 68  # 3 steps to META

    # Roll 5 -> overshoots META -> no legal moves, turn passes to p2
    overshoot = engine.roll_dice(room, "p1")
    assert overshoot.dice == (5,)
    assert overshoot.is_pair is False
    assert overshoot.has_legal_moves is False
    assert room.turn_order[room.active_turn_index] == "p2"

    # Give turn back to p1 and roll exact 3 -> enters META and wins!
    room.active_turn_index = 0
    room.turn_phase = TurnPhase.WAIT_ROLL
    exact = engine.roll_dice(room, "p1")
    assert exact.dice == (3,)
    assert exact.has_legal_moves is True
    win = engine.apply_move_token(room, "p1", [{"token_id": 3, "to_node_id": "META"}])
    assert win.action_kind == "MOVE_SINGLE"
    assert win.winner_participant_id == "p1"


def test_rules_engine_defaults_to_secrets_system_random() -> None:
    """RulesEngine defaults its RNG to secrets.SystemRandom for centralized dice generation."""
    import secrets

    engine = RulesEngine()
    assert isinstance(engine.rng, secrets.SystemRandom)


def test_no_passage_blocking_and_multiple_captures_without_friendly_capture() -> None:
    """Tokens pass freely over occupied cells; landing on ORDINARY captures all rivals and spares allies."""
    engine = RulesEngine(rng=_ScriptedRng([3, 2]))
    room = _make_room(
        [
            ("p1", "Ana", PlayerColor.RED),
            ("p2", "Luis", PlayerColor.YELLOW),
            ("p3", "Mia", PlayerColor.BLUE),
        ]
    )
    p1 = _get_participant(room, "p1")
    p2 = _get_participant(room, "p2")
    p3 = _get_participant(room, "p3")

    # Intermediate cell TRACK_03 has 2 stacked rival tokens (no blocking!)
    p1.tokens[0].node_id = "TRACK_01"
    p1.tokens[0].steps_from_salida = 1
    p1.tokens[1].node_id = "TRACK_06"  # friendly ally on final ORDINARY cell
    p1.tokens[1].steps_from_salida = 6

    p2.tokens[0].node_id = "TRACK_03"
    p2.tokens[0].steps_from_salida = 54
    p3.tokens[0].node_id = "TRACK_03"
    p3.tokens[0].steps_from_salida = 37

    # Final destination TRACK_06 also has 2 rival tokens from p2 and p3
    p2.tokens[1].node_id = "TRACK_06"
    p2.tokens[1].steps_from_salida = 57
    p3.tokens[1].node_id = "TRACK_06"
    p3.tokens[1].steps_from_salida = 40

    engine.roll_dice(room, "p1")
    outcome = engine.apply_move_token(
        room, "p1", [{"token_id": 0, "to_node_id": "TRACK_06"}]
    )

    assert p1.tokens[0].node_id == "TRACK_06"
    assert p1.tokens[1].node_id == "TRACK_06"  # friendly token NOT captured
    assert p2.tokens[0].node_id == "TRACK_03"  # intermediate untouched
    assert p3.tokens[0].node_id == "TRACK_03"  # intermediate untouched
    assert p2.tokens[1].node_id == "JAIL_YELLOW"
    assert p3.tokens[1].node_id == "JAIL_BLUE"
    assert len(outcome.captures) == 2


def test_move_split_can_capture_on_both_final_destinations() -> None:
    """MOVE_SPLIT evaluates and triggers captures at each moved token's final destination."""
    engine = RulesEngine(rng=_ScriptedRng([2, 4]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    p2 = _get_participant(room, "p2")

    p1.tokens[0].node_id = "TRACK_01"
    p1.tokens[0].steps_from_salida = 1
    p1.tokens[1].node_id = "TRACK_10"
    p1.tokens[1].steps_from_salida = 10

    p2.tokens[0].node_id = "TRACK_03"  # TRACK_01 + 2
    p2.tokens[0].steps_from_salida = 54
    p2.tokens[1].node_id = "TRACK_14"  # TRACK_10 + 4
    p2.tokens[1].steps_from_salida = 65

    engine.roll_dice(room, "p1")
    outcome = engine.apply_move_token(
        room,
        "p1",
        [
            {"token_id": 0, "to_node_id": "TRACK_03"},
            {"token_id": 1, "to_node_id": "TRACK_14"},
        ],
    )

    assert outcome.action_kind == "MOVE_SPLIT"
    assert p2.tokens[0].node_id == "JAIL_YELLOW"
    assert p2.tokens[1].node_id == "JAIL_YELLOW"
    assert len(outcome.captures) == 2


def test_crowning_fourth_token_on_three_pairs_wins_match() -> None:
    """Crowning the 4th remaining token after 3 consecutive pairs finishes the match immediately."""
    engine = RulesEngine(rng=_ScriptedRng([1, 1, 2, 2, 3, 3]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    for tid in range(3):
        p1.tokens[tid].node_id = "META"
        p1.tokens[tid].steps_from_salida = 71
        p1.tokens[tid].is_finished = True
    p1.tokens[3].node_id = "TRACK_02"
    p1.tokens[3].steps_from_salida = 2

    engine.roll_dice(room, "p1")
    engine.apply_move_token(room, "p1", [{"token_id": 3, "to_node_id": "TRACK_04"}])
    engine.roll_dice(room, "p1")
    engine.apply_move_token(room, "p1", [{"token_id": 3, "to_node_id": "TRACK_08"}])
    r3 = engine.roll_dice(room, "p1")
    assert r3.turn_phase is TurnPhase.WAIT_CROWN_CHOICE

    crowned = engine.apply_crown_token(room, "p1", token_id=3)
    assert crowned.action_kind == "CROWN"
    assert crowned.winner_participant_id == "p1"
    assert room.status is RoomStatus.FINISHED
    assert p1.tokens[3].node_id == "META"
    assert p1.tokens[3].is_finished is True


def test_roll_dice_no_legal_moves_does_not_leak_next_player_jail_attempts() -> None:
    """When <4 tokens are in jail and roll has no legal move, outcome keeps actor's jail_attempts_left."""
    engine = RulesEngine(rng=_ScriptedRng([4, 5]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    p1 = _get_participant(room, "p1")
    p1.tokens[0].node_id = "HOME_RED_6"
    p1.tokens[0].steps_from_salida = 70
    room.jail_attempts_left = 1

    outcome = engine.roll_dice(room, "p1")

    assert outcome.has_legal_moves is False
    assert outcome.next_participant_id == "p2"
    assert outcome.turn_reason == "NO_LEGAL_MOVES"
    assert outcome.jail_attempts_left == 1
    assert room.jail_attempts_left == 3  # p2 still has all 4 tokens in jail


def test_advance_turn_without_connected_participants_is_atomic() -> None:
    """Failing to advance turn when no connected participants remain leaves room state untouched."""
    engine = RulesEngine()
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)]
    )
    room.pending_dice = (3, 4)
    room.consecutive_pairs = 2
    room.turn_phase = TurnPhase.WAIT_ACTION
    room.active_turn_index = 0
    room.jail_attempts_left = 1
    for participant in room.participants:
        participant.connection_status = "DISCONNECTED"

    with pytest.raises(DomainError) as exc_info:
        engine.advance_turn_after_disconnect(room)

    assert exc_info.value.code is ErrorCode.INVALID_PHASE
    assert room.pending_dice == (3, 4)
    assert room.consecutive_pairs == 2
    assert room.turn_phase is TurnPhase.WAIT_ACTION
    assert room.active_turn_index == 0
    assert room.jail_attempts_left == 1


def test_clear_match_state_discards_initial_roll_state() -> None:
    """clear_match_state removes cached initial-roll tie-break state for the room."""
    engine = RulesEngine(rng=_ScriptedRng([3, 3, 2, 4]))
    room = _make_room(
        [("p1", "Ana", PlayerColor.RED), ("p2", "Luis", PlayerColor.YELLOW)],
        status=RoomStatus.INITIAL_ROLL,
        turn_phase=TurnPhase.WAIT_INITIAL_ROLL,
    )
    engine.initialize_match_state(room)
    outcome = engine.roll_initial(room, "p1")
    assert outcome.winner_participant_id is None
    assert id(room) in engine._initial_states

    engine.clear_match_state(room)
    assert id(room) not in engine._initial_states
