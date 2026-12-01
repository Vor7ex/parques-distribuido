"""Event schema validation, Session Guard, unicast/broadcast routing, and Global Exception Handler (T012, T022)."""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable, Iterable
from pathlib import Path
from threading import RLock
from typing import TYPE_CHECKING, Any

import jsonschema

from src.domain.clock import now_ms
from src.domain.enums import ErrorCode, RoomStatus
from src.domain.exceptions import DomainError
from src.network.client_thread import ConnectionRegistry

if TYPE_CHECKING:
    from src.domain.entities import ClientSession
    from src.services.auth_service import AuthService
    from src.services.match_service import MatchService
    from src.services.room_service import RoomService
    from src.services.stats_service import StatsService

_LOGGER = logging.getLogger(__name__)

_DEFAULT_SCHEMA_PATH = (
    Path(__file__).resolve().parents[3]
    / "specs"
    / "001-parques-distribuido"
    / "contracts"
    / "events.schema.json"
)

_PUBLIC_EVENTS = frozenset({"auth.register", "auth.login"})

EventHandler = Callable[[str, dict[str, Any], "EventDispatcher"], None]
DisconnectHandler = Callable[[str], None]
LogoutHook = Callable[[str, str], None]


class OutgoingEnvelopeError(RuntimeError):
    """Raised when a server-generated envelope violates the outgoing JSON schema."""


def _load_envelope_validators(
    schema_path: Path,
) -> tuple[
    jsonschema.Draft202012Validator,
    jsonschema.Draft202012Validator,
    frozenset[str],
]:
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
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
    valid_client_events = frozenset(
        schema["$defs"]["ClientToServerEnvelope"]["properties"]["event"]["enum"]
    )
    return (
        jsonschema.Draft202012Validator(incoming_schema),
        jsonschema.Draft202012Validator(outgoing_schema),
        valid_client_events,
    )


