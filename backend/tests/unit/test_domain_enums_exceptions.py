"""Unit tests for domain enums and DomainError base exception (T006)."""

import json
from pathlib import Path

import pytest

from src.domain.enums import (
    ErrorCode,
    NodeType,
    PlayerColor,
    RoomStatus,
    TurnPhase,
)
from src.domain.exceptions import DomainError

SCHEMA_PATH = (
    Path(__file__).resolve().parents[3]
    / "specs"
    / "001-parques-distribuido"
    / "contracts"
    / "events.schema.json"
)


def _load_events_schema() -> dict:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def test_player_color_values_and_rotation_order() -> None:
    """PlayerColor follows clockwise/rightward turn order and serializes as str."""
    colors = list(PlayerColor)

    assert [c.value for c in colors] == ["RED", "YELLOW", "BLUE", "GREEN"]
    assert all(isinstance(c, str) for c in colors)
    assert PlayerColor.RED == "RED"


def test_room_status_and_turn_phase_match_contracts() -> None:
    """RoomStatus and TurnPhase match the exact enums in events.schema.json."""
    schema = _load_events_schema()
    defs = schema["$defs"]

    assert [s.value for s in RoomStatus] == defs["RoomStatus"]["enum"]
    assert [p.value for p in TurnPhase] == defs["TurnPhase"]["enum"]
    assert all(isinstance(s, str) for s in RoomStatus)
    assert all(isinstance(p, str) for p in TurnPhase)


def test_node_type_values_match_data_model() -> None:
    """NodeType includes the 6 graph node categories from data-model.md."""
    expected = {"SALIDA", "SEGURO", "ORDINARY", "HOME_LANE", "JAIL", "META"}

    assert {n.value for n in NodeType} == expected
    assert len(NodeType) == len(expected)
    assert all(isinstance(n, str) for n in NodeType)


def test_error_code_matches_schema_contract() -> None:
    """ErrorCode matches server.error.payload.code enum 1:1 in events.schema.json."""
    schema = _load_events_schema()
    rules = schema["$defs"]["ServerToClientEnvelope"]["allOf"]
    server_error_rule = next(
        rule
        for rule in rules
        if rule.get("if", {})
        .get("properties", {})
        .get("event", {})
        .get("const")
        == "server.error"
    )
    schema_codes = server_error_rule["then"]["properties"]["payload"]["properties"][
        "code"
    ]["enum"]

    assert [c.value for c in ErrorCode] == schema_codes
    assert all(isinstance(c, str) for c in ErrorCode)


def test_domain_error_construction_and_attributes() -> None:
    """DomainError stores ErrorCode, message, optional related_event, and inherits Exception."""
    err = DomainError(ErrorCode.NOT_YOUR_TURN, "No es tu turno en este momento.")

    assert isinstance(err, Exception)
    assert err.code is ErrorCode.NOT_YOUR_TURN
    assert err.message == "No es tu turno en este momento."
    assert err.related_event is None
    assert str(err) == "No es tu turno en este momento."

    err_with_event = DomainError(
        code=ErrorCode.ILLEGAL_MOVE,
        message="Movimiento excede META.",
        related_event="match.move_token",
    )
    assert err_with_event.code is ErrorCode.ILLEGAL_MOVE
    assert err_with_event.related_event == "match.move_token"


def test_domain_error_validates_code_and_message() -> None:
    """DomainError rejects non-ErrorCode codes and blank messages."""
    with pytest.raises(TypeError):
        DomainError("NOT_YOUR_TURN", "Mensaje válido.")  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        DomainError(ErrorCode.INVALID_PAYLOAD, "")

    with pytest.raises(ValueError):
        DomainError(ErrorCode.INVALID_PAYLOAD, "   ")
