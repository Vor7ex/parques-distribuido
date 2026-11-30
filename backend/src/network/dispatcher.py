"""Event schema validation, unicast/broadcast routing, and Global Exception Handler (T012)."""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable, Iterable
from pathlib import Path
from threading import RLock
from typing import Any

import jsonschema

from src.domain.enums import ErrorCode
from src.domain.exceptions import DomainError
from src.network.client_thread import ConnectionRegistry

_LOGGER = logging.getLogger(__name__)

_DEFAULT_SCHEMA_PATH = (
    Path(__file__).resolve().parents[3]
    / "specs"
    / "001-parques-distribuido"
    / "contracts"
    / "events.schema.json"
)

EventHandler = Callable[[str, dict[str, Any], "EventDispatcher"], None]
DisconnectHandler = Callable[[str], None]


def _load_envelope_validators(
    schema_path: Path,
) -> tuple[jsonschema.Draft202012Validator, jsonschema.Draft202012Validator]:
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
    return (
        jsonschema.Draft202012Validator(incoming_schema),
        jsonschema.Draft202012Validator(outgoing_schema),
    )


class EventDispatcher:
    """Central event router enforcing schema contracts and centralized error handling."""

    def __init__(
        self,
        registry: ConnectionRegistry,
        *,
        schema_path: Path | None = None,
        validate_outgoing: bool = True,
    ) -> None:
        self._registry = registry
        self._lock = RLock()
        self._handlers: dict[str, EventHandler] = {}
        self._disconnect_handlers: list[DisconnectHandler] = []
        self._validate_outgoing = validate_outgoing
        self._incoming_validator, self._outgoing_validator = (
            _load_envelope_validators(schema_path or _DEFAULT_SCHEMA_PATH)
        )

    def register_handler(self, event_name: str, handler: EventHandler) -> None:
        """Associate an incoming event name with its handler callback."""
        with self._lock:
            self._handlers[event_name] = handler

    def register_disconnect_handler(self, handler: DisconnectHandler) -> None:
        """Register a listener notified whenever a client socket disconnects."""
        with self._lock:
            self._disconnect_handlers.append(handler)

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
            "timestamp_ms": time.time_ns() // 1_000_000,
            "request_id": request_id,
            "payload": payload,
        }
        if room_id is not None:
            envelope["room_id"] = room_id
        if self._validate_outgoing:
            self._outgoing_validator.validate(envelope)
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
        """Validate, route, and protect every incoming event with Global Exception Handler."""
        raw_req_id = envelope.get("request_id") if isinstance(envelope, dict) else None
        request_id = raw_req_id if isinstance(raw_req_id, str) else None
        raw_event = envelope.get("event") if isinstance(envelope, dict) else None
        event_name = raw_event if isinstance(raw_event, str) else None

        try:
            self.validate_incoming(envelope)
            validated_event: str = envelope["event"]
            with self._lock:
                handler = self._handlers.get(validated_event)
            if handler is None:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    f"No handler registered for event '{validated_event}'.",
                    related_event=validated_event,
                )
            handler(socket_id, envelope, self)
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
                "Invalid event envelope or payload.",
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
                "Internal server error while processing request.",
                related_event=event_name,
                request_id=request_id,
            )