class EventDispatcher:
    """Central event router enforcing Session Guard, schema contracts, and error handling."""

    def __init__(
        self,
        registry: ConnectionRegistry,
        *,
        auth_service: AuthService | None = None,
        schema_path: Path | None = None,
        validate_outgoing: bool = True,
    ) -> None:
        self._registry = registry
        self._auth_service = auth_service
        self._lock = RLock()
        self._local = threading.local()
        self._handlers: dict[str, tuple[EventHandler, bool]] = {}
        self._disconnect_handlers: list[DisconnectHandler] = []
        self._logout_hooks: list[LogoutHook] = []
        self._validate_outgoing = validate_outgoing
        (
            self._incoming_validator,
            self._outgoing_validator,
            self._valid_client_events,
        ) = _load_envelope_validators(schema_path or _DEFAULT_SCHEMA_PATH)

    def set_auth_service(self, auth_service: AuthService) -> None:
        """Attach or update the AuthService used by the centralized Session Guard."""
        with self._lock:
            self._auth_service = auth_service

    @property
    def current_session(self) -> ClientSession | None:
        """Return the active ClientSession validated for the current thread's dispatch."""
        return getattr(self._local, "session", None)

    def register_handler(
        self,
        event_name: str,
        handler: EventHandler,
        *,
        requires_auth: bool = True,
    ) -> None:
        """Associate an incoming event name with its handler and auth requirement."""
        with self._lock:
            self._handlers[event_name] = (handler, requires_auth)

    def get_handler(self, event_name: str) -> EventHandler | None:
        """Return the currently registered handler for event_name, if any."""
        with self._lock:
            entry = self._handlers.get(event_name)
            return entry[0] if entry is not None else None

    def register_disconnect_handler(self, handler: DisconnectHandler) -> None:
        """Register a listener notified whenever a client socket disconnects."""
        with self._lock:
            self._disconnect_handlers.append(handler)

    def register_logout_hook(self, hook: LogoutHook) -> None:
        """Register a listener invoked after auth.logout completes (order-independent)."""
        with self._lock:
            self._logout_hooks.append(hook)

    def notify_logout_hooks(self, user_id: str, socket_id: str) -> None:
        """Notify registered post-logout hooks safely."""
        with self._lock:
            hooks = list(self._logout_hooks)
        for hook in hooks:
            hook(user_id, socket_id)

    def handle_disconnect(self, socket_id: str) -> None:
        """Notify registered disconnect listeners safely."""
        with self._lock:
            listeners = list(self._disconnect_handlers)
        for listener in listeners:
            try:
                listener(socket_id)
            except Exception:
                _LOGGER.exception(
                    "Unhandled exception in disconnect listener for %s", socket_id
                )

    def validate_incoming(self, envelope: dict[str, Any]) -> None:
        """Validate an incoming client envelope against ClientToServerEnvelope."""
        self._incoming_validator.validate(envelope)

    def _build_envelope(
        self,
        *,
        event: str,
        delivery: str,
        payload: dict[str, Any],
        room_id: str | None = None,
        request_id: str | None = None,
    ) -> dict[str, Any]:
        envelope: dict[str, Any] = {
            "event": event,
            "delivery": delivery,
            "timestamp_ms": now_ms(),
            "request_id": request_id,
            "payload": payload,
        }
        if room_id is not None:
            envelope["room_id"] = room_id
        if self._validate_outgoing:
            try:
                self._outgoing_validator.validate(envelope)
            except jsonschema.ValidationError as exc:
                _LOGGER.exception(
                    "Outgoing envelope failed schema validation for event=%r delivery=%r",
                    event,
                    delivery,
                )
                raise OutgoingEnvelopeError(
                    f"Outgoing envelope failed schema validation for event '{event}'."
                ) from exc
        return envelope

    def send_unicast(
        self,
        socket_id: str,
        event: str,
        payload: dict[str, Any],
        *,
        request_id: str | None = None,
    ) -> bool:
        """Build and send a private unicast event to one connected client."""
        envelope = self._build_envelope(
            event=event,
            delivery="unicast",
            payload=payload,
            request_id=request_id,
        )
        return self._registry.unicast(socket_id, envelope)

    def send_broadcast(
        self,
        event: str,
        payload: dict[str, Any],
        *,
        room_id: str = "global",
        request_id: str | None = None,
        target_ids: Iterable[str] | None = None,
    ) -> int:
        """Build and broadcast a shared event to connected room clients."""
        envelope = self._build_envelope(
            event=event,
            delivery="broadcast",
            payload=payload,
            room_id=room_id,
            request_id=request_id,
        )
        return self._registry.broadcast(envelope, target_ids=target_ids)

    def send_error(
        self,
        socket_id: str,
        code: ErrorCode,
        message: str,
        *,
        related_event: str | None = None,
        request_id: str | None = None,
    ) -> bool:
        """Emit a contract-compliant unicast server.error event."""
        payload: dict[str, Any] = {
            "code": code.value,
            "message": message,
        }
        if related_event is not None:
            payload["related_event"] = related_event
        return self.send_unicast(
            socket_id=socket_id,
            event="server.error",
            payload=payload,
            request_id=request_id,
        )

    def dispatch(self, socket_id: str, envelope: dict[str, Any]) -> None:
        """Enforce Session Guard, validate schema, route, and protect with Global Exception Handler."""
        raw_req_id = envelope.get("request_id") if isinstance(envelope, dict) else None
        request_id = raw_req_id if isinstance(raw_req_id, str) else None
        raw_event = envelope.get("event") if isinstance(envelope, dict) else None
        event_name = raw_event if isinstance(raw_event, str) else None

        try:
            if not isinstance(envelope, dict) or event_name not in self._valid_client_events:
                self.validate_incoming(envelope)

            with self._lock:
                entry = self._handlers.get(event_name) if event_name is not None else None
                auth_service = self._auth_service

            handler = entry[0] if entry is not None else None
            requires_auth = (
                entry[1]
                if entry is not None
                else (event_name not in _PUBLIC_EVENTS)
            )

            session: ClientSession | None = None
            if auth_service is not None and requires_auth:
                session = auth_service.validate_session(
                    envelope.get("session_token"),
                    socket_id=socket_id,
                )

            self.validate_incoming(envelope)
            validated_event: str = envelope["event"]
            if handler is None:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    f"No hay manejador registrado para el evento '{validated_event}'.",
                    related_event=validated_event,
                )

            self._local.session = session
            try:
                handler(socket_id, envelope, self)
            finally:
                self._local.session = None
        except DomainError as exc:
            self.send_error(
                socket_id,
                exc.code,
                exc.message,
                related_event=exc.related_event or event_name,
                request_id=request_id,
            )
        except jsonschema.ValidationError as exc:
            _LOGGER.debug(
                "Schema validation failed for event=%r request_id=%r: %s",
                event_name,
                request_id,
                exc.message,
            )
            self.send_error(
                socket_id,
                ErrorCode.INVALID_PAYLOAD,
                "Formato o datos de evento inválidos.",
                related_event=event_name,
                request_id=request_id,
            )
        except OutgoingEnvelopeError:
            self.send_error(
                socket_id,
                ErrorCode.INVALID_PAYLOAD,
                "Error interno del servidor al procesar la solicitud.",
                related_event=event_name,
                request_id=request_id,
            )
        except Exception:
            _LOGGER.exception(
                "Unhandled error while dispatching event=%r request_id=%r",
                event_name,
                request_id,
            )
            self.send_error(
                socket_id,
                ErrorCode.INVALID_PAYLOAD,
                "Error interno del servidor al procesar la solicitud.",
                related_event=event_name,
                request_id=request_id,
            )


