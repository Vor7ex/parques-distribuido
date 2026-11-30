"""Deterministic Parqués rules engine with centralized CSPRNG (T032)."""

from __future__ import annotations

import secrets
from dataclasses import dataclass, field
from typing import Any, Protocol

from src.domain.board_graph import BoardGraph
from src.domain.entities import GameRoom, Participant, Token
from src.domain.enums import ErrorCode, PlayerColor, RoomStatus, TurnPhase
from src.domain.exceptions import DomainError

_COLOR_TURN_ORDER: dict[PlayerColor, int] = {
    PlayerColor.RED: 0,
    PlayerColor.YELLOW: 1,
    PlayerColor.BLUE: 2,
    PlayerColor.GREEN: 3,
}


class DiceRng(Protocol):
    """Minimal RNG interface compatible with secrets.SystemRandom."""

    def randint(self, a: int, b: int) -> int: ...


@dataclass(slots=True)
class _InitialRollState:
    tie_break_round: int = 0
    eligible_ids: list[str] = field(default_factory=list)
    round_rolls: dict[str, int] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class InitialRollOutcome:
    """Result of one participant's initial 2-dice roll or tie-break roll."""

    participant_id: str
    display_name: str
    dice: tuple[int, int]
    total: int
    tie_break_round: int
    pending_participants: list[str]
    winner_participant_id: str | None


@dataclass(frozen=True, slots=True)
class DiceRollOutcome:
    """Result of rolling 2 dice during an active IN_PROGRESS turn."""

    participant_id: str
    is_bot: bool
    dice: tuple[int, int]
    is_pair: bool
    consecutive_pairs: int
    jail_attempts_left: int
    has_legal_moves: bool
    turn_phase: TurnPhase
    auto_exited_tokens: list[dict[str, Any]] = field(default_factory=list)
    next_participant_id: str | None = None
    turn_reason: str | None = None


@dataclass(frozen=True, slots=True)
class MoveOutcome:
    """Result of executing a jail choice, token movement, or 3-pairs crown."""

    actor_participant_id: str
    is_bot: bool
    action_kind: str
    moved_tokens: list[dict[str, Any]]
    captures: list[dict[str, Any]]
    turn_retained: bool
    next_participant_id: str | None
    turn_reason: str
    winner_participant_id: str | None


