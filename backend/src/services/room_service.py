"""Singleton global room management service for US1 lobby operations (T021)."""

from __future__ import annotations

from threading import RLock
from typing import Any

from src.domain.entities import GameRoom, Participant
from src.domain.enums import PLAYER_COLOR_ORDER, ErrorCode, PlayerColor, RoomStatus
from src.domain.exceptions import DomainError

_BOT_DISPLAY_NAMES: dict[PlayerColor, str] = {
    PlayerColor.RED: "Bot Rojo",
    PlayerColor.YELLOW: "Bot Amarillo",
    PlayerColor.BLUE: "Bot Azul",
    PlayerColor.GREEN: "Bot Verde",
}


class RoomService:
    """Thread-safe manager for the singleton 'global' game room."""

    def __init__(self) -> None:
        self._lock = RLock()
        self._room = GameRoom(room_id="global")

    @property
    def lock(self) -> RLock:
        """Expose the room reentrant lock for coordinated multi-service operations."""
        return self._lock

    @property
    def room(self) -> GameRoom:
        """Return the active global GameRoom instance."""
        return self._room

    def join_room(self, user_id: str, display_name: str) -> GameRoom:
        """Admit an authenticated human into the global room while WAITING."""
        with self._lock:
            if self._room.status is not RoomStatus.WAITING:
                raise DomainError(
                    ErrorCode.ROOM_LOCKED,
                    "La sala está bloqueada porque hay una partida en curso.",
                    related_event="room.join",
                )
            if any(p.participant_id == user_id for p in self._room.participants):
                raise DomainError(
                    ErrorCode.ALREADY_IN_ROOM,
                    "Ya te encuentras dentro de la sala.",
                    related_event="room.join",
                )
            if len(self._room.participants) >= 4:
                raise DomainError(
                    ErrorCode.ROOM_FULL,
                    "La sala ya alcanzó el máximo de 4 participantes.",
                    related_event="room.join",
                )

            participant = Participant(
                participant_id=user_id,
                display_name=display_name,
                is_bot=False,
                color=None,
                connection_status="CONNECTED",
            )
            self._room.participants.append(participant)
            if self._room.host_user_id is None:
                self._room.host_user_id = user_id
            return self._room

    def select_color(self, participant_id: str, color: PlayerColor | str) -> GameRoom:
        """Assign a unique PlayerColor to a participant while the room is WAITING."""
        try:
            resolved_color = (
                color if isinstance(color, PlayerColor) else PlayerColor(color)
            )
        except ValueError as exc:
            raise DomainError(
                ErrorCode.INVALID_PAYLOAD,
                "El color seleccionado no es válido.",
                related_event="room.select_color",
            ) from exc

        with self._lock:
            if self._room.status is not RoomStatus.WAITING:
                raise DomainError(
                    ErrorCode.INVALID_PHASE,
                    "Solo puedes cambiar de color mientras la sala está en espera.",
                    related_event="room.select_color",
                )

            target = self._room.find_participant(participant_id)
            if target is None:
                raise DomainError(
                    ErrorCode.INVALID_PHASE,
                    "Debes entrar a la sala antes de elegir un color.",
                    related_event="room.select_color",
                )

            if any(
                p.participant_id != participant_id and p.color is resolved_color
                for p in self._room.participants
            ):
                raise DomainError(
                    ErrorCode.COLOR_TAKEN,
                    "Ese color ya está ocupado por otro participante.",
                    related_event="room.select_color",
                )

            target.color = resolved_color
            return self._room

    def leave_room(self, participant_id: str) -> GameRoom:
        """Remove a participant from the WAITING room and reassign host if needed."""
        with self._lock:
            if self._room.status is not RoomStatus.WAITING:
                raise DomainError(
                    ErrorCode.INVALID_PHASE,
                    "No puedes salir de la sala de espera con una partida activa.",
                    related_event="room.leave",
                )

            target = self._room.find_participant(participant_id)
            if target is None:
                raise DomainError(
                    ErrorCode.INVALID_PHASE,
                    "No te encuentras en la sala en este momento.",
                    related_event="room.leave",
                )

            self._remove_and_reassign_host(participant_id)
            return self._room

    def remove_if_present_waiting(self, participant_id: str) -> bool:
        """Remove participant cleanly if in WAITING room; returns True when removed."""
        with self._lock:
            if self._room.status is not RoomStatus.WAITING:
                return False
            if self._room.find_participant(participant_id) is None:
                return False
            self._remove_and_reassign_host(participant_id)
            return True

    def add_bot(
        self,
        requester_user_id: str,
        color: PlayerColor | str | None = None,
    ) -> GameRoom:
        """Add an autonomous Bot participant with unique color (host only, WAITING)."""
        resolved_color: PlayerColor | None = None
        if color is not None:
            try:
                resolved_color = (
                    color if isinstance(color, PlayerColor) else PlayerColor(color)
                )
            except ValueError as exc:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "El color solicitado para el Bot no es válido.",
                    related_event="room.add_bot",
                ) from exc

        with self._lock:
            self._require_host_waiting(
                requester_user_id,
                related_event="room.add_bot",
                phase_msg="Solo se pueden agregar Bots mientras la sala está en espera.",
                host_msg="Solo el anfitrión de la sala puede agregar Bots.",
            )
            if len(self._room.participants) >= 4:
                raise DomainError(
                    ErrorCode.ROOM_FULL,
                    "La sala ya alcanzó el máximo de 4 participantes.",
                    related_event="room.add_bot",
                )

            taken_colors = {
                p.color for p in self._room.participants if p.color is not None
            }
            if resolved_color is None:
                resolved_color = next(
                    (c for c in PLAYER_COLOR_ORDER if c not in taken_colors),
                    None,
                )
                if resolved_color is None:
                    raise DomainError(
                        ErrorCode.ROOM_FULL,
                        "No quedan colores disponibles en la sala.",
                        related_event="room.add_bot",
                    )
            elif resolved_color in taken_colors:
                raise DomainError(
                    ErrorCode.COLOR_TAKEN,
                    "Ese color ya está ocupado por otro participante.",
                    related_event="room.add_bot",
                )

            bot = Participant(
                participant_id=f"bot_{resolved_color.value.lower()}",
                display_name=_BOT_DISPLAY_NAMES[resolved_color],
                is_bot=True,
                color=resolved_color,
                connection_status="CONNECTED",
            )
            self._room.participants.append(bot)
            return self._room

    def remove_bot(
        self, requester_user_id: str, participant_id: str
    ) -> GameRoom:
        """Remove an existing Bot participant from the WAITING room (host only)."""
        with self._lock:
            self._require_host_waiting(
                requester_user_id,
                related_event="room.remove_bot",
                phase_msg="Solo se pueden quitar Bots mientras la sala está en espera.",
                host_msg="Solo el anfitrión de la sala puede quitar Bots.",
            )
            target = self._room.find_participant(participant_id)
            if target is None or not target.is_bot:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "No se encontró el Bot solicitado en la sala.",
                    related_event="room.remove_bot",
                )
            self._remove_and_reassign_host(participant_id)
            return self._room

    def validate_can_start(self, requester_user_id: str) -> GameRoom:
        """Verify host permission, 2..4 participant count, and unique assigned colors."""
        with self._lock:
            self._require_host_waiting(
                requester_user_id,
                related_event="room.start_match",
                phase_msg="La partida solo puede iniciar mientras la sala está en espera.",
                host_msg="Solo el anfitrión de la sala puede iniciar la partida.",
            )
            if len(self._room.participants) < 2:
                raise DomainError(
                    ErrorCode.NOT_ENOUGH_PLAYERS,
                    "Se necesitan al menos 2 participantes para iniciar la partida.",
                    related_event="room.start_match",
                )
            if any(p.color is None for p in self._room.participants):
                raise DomainError(
                    ErrorCode.COLOR_REQUIRED,
                    "Todos los participantes deben elegir un color antes de iniciar.",
                    related_event="room.start_match",
                )
            return self._room

    def _require_host_waiting(
        self,
        requester_user_id: str,
        *,
        related_event: str,
        phase_msg: str,
        host_msg: str,
    ) -> None:
        if self._room.status is not RoomStatus.WAITING:
            raise DomainError(
                ErrorCode.INVALID_PHASE,
                phase_msg,
                related_event=related_event,
            )
        if self._room.host_user_id != requester_user_id:
            raise DomainError(
                ErrorCode.FORBIDDEN_NOT_HOST,
                host_msg,
                related_event=related_event,
            )

    def state_payload(self) -> dict[str, Any]:
        """Build a schema-compliant room.state_updated payload snapshot."""
        with self._lock:
            return {
                "status": self._room.status.value,
                "locked": self._room.status is not RoomStatus.WAITING,
                "host_user_id": self._room.host_user_id,
                "participants": [
                    {
                        "participant_id": p.participant_id,
                        "display_name": p.display_name,
                        "is_bot": p.is_bot,
                        "color": p.color.value if p.color is not None else None,
                        "connection_status": p.connection_status,
                    }
                    for p in self._room.participants
                ],
            }

    def reassign_host_if_needed(self) -> str | None:
        """Ensure host_user_id points to a connected human participant, or None."""
        with self._lock:
            if any(
                p.participant_id == self._room.host_user_id
                and not p.is_bot
                and p.connection_status == "CONNECTED"
                for p in self._room.participants
            ):
                return self._room.host_user_id
            self._room.host_user_id = next(
                (
                    p.participant_id
                    for p in self._room.participants
                    if not p.is_bot and p.connection_status == "CONNECTED"
                ),
                None,
            )
            return self._room.host_user_id

    def _remove_and_reassign_host(self, participant_id: str) -> None:
        self._room.participants = [
            p for p in self._room.participants if p.participant_id != participant_id
        ]
        self.reassign_host_if_needed()
