"""Domain entities and data-model invariants for the Parqués server."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from src.domain.constants import STEPS_TO_META, USERNAME_RE
from src.domain.enums import PlayerColor, RoomStatus, TurnPhase

_NODE_ID_RE = re.compile(
    r"(TRACK_(0[0-9]|[1-5][0-9]|6[0-7])"
    r"|HOME_(RED|YELLOW|BLUE|GREEN)_[0-6]"
    r"|JAIL_(RED|YELLOW|BLUE|GREEN)"
    r"|META)"
)

_CONNECTION_STATUSES = frozenset({"CONNECTED", "DISCONNECTED"})
_ACTION_KINDS = frozenset(
    {
        "JAIL_EXIT_ALL",
        "JAIL_EXIT_ONE_AND_MOVE",
        "MOVE_SUM",
        "MOVE_SPLIT",
        "MOVE_SINGLE",
        "CROWN",
        "PASS",
    }
)
_FINISH_REASONS = frozenset({"FOUR_TOKENS_META", "DEFAULT_DISCONNECT"})
_PARTICIPANT_OUTCOMES = frozenset({"WON", "LOST", "DISCONNECTED"})


def _require_non_empty(value: str, field_name: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} must be a non-empty string")


def _require_range(value: int, low: int, high: int, field_name: str) -> None:
    if not (low <= value <= high):
        raise ValueError(f"{field_name} must be between {low} and {high}")


def _require_non_negative(value: int, field_name: str) -> None:
    if value < 0:
        raise ValueError(f"{field_name} must be non-negative")


def _require_dice(dice: tuple[int, ...], field_name: str) -> None:
    if len(dice) not in (1, 2) or any(not (1 <= die <= 6) for die in dice):
        raise ValueError(
            f"{field_name} must contain 1 or 2 dice values in 1..6"
        )


def _require_node_id(node_id: str, field_name: str) -> None:
    if _NODE_ID_RE.fullmatch(node_id) is None:
        raise ValueError(f"{field_name} must be a valid board node_id, got {node_id!r}")


@dataclass(slots=True)
class PlayerAccount:
    """Persistent registered player account and cumulative statistics."""

    user_id: str
    username: str
    password_hash: str
    password_salt: str
    created_at_ms: int
    matches_played: int = 0
    matches_won: int = 0

    def __post_init__(self) -> None:
        _require_non_empty(self.user_id, "user_id")
        if USERNAME_RE.fullmatch(self.username) is None:
            raise ValueError(
                "username must be 3..24 characters matching [a-zA-Z0-9_-]"
            )
        _require_non_empty(self.password_hash, "password_hash")
        _require_non_empty(self.password_salt, "password_salt")
        _require_non_negative(self.created_at_ms, "created_at_ms")
        _require_non_negative(self.matches_played, "matches_played")
        _require_non_negative(self.matches_won, "matches_won")
        if self.matches_won > self.matches_played:
            raise ValueError("matches_won cannot exceed matches_played")


@dataclass(slots=True)
class ClientSession:
    """Active in-memory authenticated session bound to a client socket."""

    session_token: str
    user_id: str
    username: str
    socket_id: str
    last_seen_ms: int
    clock_offset_ms: int = 0

    def __post_init__(self) -> None:
        _require_non_empty(self.session_token, "session_token")
        _require_non_empty(self.user_id, "user_id")
        _require_non_empty(self.username, "username")
        _require_non_empty(self.socket_id, "socket_id")
        _require_non_negative(self.last_seen_ms, "last_seen_ms")


@dataclass(slots=True)
class Token:
    """Single Parqués game piece belonging to a participant."""

    token_id: int
    owner_color: PlayerColor
    node_id: str
    steps_from_salida: int = -1
    is_finished: bool = False

    def __post_init__(self) -> None:
        _require_range(self.token_id, 0, 3, "token_id")
        if not isinstance(self.owner_color, PlayerColor):
            raise ValueError("owner_color must be a PlayerColor")
        _require_node_id(self.node_id, "node_id")
        _require_range(self.steps_from_salida, -1, STEPS_TO_META, "steps_from_salida")

        if self.node_id == "META" and (
            self.steps_from_salida != STEPS_TO_META or not self.is_finished
        ):
            raise ValueError(
                f"META token must have steps_from_salida == {STEPS_TO_META} and is_finished == True"
            )
        if self.is_finished and (
            self.node_id != "META" or self.steps_from_salida != STEPS_TO_META
        ):
            raise ValueError(
                f"Finished token must be located at META with {STEPS_TO_META} steps"
            )
        if self.node_id.startswith("JAIL_") and self.steps_from_salida != -1:
            raise ValueError("Token in jail must have steps_from_salida == -1")


@dataclass(slots=True)
class Participant:
    """Human or autonomous Bot participant inside the global room."""

    participant_id: str
    display_name: str
    is_bot: bool = False
    color: PlayerColor | None = None
    connection_status: str = "CONNECTED"
    tokens: list[Token] = field(default_factory=list)
    has_exited_jail_first_time: bool = False

    def __post_init__(self) -> None:
        _require_non_empty(self.participant_id, "participant_id")
        _require_non_empty(self.display_name, "display_name")
        if self.color is not None and not isinstance(self.color, PlayerColor):
            raise ValueError("color must be a PlayerColor or None")
        if self.connection_status not in _CONNECTION_STATUSES:
            raise ValueError(f"Invalid connection_status: {self.connection_status!r}")
        if self.tokens:
            if len(self.tokens) != 4:
                raise ValueError("Participant tokens must be empty or contain 4 tokens")
            if {token.token_id for token in self.tokens} != {0, 1, 2, 3}:
                raise ValueError("Participant token_ids must cover 0..3")
            if self.color is not None and any(
                token.owner_color is not self.color for token in self.tokens
            ):
                raise ValueError("All participant tokens must match participant color")


@dataclass(slots=True)
class GameRoom:
    """Singleton global room and active match state."""

    room_id: str = "global"
    status: RoomStatus = RoomStatus.WAITING
    host_user_id: str | None = None
    participants: list[Participant] = field(default_factory=list)
    turn_order: list[str] = field(default_factory=list)
    active_turn_index: int = 0
    turn_phase: TurnPhase = TurnPhase.WAIT_INITIAL_ROLL
    turn_deadline_ms: int | None = None
    initial_rolls: dict[str, int] = field(default_factory=dict)
    pending_dice: tuple[int, ...] | None = None
    consecutive_pairs: int = 0
    jail_attempts_left: int = 0
    synced_epoch_offset_ms: int = 0
    match_id: str | None = None
    started_at_ms: int | None = None

    def __post_init__(self) -> None:
        if self.room_id != "global":
            raise ValueError("room_id must always be 'global'")
        if not isinstance(self.status, RoomStatus):
            raise ValueError("status must be a RoomStatus")
        if not isinstance(self.turn_phase, TurnPhase):
            raise ValueError("turn_phase must be a TurnPhase")
        if len(self.participants) > 4:
            raise ValueError("GameRoom supports at most 4 participants")
        assigned_colors = [p.color for p in self.participants if p.color is not None]
        if len(assigned_colors) != len(set(assigned_colors)):
            raise ValueError("Participant colors in GameRoom must be unique")
        _require_non_negative(self.active_turn_index, "active_turn_index")
        if (
            self.status is RoomStatus.IN_PROGRESS
            and self.turn_order
            and self.active_turn_index >= len(self.turn_order)
        ):
            raise ValueError("active_turn_index out of bounds for turn_order")
        if self.pending_dice is not None:
            _require_dice(self.pending_dice, "pending_dice")
        _require_range(self.consecutive_pairs, 0, 3, "consecutive_pairs")
        _require_range(self.jail_attempts_left, 0, 3, "jail_attempts_left")

    def find_participant(self, participant_id: str) -> Participant | None:
        """Return the participant matching participant_id in this room, or None."""
        return next(
            (p for p in self.participants if p.participant_id == participant_id),
            None,
        )


@dataclass(frozen=True, slots=True)
class PlannedStep:
    """Single token displacement inside a MoveRecommendation."""

    token_id: int
    from_node: str
    to_node: str
    steps: int

    def __post_init__(self) -> None:
        _require_range(self.token_id, 0, 3, "token_id")
        _require_node_id(self.from_node, "from_node")
        _require_node_id(self.to_node, "to_node")
        _require_non_negative(self.steps, "steps")


@dataclass(frozen=True, slots=True)
class MoveRecommendation:
    """Server-side heuristic recommendation sent via unicast to the active human."""

    recommendation_id: str
    participant_id: str
    dice: tuple[int, ...]
    action_kind: str
    moves: list[PlannedStep]
    justification: str
    score: float

    def __post_init__(self) -> None:
        _require_non_empty(self.recommendation_id, "recommendation_id")
        _require_non_empty(self.participant_id, "participant_id")
        _require_dice(self.dice, "dice")
        if self.action_kind not in _ACTION_KINDS:
            raise ValueError(f"Invalid action_kind: {self.action_kind!r}")
        _require_non_empty(self.justification, "justification")


@dataclass(frozen=True, slots=True)
class MatchRecord:
    """Persistent summary of a finished Parqués match."""

    match_id: str
    started_at_ms: int
    ended_at_ms: int
    winner_user_id: str | None
    winner_name: str
    winner_color: PlayerColor
    finish_reason: str

    def __post_init__(self) -> None:
        _require_non_empty(self.match_id, "match_id")
        _require_non_negative(self.started_at_ms, "started_at_ms")
        _require_non_negative(self.ended_at_ms, "ended_at_ms")
        if self.ended_at_ms < self.started_at_ms:
            raise ValueError("ended_at_ms cannot precede started_at_ms")
        _require_non_empty(self.winner_name, "winner_name")
        if not isinstance(self.winner_color, PlayerColor):
            raise ValueError("winner_color must be a PlayerColor")
        if self.finish_reason not in _FINISH_REASONS:
            raise ValueError(f"Invalid finish_reason: {self.finish_reason!r}")


@dataclass(frozen=True, slots=True)
class MatchParticipantRecord:
    """Persistent per-participant outcome for a finished match."""

    match_id: str
    user_id: str | None
    display_name: str
    color: PlayerColor
    is_bot: bool
    tokens_in_meta: int
    captures_made: int
    final_status: str

    def __post_init__(self) -> None:
        _require_non_empty(self.match_id, "match_id")
        _require_non_empty(self.display_name, "display_name")
        if not isinstance(self.color, PlayerColor):
            raise ValueError("color must be a PlayerColor")
        _require_range(self.tokens_in_meta, 0, 4, "tokens_in_meta")
        _require_non_negative(self.captures_made, "captures_made")
        if self.final_status not in _PARTICIPANT_OUTCOMES:
            raise ValueError(f"Invalid final_status: {self.final_status!r}")