class RulesEngine:
    """Authoritative, deterministic Parqués rules validator and state transition engine."""

    def __init__(
        self,
        graph: BoardGraph | None = None,
        rng: DiceRng | None = None,
    ) -> None:
        self.graph = graph if graph is not None else BoardGraph()
        self.rng: DiceRng = rng if rng is not None else secrets.SystemRandom()
        self._initial_states: dict[int, _InitialRollState] = {}

    def compute_turn_order(self, participants: list[Participant]) -> list[str]:
        """Sort participants rightward by color: RED -> YELLOW -> BLUE -> GREEN."""
        ordered = sorted(
            participants,
            key=lambda p: (
                _COLOR_TURN_ORDER[p.color]
                if p.color is not None
                else len(_COLOR_TURN_ORDER)
            ),
        )
        return [p.participant_id for p in ordered]

    def initialize_match_state(self, room: GameRoom) -> None:
        """Populate 4 jailed tokens per participant and set rightward turn_order."""
        for participant in room.participants:
            if participant.color is None:
                raise DomainError(
                    ErrorCode.COLOR_REQUIRED,
                    "All participants must have a color before match initialization.",
                )
            participant.tokens = self.graph.create_initial_tokens(participant.color)
        room.turn_order = self.compute_turn_order(room.participants)
        room.initial_rolls = {}
        room.pending_dice = None
        room.consecutive_pairs = 0
        room.jail_attempts_left = 3
        self._initial_states.pop(id(room), None)

    def _roll_two_dice(self) -> tuple[int, int]:
        return (self.rng.randint(1, 6), self.rng.randint(1, 6))

    def _find_participant(self, room: GameRoom, participant_id: str) -> Participant | None:
        return next(
            (p for p in room.participants if p.participant_id == participant_id),
            None,
        )

    def _require_active_turn(
        self,
        room: GameRoom,
        participant_id: str,
        expected_phase: TurnPhase,
        related_event: str,
    ) -> Participant:
        if room.status is not RoomStatus.IN_PROGRESS or not room.turn_order:
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                "Match is not currently in progress.",
                related_event=related_event,
            )
        active_id = room.turn_order[room.active_turn_index]
        if active_id != participant_id:
            raise DomainError(
                ErrorCode.NOT_YOUR_TURN,
                "No es tu turno en este momento.",
                related_event=related_event,
            )
        if room.turn_phase is not expected_phase:
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                f"Action {related_event} is not valid during phase {room.turn_phase.value}.",
                related_event=related_event,
            )
        participant = self._find_participant(room, participant_id)
        if participant is None:
            raise DomainError(
                ErrorCode.UNAUTHENTICATED,
                "Active participant not found in room.",
                related_event=related_event,
            )
        return participant

    def _count_in_jail(self, participant: Participant) -> int:
        return sum(1 for tok in participant.tokens if tok.node_id.startswith("JAIL_"))

    def _onboard_tokens(self, participant: Participant) -> list[Token]:
        return [
            tok
            for tok in participant.tokens
            if not tok.is_finished and not tok.node_id.startswith("JAIL_")
        ]

    def _advance_turn(self, room: GameRoom) -> str:
        room.pending_dice = None
        room.consecutive_pairs = 0
        room.turn_phase = TurnPhase.WAIT_ROLL
        total = len(room.turn_order)
        for offset in range(1, total + 1):
            candidate_idx = (room.active_turn_index + offset) % total
            candidate_id = room.turn_order[candidate_idx]
            candidate = self._find_participant(room, candidate_id)
            if candidate is not None and candidate.connection_status == "CONNECTED":
                room.active_turn_index = candidate_idx
                room.jail_attempts_left = (
                    3 if self._count_in_jail(candidate) == 4 else 1
                )
                return candidate_id
        raise DomainError(
            ErrorCode.INVALID_PHASE,
            "No connected participants remain to receive the turn.",
        )

    def _exit_from_jail(self, actor: Participant, token: Token) -> dict[str, Any]:
        assert actor.color is not None
        from_node = token.node_id
        salida_node = self.graph.salida_for(actor.color)
        token.node_id = salida_node
        token.steps_from_salida = 0
        token.is_finished = False
        return {
            "participant_id": actor.participant_id,
            "token_id": token.token_id,
            "color": actor.color.value,
            "from_node_id": from_node,
            "to_node_id": salida_node,
            "steps_from_salida": 0,
        }

    def _collect_and_apply_captures(
        self,
        room: GameRoom,
        actor: Participant,
        target_node_id: str,
    ) -> list[dict[str, Any]]:
        if not self.graph.can_capture_on(target_node_id):
            return []
        captures: list[dict[str, Any]] = []
        for other in room.participants:
            if other.participant_id == actor.participant_id or other.color is actor.color:
                continue
            if other.connection_status != "CONNECTED" or other.color is None:
                continue
            jail_node = self.graph.jail_for(other.color)
            for victim_tok in other.tokens:
                if victim_tok.node_id == target_node_id:
                    captures.append(
                        {
                            "victim_participant_id": other.participant_id,
                            "victim_token_id": victim_tok.token_id,
                            "victim_color": other.color.value,
                            "sent_from_node_id": target_node_id,
                            "sent_to_node_id": jail_node,
                        }
                    )
                    victim_tok.node_id = jail_node
                    victim_tok.steps_from_salida = -1
                    victim_tok.is_finished = False
        return captures

    def _move_onboard_token(
        self,
        room: GameRoom,
        actor: Participant,
        token: Token,
        steps: int,
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        assert actor.color is not None
        from_node = token.node_id
        to_node = self.graph.advance(from_node, actor.color, steps)
        if to_node is None:
            raise DomainError(
                ErrorCode.ILLEGAL_MOVE,
                "El movimiento excede META o parte de una posición inválida.",
                related_event="match.move_token",
            )
        token.node_id = to_node
        token.steps_from_salida += steps
        token.is_finished = to_node == "META"
        captures = self._collect_and_apply_captures(room, actor, to_node)
        moved = {
            "participant_id": actor.participant_id,
            "token_id": token.token_id,
            "color": actor.color.value,
            "from_node_id": from_node,
            "to_node_id": to_node,
            "steps_from_salida": token.steps_from_salida,
        }
        return moved, captures

    def _has_full_two_dice_move(
        self, participant: Participant, dice: tuple[int, int]
    ) -> bool:
        assert participant.color is not None
        d1, d2 = dice
        onboard = self._onboard_tokens(participant)
        if not onboard:
            return False
        if any(
            self.graph.advance(tok.node_id, participant.color, d1 + d2) is not None
            for tok in onboard
        ):
            return True
        if len(onboard) >= 2:
            for tok_a in onboard:
                if self.graph.advance(tok_a.node_id, participant.color, d1) is None:
                    continue
                for tok_b in onboard:
                    if tok_b.token_id != tok_a.token_id and (
                        self.graph.advance(tok_b.node_id, participant.color, d2)
                        is not None
                    ):
                        return True
        return False

    def _has_single_die_move(
        self, participant: Participant, dice: tuple[int, int]
    ) -> bool:
        assert participant.color is not None
        onboard = self._onboard_tokens(participant)
        return any(
            self.graph.advance(tok.node_id, participant.color, die) is not None
            for tok in onboard
            for die in dice
        )

    def _has_any_regular_move(
        self, participant: Participant, dice: tuple[int, int]
    ) -> bool:
        return self._has_full_two_dice_move(
            participant, dice
        ) or self._has_single_die_move(participant, dice)

    def _check_victory(self, room: GameRoom, actor: Participant) -> str | None:
        if all(tok.is_finished for tok in actor.tokens):
            room.status = RoomStatus.FINISHED
            room.pending_dice = None
            return actor.participant_id
        return None

    def _connected_initial_eligible(self, room: GameRoom) -> list[str]:
        if room.turn_order:
            eligible: list[str] = []
            for pid in room.turn_order:
                participant = self._find_participant(room, pid)
                if participant is not None and participant.connection_status == "CONNECTED":
                    eligible.append(pid)
            return eligible
        return [
            p.participant_id
            for p in room.participants
            if p.connection_status == "CONNECTED"
        ]

    def _finalize_initial_winner(self, room: GameRoom, winner_id: str) -> None:
        self._initial_states.pop(id(room), None)
        room.status = RoomStatus.IN_PROGRESS
        room.active_turn_index = room.turn_order.index(winner_id)
        room.turn_phase = TurnPhase.WAIT_ROLL
        room.pending_dice = None
        room.consecutive_pairs = 0
        winner = self._find_participant(room, winner_id)
        assert winner is not None
        room.jail_attempts_left = 3 if self._count_in_jail(winner) == 4 else 1

    def handle_participant_disconnect_initial_roll(
        self, room: GameRoom, participant_id: str
    ) -> str | None:
        """Update INITIAL_ROLL state after a participant disconnects; return winner_id if resolved."""
        if room.status is not RoomStatus.INITIAL_ROLL:
            return None
        state = self._initial_states.get(id(room))
        if state is None:
            return None
        state.eligible_ids = [
            pid for pid in state.eligible_ids if pid != participant_id
        ]
        state.round_rolls.pop(participant_id, None)
        room.initial_rolls.pop(participant_id, None)

        if not state.eligible_ids:
            self._initial_states.pop(id(room), None)
            return None
        if len(state.eligible_ids) == 1:
            winner_id = state.eligible_ids[0]
            self._finalize_initial_winner(room, winner_id)
            return winner_id

        pending = [pid for pid in state.eligible_ids if pid not in state.round_rolls]
        if pending:
            return None

        max_total = max(state.round_rolls.values())
        leaders = [
            pid
            for pid in state.eligible_ids
            if state.round_rolls[pid] == max_total
        ]
        if len(leaders) == 1:
            winner_id = leaders[0]
            self._finalize_initial_winner(room, winner_id)
            return winner_id

        state.tie_break_round += 1
        state.eligible_ids = leaders
        state.round_rolls.clear()
        return None

    def pending_initial_participants(self, room: GameRoom) -> list[str]:
        """Return participant_ids still expected to roll in the active INITIAL_ROLL round."""
        if room.status is not RoomStatus.INITIAL_ROLL:
            return []
        state = self._initial_states.get(id(room))
        if state is None:
            return self._connected_initial_eligible(room)
        return [pid for pid in state.eligible_ids if pid not in state.round_rolls]

    def advance_turn_after_disconnect(self, room: GameRoom) -> str:
        """Clear pending turn state and advance turn rightward after active player disconnect."""
        return self._advance_turn(room)

    def roll_initial(
        self, room: GameRoom, participant_id: str
    ) -> InitialRollOutcome:
        """Execute one participant's initial 2-dice roll and resolve ties."""
        if room.status is not RoomStatus.INITIAL_ROLL:
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                "Initial roll is only allowed during INITIAL_ROLL phase.",
                related_event="match.roll_initial",
            )
        participant = self._find_participant(room, participant_id)
        if participant is None or participant.connection_status != "CONNECTED":
            raise DomainError(
                ErrorCode.UNAUTHENTICATED,
                "Participant is not part of this match.",
                related_event="match.roll_initial",
            )

        state = self._initial_states.get(id(room))
        if state is None:
            state = _InitialRollState(
                tie_break_round=0,
                eligible_ids=self._connected_initial_eligible(room),
            )
            self._initial_states[id(room)] = state

        if participant_id not in state.eligible_ids:
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                "Participant is not part of the active initial tie-break round.",
                related_event="match.roll_initial",
            )
        if participant_id in state.round_rolls:
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                "Participant has already rolled in this initial round.",
                related_event="match.roll_initial",
            )

        dice = self._roll_two_dice()
        total = dice[0] + dice[1]
        state.round_rolls[participant_id] = total
        room.initial_rolls[participant_id] = total

        pending = [
            pid for pid in state.eligible_ids if pid not in state.round_rolls
        ]
        if pending:
            return InitialRollOutcome(
                participant_id=participant_id,
                display_name=participant.display_name,
                dice=dice,
                total=total,
                tie_break_round=state.tie_break_round,
                pending_participants=pending,
                winner_participant_id=None,
            )

        max_total = max(state.round_rolls.values())
        leaders = [
            pid
            for pid in state.eligible_ids
            if state.round_rolls[pid] == max_total
        ]
        if len(leaders) == 1:
            winner_id = leaders[0]
            self._finalize_initial_winner(room, winner_id)
            return InitialRollOutcome(
                participant_id=participant_id,
                display_name=participant.display_name,
                dice=dice,
                total=total,
                tie_break_round=state.tie_break_round,
                pending_participants=[],
                winner_participant_id=winner_id,
            )

        state.tie_break_round += 1
        state.eligible_ids = leaders
        state.round_rolls.clear()
        return InitialRollOutcome(
            participant_id=participant_id,
            display_name=participant.display_name,
            dice=dice,
            total=total,
            tie_break_round=state.tie_break_round,
            pending_participants=list(leaders),
            winner_participant_id=None,
        )

    def roll_dice(self, room: GameRoom, participant_id: str) -> DiceRollOutcome:
        """Roll 2 centralized dice for the active participant and transition turn phase."""
        actor = self._require_active_turn(
            room, participant_id, TurnPhase.WAIT_ROLL, "match.roll_dice"
        )
        dice = self._roll_two_dice()
        is_pair = dice[0] == dice[1]
        in_jail = self._count_in_jail(actor)

        # Case 1: All 4 tokens in jail -> up to 3 attempts; pairs auto-exit all 4
        if in_jail == 4:
            if is_pair:
                exited = [self._exit_from_jail(actor, tok) for tok in actor.tokens]
                room.consecutive_pairs += 1
                room.jail_attempts_left = 0
                room.pending_dice = None
                room.turn_phase = TurnPhase.WAIT_ROLL
                return DiceRollOutcome(
                    participant_id=participant_id,
                    is_bot=actor.is_bot,
                    dice=dice,
                    is_pair=True,
                    consecutive_pairs=room.consecutive_pairs,
                    jail_attempts_left=0,
                    has_legal_moves=True,
                    turn_phase=TurnPhase.WAIT_ROLL,
                    auto_exited_tokens=exited,
                    turn_reason="PAIRS_RETAIN",
                )

            room.jail_attempts_left = max(0, room.jail_attempts_left - 1)
            attempts_left = room.jail_attempts_left
            room.pending_dice = None
            if attempts_left > 0:
                room.turn_phase = TurnPhase.WAIT_ROLL
                return DiceRollOutcome(
                    participant_id=participant_id,
                    is_bot=actor.is_bot,
                    dice=dice,
                    is_pair=False,
                    consecutive_pairs=room.consecutive_pairs,
                    jail_attempts_left=attempts_left,
                    has_legal_moves=False,
                    turn_phase=TurnPhase.WAIT_ROLL,
                )

            next_id = self._advance_turn(room)
            return DiceRollOutcome(
                participant_id=participant_id,
                is_bot=actor.is_bot,
                dice=dice,
                is_pair=False,
                consecutive_pairs=0,
                jail_attempts_left=0,
                has_legal_moves=False,
                turn_phase=TurnPhase.WAIT_ROLL,
                next_participant_id=next_id,
                turn_reason="NO_LEGAL_MOVES",
            )

        # Case 2: < 4 tokens in jail
        if is_pair:
            room.consecutive_pairs += 1
            if room.consecutive_pairs == 3:
                room.pending_dice = None
                room.turn_phase = TurnPhase.WAIT_CROWN_CHOICE
                return DiceRollOutcome(
                    participant_id=participant_id,
                    is_bot=actor.is_bot,
                    dice=dice,
                    is_pair=True,
                    consecutive_pairs=3,
                    jail_attempts_left=room.jail_attempts_left,
                    has_legal_moves=True,
                    turn_phase=TurnPhase.WAIT_CROWN_CHOICE,
                )
        else:
            room.consecutive_pairs = 0

        # If 1..3 tokens in jail and pairs rolled -> WAIT_ACTION for jail choice
        if is_pair and in_jail in (1, 2, 3):
            room.pending_dice = dice
            room.turn_phase = TurnPhase.WAIT_ACTION
            return DiceRollOutcome(
                participant_id=participant_id,
                is_bot=actor.is_bot,
                dice=dice,
                is_pair=True,
                consecutive_pairs=room.consecutive_pairs,
                jail_attempts_left=room.jail_attempts_left,
                has_legal_moves=True,
                turn_phase=TurnPhase.WAIT_ACTION,
            )

        # Regular board movement (non-pair, or pair with 0 tokens in jail)
        if self._has_any_regular_move(actor, dice):
            room.pending_dice = dice
            room.turn_phase = TurnPhase.WAIT_ACTION
            return DiceRollOutcome(
                participant_id=participant_id,
                is_bot=actor.is_bot,
                dice=dice,
                is_pair=is_pair,
                consecutive_pairs=room.consecutive_pairs,
                jail_attempts_left=room.jail_attempts_left,
                has_legal_moves=True,
                turn_phase=TurnPhase.WAIT_ACTION,
            )

        next_id = self._advance_turn(room)
        return DiceRollOutcome(
            participant_id=participant_id,
            is_bot=actor.is_bot,
            dice=dice,
            is_pair=is_pair,
            consecutive_pairs=0,
            jail_attempts_left=room.jail_attempts_left,
            has_legal_moves=False,
            turn_phase=TurnPhase.WAIT_ROLL,
            next_participant_id=next_id,
            turn_reason="NO_LEGAL_MOVES",
        )

    def apply_jail_choice(
        self,
        room: GameRoom,
        participant_id: str,
        *,
        choice: str,
        move: dict[str, Any] | None = None,
    ) -> MoveOutcome:
        """Apply EXIT_ALL or EXIT_ONE_AND_MOVE after rolling pairs with 1-3 jailed tokens."""
        actor = self._require_active_turn(
            room, participant_id, TurnPhase.WAIT_ACTION, "match.jail_choice"
        )
        if room.pending_dice is None or room.pending_dice[0] != room.pending_dice[1]:
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                "Jail choice requires an active pair roll.",
                related_event="match.jail_choice",
            )
        jailed = [tok for tok in actor.tokens if tok.node_id.startswith("JAIL_")]
        if not (1 <= len(jailed) <= 3):
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                "Jail choice is only valid with 1 to 3 tokens in jail.",
                related_event="match.jail_choice",
            )

        if choice == "EXIT_ALL":
            moved = [self._exit_from_jail(actor, tok) for tok in jailed]
            room.pending_dice = None
            room.turn_phase = TurnPhase.WAIT_ROLL
            room.jail_attempts_left = 1
            return MoveOutcome(
                actor_participant_id=participant_id,
                is_bot=actor.is_bot,
                action_kind="JAIL_EXIT_ALL",
                moved_tokens=moved,
                captures=[],
                turn_retained=True,
                next_participant_id=participant_id,
                turn_reason="PAIRS_RETAIN",
                winner_participant_id=None,
            )

        if choice == "EXIT_ONE_AND_MOVE":
            if len(jailed) == 3:
                raise DomainError(
                    ErrorCode.ILLEGAL_MOVE,
                    "With 3 tokens in jail, only EXIT_ALL is permitted.",
                    related_event="match.jail_choice",
                )
            if move is None:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "EXIT_ONE_AND_MOVE requires a target board move.",
                    related_event="match.jail_choice",
                )
            die_val = room.pending_dice[0]
            target_tok = self._validate_onboard_token_move(
                actor,
                token_id=move["token_id"],
                to_node_id=move["to_node_id"],
                steps=die_val,
                related_event="match.jail_choice",
            )
            moved_board, captures = self._move_onboard_token(
                room, actor, target_tok, die_val
            )
            moved_jail = self._exit_from_jail(actor, jailed[0])
            winner_id = self._check_victory(room, actor)
            if winner_id is not None:
                return MoveOutcome(
                    actor_participant_id=participant_id,
                    is_bot=actor.is_bot,
                    action_kind="JAIL_EXIT_ONE_AND_MOVE",
                    moved_tokens=[moved_jail, moved_board],
                    captures=captures,
                    turn_retained=False,
                    next_participant_id=None,
                    turn_reason="FINISHED",
                    winner_participant_id=winner_id,
                )

            room.pending_dice = None
            room.turn_phase = TurnPhase.WAIT_ROLL
            room.jail_attempts_left = 1
            return MoveOutcome(
                actor_participant_id=participant_id,
                is_bot=actor.is_bot,
                action_kind="JAIL_EXIT_ONE_AND_MOVE",
                moved_tokens=[moved_jail, moved_board],
                captures=captures,
                turn_retained=True,
                next_participant_id=participant_id,
                turn_reason="PAIRS_RETAIN",
                winner_participant_id=None,
            )

        raise DomainError(
            ErrorCode.INVALID_PAYLOAD,
            f"Unsupported jail choice: {choice!r}",
            related_event="match.jail_choice",
        )

    def _validate_onboard_token_move(
        self,
        actor: Participant,
        *,
        token_id: int,
        to_node_id: str,
        steps: int,
        related_event: str,
    ) -> Token:
        assert actor.color is not None
        if not (0 <= token_id <= 3):
            raise DomainError(
                ErrorCode.ILLEGAL_MOVE,
                "Invalid token_id.",
                related_event=related_event,
            )
        token = actor.tokens[token_id]
        if token.is_finished or token.node_id.startswith("JAIL_"):
            raise DomainError(
                ErrorCode.ILLEGAL_MOVE,
                "Selected token is not active on the board.",
                related_event=related_event,
            )
        expected_node = self.graph.advance(token.node_id, actor.color, steps)
        if expected_node != to_node_id:
            raise DomainError(
                ErrorCode.ILLEGAL_MOVE,
                f"Token {token_id} cannot reach {to_node_id} in {steps} steps.",
                related_event=related_event,
            )
        return token

    def apply_move_token(
        self,
        room: GameRoom,
        participant_id: str,
        moves: list[dict[str, Any]],
    ) -> MoveOutcome:
        """Validate and execute MOVE_SUM, MOVE_SPLIT, or fallback MOVE_SINGLE."""
        actor = self._require_active_turn(
            room, participant_id, TurnPhase.WAIT_ACTION, "match.move_token"
        )
        if room.pending_dice is None:
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                "No pending dice to apply move.",
                related_event="match.move_token",
            )
        assert actor.color is not None
        d1, d2 = room.pending_dice
        is_pair = d1 == d2

        if len(moves) == 1:
            intent = moves[0]
            tid = intent["token_id"]
            to_node = intent["to_node_id"]
            token = actor.tokens[tid] if 0 <= tid <= 3 else None
            if (
                token is None
                or token.is_finished
                or token.node_id.startswith("JAIL_")
            ):
                raise DomainError(
                    ErrorCode.ILLEGAL_MOVE,
                    "Selected token is not active on the board.",
                    related_event="match.move_token",
                )

            if self.graph.advance(token.node_id, actor.color, d1 + d2) == to_node:
                action_kind = "MOVE_SUM"
                moved_rec, captures = self._move_onboard_token(
                    room, actor, token, d1 + d2
                )
                moved_tokens = [moved_rec]
            else:
                if self._has_full_two_dice_move(actor, (d1, d2)):
                    raise DomainError(
                        ErrorCode.ILLEGAL_MOVE,
                        "Cannot move a single die when a full two-dice move is legal.",
                        related_event="match.move_token",
                    )
                matched_die = next(
                    (
                        die
                        for die in (d1, d2)
                        if self.graph.advance(token.node_id, actor.color, die)
                        == to_node
                    ),
                    None,
                )
                if matched_die is None:
                    raise DomainError(
                        ErrorCode.ILLEGAL_MOVE,
                        "Destination does not match available die steps.",
                        related_event="match.move_token",
                    )
                action_kind = "MOVE_SINGLE"
                moved_rec, captures = self._move_onboard_token(
                    room, actor, token, matched_die
                )
                moved_tokens = [moved_rec]

        elif len(moves) == 2:
            m1, m2 = moves[0], moves[1]
            if m1["token_id"] == m2["token_id"]:
                raise DomainError(
                    ErrorCode.ILLEGAL_MOVE,
                    "MOVE_SPLIT requires two distinct tokens.",
                    related_event="match.move_token",
                )
            pairing: tuple[int, int] | None = None
            for step_a, step_b in ((d1, d2), (d2, d1)):
                tok_a = (
                    actor.tokens[m1["token_id"]]
                    if 0 <= m1["token_id"] <= 3
                    else None
                )
                tok_b = (
                    actor.tokens[m2["token_id"]]
                    if 0 <= m2["token_id"] <= 3
                    else None
                )
                if (
                    tok_a is not None
                    and tok_b is not None
                    and not tok_a.is_finished
                    and not tok_b.is_finished
                    and not tok_a.node_id.startswith("JAIL_")
                    and not tok_b.node_id.startswith("JAIL_")
                    and self.graph.advance(tok_a.node_id, actor.color, step_a)
                    == m1["to_node_id"]
                    and self.graph.advance(tok_b.node_id, actor.color, step_b)
                    == m2["to_node_id"]
                ):
                    pairing = (step_a, step_b)
                    break

            if pairing is None:
                raise DomainError(
                    ErrorCode.ILLEGAL_MOVE,
                    "Split move does not match the rolled dice values.",
                    related_event="match.move_token",
                )
            action_kind = "MOVE_SPLIT"
            moved_a, cap_a = self._move_onboard_token(
                room, actor, actor.tokens[m1["token_id"]], pairing[0]
            )
            moved_b, cap_b = self._move_onboard_token(
                room, actor, actor.tokens[m2["token_id"]], pairing[1]
            )
            moved_tokens = [moved_a, moved_b]
            captures = [*cap_a, *cap_b]
        else:
            raise DomainError(
                ErrorCode.INVALID_PAYLOAD,
                "moves must contain 1 or 2 token movements.",
                related_event="match.move_token",
            )

        winner_id = self._check_victory(room, actor)
        if winner_id is not None:
            return MoveOutcome(
                actor_participant_id=participant_id,
                is_bot=actor.is_bot,
                action_kind=action_kind,
                moved_tokens=moved_tokens,
                captures=captures,
                turn_retained=False,
                next_participant_id=None,
                turn_reason="FINISHED",
                winner_participant_id=winner_id,
            )

        if is_pair:
            room.pending_dice = None
            room.turn_phase = TurnPhase.WAIT_ROLL
            room.jail_attempts_left = (
                3 if self._count_in_jail(actor) == 4 else 1
            )
            return MoveOutcome(
                actor_participant_id=participant_id,
                is_bot=actor.is_bot,
                action_kind=action_kind,
                moved_tokens=moved_tokens,
                captures=captures,
                turn_retained=True,
                next_participant_id=participant_id,
                turn_reason="PAIRS_RETAIN",
                winner_participant_id=None,
            )

        next_id = self._advance_turn(room)
        return MoveOutcome(
            actor_participant_id=participant_id,
            is_bot=actor.is_bot,
            action_kind=action_kind,
            moved_tokens=moved_tokens,
            captures=captures,
            turn_retained=False,
            next_participant_id=next_id,
            turn_reason="NORMAL",
            winner_participant_id=None,
        )

    def apply_crown_token(
        self,
        room: GameRoom,
        participant_id: str,
        *,
        token_id: int,
    ) -> MoveOutcome:
        """Crown an unfinished token directly into META after 3 consecutive pairs."""
        actor = self._require_active_turn(
            room, participant_id, TurnPhase.WAIT_CROWN_CHOICE, "match.crown_token"
        )
        assert actor.color is not None
        if not (0 <= token_id <= 3):
            raise DomainError(
                ErrorCode.ILLEGAL_MOVE,
                "Invalid token_id for crowning.",
                related_event="match.crown_token",
            )
        token = actor.tokens[token_id]
        if token.is_finished:
            raise DomainError(
                ErrorCode.ILLEGAL_MOVE,
                "Cannot crown a token that is already in META.",
                related_event="match.crown_token",
            )

        from_node = token.node_id
        token.node_id = "META"
        token.steps_from_salida = 71
        token.is_finished = True
        moved = [
            {
                "participant_id": actor.participant_id,
                "token_id": token.token_id,
                "color": actor.color.value,
                "from_node_id": from_node,
                "to_node_id": "META",
                "steps_from_salida": 71,
            }
        ]

        winner_id = self._check_victory(room, actor)
        if winner_id is not None:
            return MoveOutcome(
                actor_participant_id=participant_id,
                is_bot=actor.is_bot,
                action_kind="CROWN",
                moved_tokens=moved,
                captures=[],
                turn_retained=False,
                next_participant_id=None,
                turn_reason="FINISHED",
                winner_participant_id=winner_id,
            )

        next_id = self._advance_turn(room)
        return MoveOutcome(
            actor_participant_id=participant_id,
            is_bot=actor.is_bot,
            action_kind="CROWN",
            moved_tokens=moved,
            captures=[],
            turn_retained=False,
            next_participant_id=next_id,
            turn_reason="NORMAL",
            winner_participant_id=None,
        )
