"""Directed 101-node Parqués board graph and color-conditioned adjacency lists (T029)."""

from __future__ import annotations

from dataclasses import dataclass

from src.domain.entities import Token
from src.domain.enums import NodeType, PlayerColor

_QUADRANT_COLORS: tuple[PlayerColor, ...] = (
    PlayerColor.RED,
    PlayerColor.YELLOW,
    PlayerColor.BLUE,
    PlayerColor.GREEN,
)
_ALL_COLORS: frozenset[PlayerColor] = frozenset(_QUADRANT_COLORS)
_RING_SIZE = 68
_QUADRANT_SIZE = 17
_HOME_LANE_LENGTH = 7
_RING_STEPS_TO_TIP = 63

_SALIDA_BY_COLOR: dict[PlayerColor, str] = {
    color: f"TRACK_{q * _QUADRANT_SIZE:02d}" for q, color in enumerate(_QUADRANT_COLORS)
}
_JAIL_BY_COLOR: dict[PlayerColor, str] = {
    color: f"JAIL_{color.value}" for color in _QUADRANT_COLORS
}
_TIP_BIFURCATION_COLOR: dict[str, PlayerColor] = {
    f"TRACK_{(q * _QUADRANT_SIZE + _RING_STEPS_TO_TIP) % _RING_SIZE:02d}": color
    for q, color in enumerate(_QUADRANT_COLORS)
}


@dataclass(frozen=True, slots=True)
class BoardNode:
    """Single vertex in the 101-node directed Parqués graph."""

    node_id: str
    node_type: NodeType
    is_safe: bool
    owner_color: PlayerColor | None = None


@dataclass(frozen=True, slots=True)
class BoardEdge:
    """Directed color-conditioned edge connecting two board nodes."""

    target_node_id: str
    allowed_colors: frozenset[PlayerColor]
    edge_kind: str


class BoardGraph:
    """Authoritative 101-node directed board graph with adjacency lists."""

    def __init__(self) -> None:
        self.nodes: dict[str, BoardNode] = {}
        self.adjacency: dict[str, list[BoardEdge]] = {}
        self._build_graph()

    def _build_graph(self) -> None:
        self._build_external_ring()
        self._build_home_lanes()
        self._build_jails()
        self._build_meta()

    def _build_external_ring(self) -> None:
        for q, quadrant_color in enumerate(_QUADRANT_COLORS):
            for offset in range(_QUADRANT_SIZE):
                idx = q * _QUADRANT_SIZE + offset
                node_id = f"TRACK_{idx:02d}"
                if offset == 0:
                    node_type = NodeType.SALIDA
                    is_safe = True
                    owner_color: PlayerColor | None = quadrant_color
                elif offset in (7, 12):
                    node_type = NodeType.SEGURO
                    is_safe = True
                    owner_color = None
                else:
                    node_type = NodeType.ORDINARY
                    is_safe = False
                    owner_color = None

                self.nodes[node_id] = BoardNode(
                    node_id=node_id,
                    node_type=node_type,
                    is_safe=is_safe,
                    owner_color=owner_color,
                )

                next_track_id = f"TRACK_{(idx + 1) % _RING_SIZE:02d}"
                entry_color = _TIP_BIFURCATION_COLOR.get(node_id)
                if entry_color is not None:
                    self.adjacency[node_id] = [
                        BoardEdge(
                            target_node_id=f"HOME_{entry_color.value}_0",
                            allowed_colors=frozenset({entry_color}),
                            edge_kind="HOME_ENTRY",
                        ),
                        BoardEdge(
                            target_node_id=next_track_id,
                            allowed_colors=_ALL_COLORS - {entry_color},
                            edge_kind="NORMAL",
                        ),
                    ]
                else:
                    self.adjacency[node_id] = [
                        BoardEdge(
                            target_node_id=next_track_id,
                            allowed_colors=_ALL_COLORS,
                            edge_kind="NORMAL",
                        )
                    ]

    def _build_home_lanes(self) -> None:
        for color in _QUADRANT_COLORS:
            color_set = frozenset({color})
            for step in range(_HOME_LANE_LENGTH):
                node_id = f"HOME_{color.value}_{step}"
                self.nodes[node_id] = BoardNode(
                    node_id=node_id,
                    node_type=NodeType.HOME_LANE,
                    is_safe=True,
                    owner_color=color,
                )
                target_id = (
                    f"HOME_{color.value}_{step + 1}"
                    if step < _HOME_LANE_LENGTH - 1
                    else "META"
                )
                edge_kind = "HOME_STEP" if step < _HOME_LANE_LENGTH - 1 else "GOAL_ENTRY"
                self.adjacency[node_id] = [
                    BoardEdge(
                        target_node_id=target_id,
                        allowed_colors=color_set,
                        edge_kind=edge_kind,
                    )
                ]

    def _build_jails(self) -> None:
        for color in _QUADRANT_COLORS:
            jail_id = _JAIL_BY_COLOR[color]
            self.nodes[jail_id] = BoardNode(
                node_id=jail_id,
                node_type=NodeType.JAIL,
                is_safe=True,
                owner_color=color,
            )
            self.adjacency[jail_id] = [
                BoardEdge(
                    target_node_id=_SALIDA_BY_COLOR[color],
                    allowed_colors=frozenset({color}),
                    edge_kind="JAIL_EXIT",
                )
            ]

    def _build_meta(self) -> None:
        self.nodes["META"] = BoardNode(
            node_id="META",
            node_type=NodeType.META,
            is_safe=True,
            owner_color=None,
        )
        self.adjacency["META"] = []

    def get_node(self, node_id: str) -> BoardNode:
        """Return metadata for a node_id or raise KeyError if unknown."""
        return self.nodes[node_id]

    def edges_for(self, node_id: str) -> list[BoardEdge]:
        """Return a copy of the outgoing adjacency list for node_id."""
        return list(self.adjacency[node_id])

    def salida_for(self, color: PlayerColor) -> str:
        """Return the SALIDA node_id corresponding to color."""
        return _SALIDA_BY_COLOR[color]

    def jail_for(self, color: PlayerColor) -> str:
        """Return the JAIL node_id corresponding to color."""
        return _JAIL_BY_COLOR[color]

    def can_capture_on(self, node_id: str) -> bool:
        """Return True only when landing on node_id can capture rival tokens."""
        return self.get_node(node_id).node_type is NodeType.ORDINARY

    def next_node(self, node_id: str, color: PlayerColor) -> str | None:
        """Return the deterministic next node_id for normal movement, or None at META/JAIL."""
        self.get_node(node_id)
        for edge in self.adjacency[node_id]:
            if edge.edge_kind != "JAIL_EXIT" and color in edge.allowed_colors:
                return edge.target_node_id
        return None

    def advance(self, node_id: str, color: PlayerColor, steps: int) -> str | None:
        """Advance exactly `steps` normal edges for `color`, returning None if invalid or overshooting META."""
        if steps < 0:
            raise ValueError("steps must be non-negative")
        self.get_node(node_id)
        current = node_id
        for _ in range(steps):
            nxt = self.next_node(current, color)
            if nxt is None:
                return None
            current = nxt
        return current

    def create_initial_tokens(self, color: PlayerColor) -> list[Token]:
        """Create the 4 initial jailed Token entities for a participant color."""
        jail_id = self.jail_for(color)
        return [
            Token(
                token_id=token_id,
                owner_color=color,
                node_id=jail_id,
                steps_from_salida=-1,
                is_finished=False,
            )
            for token_id in range(4)
        ]
