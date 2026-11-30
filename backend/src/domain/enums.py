"""Domain enumerations aligned with data-model.md and events.schema.json."""

from enum import StrEnum


class PlayerColor(StrEnum):
    """Player colors ordered by rightward/clockwise turn rotation."""

    RED = "RED"
    YELLOW = "YELLOW"
    BLUE = "BLUE"
    GREEN = "GREEN"


PLAYER_COLOR_ORDER: tuple[PlayerColor, ...] = tuple(PlayerColor)
PLAYER_COLOR_TURN_INDEX: dict[PlayerColor, int] = {
    color: idx for idx, color in enumerate(PLAYER_COLOR_ORDER)
}


class RoomStatus(StrEnum):
    """Lifecycle states of the singleton global game room."""

    WAITING = "WAITING"
    SYNCING = "SYNCING"
    INITIAL_ROLL = "INITIAL_ROLL"
    IN_PROGRESS = "IN_PROGRESS"
    FINISHED = "FINISHED"


class TurnPhase(StrEnum):
    """Sub-states within an active player's turn."""

    WAIT_INITIAL_ROLL = "WAIT_INITIAL_ROLL"
    WAIT_ROLL = "WAIT_ROLL"
    WAIT_ACTION = "WAIT_ACTION"
    WAIT_CROWN_CHOICE = "WAIT_CROWN_CHOICE"


class NodeType(StrEnum):
    """Categories for the 101 nodes in the Parqués directed board graph."""

    SALIDA = "SALIDA"
    SEGURO = "SEGURO"
    ORDINARY = "ORDINARY"
    HOME_LANE = "HOME_LANE"
    JAIL = "JAIL"
    META = "META"


class ErrorCode(StrEnum):
    """Protocol-level error codes emitted in unicast server.error events."""

    INVALID_PAYLOAD = "INVALID_PAYLOAD"
    UNAUTHENTICATED = "UNAUTHENTICATED"
    INVALID_CREDENTIALS = "INVALID_CREDENTIALS"
    USERNAME_TAKEN = "USERNAME_TAKEN"
    USER_NOT_FOUND = "USER_NOT_FOUND"
    ROOM_LOCKED = "ROOM_LOCKED"
    ROOM_FULL = "ROOM_FULL"
    ALREADY_IN_ROOM = "ALREADY_IN_ROOM"
    COLOR_TAKEN = "COLOR_TAKEN"
    FORBIDDEN_NOT_HOST = "FORBIDDEN_NOT_HOST"
    NOT_ENOUGH_PLAYERS = "NOT_ENOUGH_PLAYERS"
    COLOR_REQUIRED = "COLOR_REQUIRED"
    NOT_YOUR_TURN = "NOT_YOUR_TURN"
    INVALID_PHASE = "INVALID_PHASE"
    ILLEGAL_MOVE = "ILLEGAL_MOVE"