def _require_current_session(disp: EventDispatcher) -> ClientSession:
    session = disp.current_session
    if session is None:
        raise DomainError(
            ErrorCode.UNAUTHENTICATED,
            "Debes iniciar sesión para continuar.",
        )
    return session


def register_us1_handlers(
    dispatcher: EventDispatcher,
    auth_service: AuthService,
    room_service: RoomService,
) -> None:
    """Bind US1 authentication and global waiting-room events onto EventDispatcher (T022)."""
    dispatcher.set_auth_service(auth_service)

    def _broadcast_room_state(
        disp: EventDispatcher, request_id: str | None = None
    ) -> None:
        disp.send_broadcast(
            event="room.state_updated",
            payload=room_service.state_payload(),
            request_id=request_id,
        )

    def handle_register(
        socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        payload = envelope["payload"]
        account = auth_service.register(payload["username"], payload["password"])
        disp.send_unicast(
            socket_id=socket_id,
            event="auth.registered",
            payload={"user_id": account.user_id, "username": account.username},
            request_id=envelope.get("request_id"),
        )

    def handle_login(
        socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        payload = envelope["payload"]
        session = auth_service.login(
            payload["username"], payload["password"], socket_id=socket_id
        )
        disp.send_unicast(
            socket_id=socket_id,
            event="auth.authenticated",
            payload={
                "session_token": session.session_token,
                "user_id": session.user_id,
                "username": session.username,
            },
            request_id=envelope.get("request_id"),
        )

    def handle_logout(
        socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = auth_service.logout(
            envelope.get("session_token"), socket_id=socket_id
        )
        removed = room_service.remove_if_present_waiting(session.user_id)
        request_id = envelope.get("request_id")
        disp.send_unicast(
            socket_id=socket_id,
            event="auth.logged_out",
            payload={"username": session.username},
            request_id=request_id,
        )
        if removed:
            _broadcast_room_state(disp, request_id=request_id)
        disp.notify_logout_hooks(session.user_id, socket_id)

    def handle_room_join(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        room_service.join_room(session.user_id, session.username)
        _broadcast_room_state(disp, request_id=envelope.get("request_id"))

    def handle_room_leave(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        room_service.leave_room(session.user_id)
        _broadcast_room_state(disp, request_id=envelope.get("request_id"))

    def handle_room_select_color(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        room_service.select_color(session.user_id, envelope["payload"]["color"])
        _broadcast_room_state(disp, request_id=envelope.get("request_id"))

    def handle_waiting_disconnect(socket_id: str) -> None:
        removed = False
        with room_service.lock:
            if room_service.room.status is not RoomStatus.WAITING:
                return
            session = auth_service.revoke_by_socket(socket_id)
            if (
                session is not None
                and auth_service.get_session_by_user_id(session.user_id) is None
            ):
                removed = room_service.remove_if_present_waiting(session.user_id)
        if removed:
            _broadcast_room_state(dispatcher)

    dispatcher.register_handler("auth.register", handle_register, requires_auth=False)
    dispatcher.register_handler("auth.login", handle_login, requires_auth=False)
    dispatcher.register_handler("auth.logout", handle_logout)
    dispatcher.register_handler("room.join", handle_room_join)
    dispatcher.register_handler("room.leave", handle_room_leave)
    dispatcher.register_handler("room.select_color", handle_room_select_color)
    dispatcher.register_disconnect_handler(handle_waiting_disconnect)


def register_us2_handlers(
    dispatcher: EventDispatcher,
    match_service: MatchService,
) -> None:
    """Bind US2 match lifecycle, Berkeley sync, and turn-action events onto EventDispatcher (T033)."""

    def handle_start_match(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        match_service.start_match(
            session.user_id, request_id=envelope.get("request_id")
        )

    def handle_sync_client_time(
        socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        _require_current_session(disp)
        payload = envelope["payload"]
        match_service.submit_sync_time(
            socket_id,
            sync_id=payload["sync_id"],
            client_time_ms=payload["client_time_ms"],
            request_id=envelope.get("request_id"),
        )

    def handle_roll_initial(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        match_service.roll_initial(
            session.user_id, request_id=envelope.get("request_id")
        )

    def handle_roll_dice(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        match_service.roll_dice(
            session.user_id, request_id=envelope.get("request_id")
        )

    def handle_move_token(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        match_service.move_token(
            session.user_id,
            moves=envelope["payload"]["moves"],
            request_id=envelope.get("request_id"),
        )

    def handle_jail_choice(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        payload = envelope["payload"]
        match_service.jail_choice(
            session.user_id,
            choice=payload["choice"],
            move=payload.get("move"),
            request_id=envelope.get("request_id"),
        )

    def handle_crown_token(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        match_service.crown_token(
            session.user_id,
            token_id=envelope["payload"]["token_id"],
            request_id=envelope.get("request_id"),
        )

    dispatcher.register_logout_hook(
        lambda user_id, socket_id: match_service.handle_user_disconnect(
            user_id, socket_id=socket_id
        )
    )

    dispatcher.register_handler("room.start_match", handle_start_match)
    dispatcher.register_handler("time.sync_client_time", handle_sync_client_time)
    dispatcher.register_handler("match.roll_initial", handle_roll_initial)
    dispatcher.register_handler("match.roll_dice", handle_roll_dice)
    dispatcher.register_handler("match.move_token", handle_move_token)
    dispatcher.register_handler("match.jail_choice", handle_jail_choice)
    dispatcher.register_handler("match.crown_token", handle_crown_token)
    dispatcher.register_disconnect_handler(match_service.handle_disconnect)


def register_us4_handlers(
    dispatcher: EventDispatcher,
    room_service: RoomService,
) -> None:
    """Bind US4 autonomous Bot lobby management events onto EventDispatcher (T043)."""

    def handle_add_bot(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        room_service.add_bot(
            session.user_id,
            color=envelope["payload"].get("color"),
        )
        disp.send_broadcast(
            event="room.state_updated",
            payload=room_service.state_payload(),
            request_id=envelope.get("request_id"),
        )

    def handle_remove_bot(
        _socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        room_service.remove_bot(
            session.user_id,
            participant_id=envelope["payload"]["participant_id"],
        )
        disp.send_broadcast(
            event="room.state_updated",
            payload=room_service.state_payload(),
            request_id=envelope.get("request_id"),
        )

    dispatcher.register_handler("room.add_bot", handle_add_bot)
    dispatcher.register_handler("room.remove_bot", handle_remove_bot)


def register_us5_handlers(
    dispatcher: EventDispatcher,
    stats_service: StatsService,
) -> None:
    """Bind US5 private statistics query events onto EventDispatcher (T048)."""

    def handle_stats_query(
        socket_id: str, envelope: dict[str, Any], disp: EventDispatcher
    ) -> None:
        session = _require_current_session(disp)
        payload = envelope["payload"]
        stats_payload = stats_service.query_stats(
            session.user_id,
            target_username=payload.get("target_username"),
        )
        disp.send_unicast(
            socket_id=socket_id,
            event="stats.response",
            payload=stats_payload,
            request_id=envelope.get("request_id"),
        )

    dispatcher.register_handler("stats.query", handle_stats_query)
