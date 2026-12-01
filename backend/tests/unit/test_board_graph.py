"""Unit tests for the 101-node directed Parqués board graph and adjacency lists (T026)."""

from __future__ import annotations

from collections import Counter

import pytest

from src.domain.board_graph import BoardEdge, BoardGraph, BoardNode
from src.domain.enums import NodeType, PlayerColor

ALL_COLORS = frozenset(PlayerColor)

SALIDA_BY_COLOR: dict[PlayerColor, str] = {
    PlayerColor.RED: "TRACK_00",
    PlayerColor.YELLOW: "TRACK_17",
    PlayerColor.BLUE: "TRACK_34",
    PlayerColor.GREEN: "TRACK_51",
}

TIP_SEGURO_BY_COLOR: dict[PlayerColor, str] = {
    PlayerColor.RED: "TRACK_63",
    PlayerColor.YELLOW: "TRACK_12",
    PlayerColor.BLUE: "TRACK_29",
    PlayerColor.GREEN: "TRACK_46",
}


def test_graph_contains_exact_101_nodes_and_category_distribution() -> None:
    """Directed graph has 68 track nodes, 28 home-lane nodes, 4 jails, and 1 META sink."""
    graph = BoardGraph()

    assert len(graph.nodes) == 101
    assert len(graph.adjacency) == 101

    for idx in range(68):
        node_id = f"TRACK_{idx:02d}"
        assert node_id in graph.nodes
        assert isinstance(graph.nodes[node_id], BoardNode)

    for color in PlayerColor:
        assert f"JAIL_{color.value}" in graph.nodes
        for step in range(7):
            assert f"HOME_{color.value}_{step}" in graph.nodes

    assert "META" in graph.nodes

    counts = Counter(node.node_type for node in graph.nodes.values())
    assert counts[NodeType.SALIDA] == 4
    assert counts[NodeType.SEGURO] == 8
    assert counts[NodeType.ORDINARY] == 56
    assert counts[NodeType.HOME_LANE] == 28
    assert counts[NodeType.JAIL] == 4
    assert counts[NodeType.META] == 1


def test_quadrant_layout_classifies_salidas_seguros_and_ordinary_cells() -> None:
    """Each of the 4x17 external quadrants matches SALIDA(0), SEGURO(7,12), and ORDINARY offsets."""
    graph = BoardGraph()
    quadrant_colors = [
        PlayerColor.RED,
        PlayerColor.YELLOW,
        PlayerColor.BLUE,
        PlayerColor.GREEN,
    ]

    for q, color in enumerate(quadrant_colors):
        for offset in range(17):
            idx = 17 * q + offset
            node = graph.get_node(f"TRACK_{idx:02d}")
            if offset == 0:
                assert node.node_type is NodeType.SALIDA
                assert node.is_safe is True
                assert node.owner_color is color
            elif offset in (7, 12):
                assert node.node_type is NodeType.SEGURO
                assert node.is_safe is True
                assert node.owner_color is None
            else:
                assert node.node_type is NodeType.ORDINARY
                assert node.is_safe is False
                assert node.owner_color is None


def test_jail_edges_and_meta_sink_properties() -> None:
    """Each JAIL_<COLOR> connects solely to its SALIDA; META is an absorbing sink node."""
    graph = BoardGraph()

    for color, salida_id in SALIDA_BY_COLOR.items():
        jail_id = f"JAIL_{color.value}"
        jail_node = graph.get_node(jail_id)
        assert jail_node.node_type is NodeType.JAIL
        assert jail_node.is_safe is True
        assert jail_node.owner_color is color
        assert graph.jail_for(color) == jail_id
        assert graph.salida_for(color) == salida_id

        edges = graph.edges_for(jail_id)
        assert len(edges) == 1
        edge = edges[0]
        assert isinstance(edge, BoardEdge)
        assert edge.target_node_id == salida_id
        assert edge.allowed_colors == frozenset({color})
        assert edge.edge_kind == "JAIL_EXIT"

    meta_node = graph.get_node("META")
    assert meta_node.node_type is NodeType.META
    assert meta_node.is_safe is True
    assert meta_node.owner_color is None
    assert graph.edges_for("META") == []


def test_color_conditioned_bifurcations_and_home_lane_edges() -> None:
    """Tip SEGURO nodes bifurcate by color into HOME_<COLOR>_0 vs ring continuation."""
    graph = BoardGraph()

    expected_ring_next = {
        "TRACK_63": (PlayerColor.RED, "HOME_RED_0", "TRACK_64"),
        "TRACK_12": (PlayerColor.YELLOW, "HOME_YELLOW_0", "TRACK_13"),
        "TRACK_29": (PlayerColor.BLUE, "HOME_BLUE_0", "TRACK_30"),
        "TRACK_46": (PlayerColor.GREEN, "HOME_GREEN_0", "TRACK_47"),
    }

    for tip_id, (home_color, home_entry_id, ring_next_id) in expected_ring_next.items():
        edges = graph.edges_for(tip_id)
        assert len(edges) == 2

        home_edges = [e for e in edges if e.edge_kind == "HOME_ENTRY"]
        normal_edges = [e for e in edges if e.edge_kind == "NORMAL"]
        assert len(home_edges) == 1
        assert len(normal_edges) == 1

        assert home_edges[0].target_node_id == home_entry_id
        assert home_edges[0].allowed_colors == frozenset({home_color})

        assert normal_edges[0].target_node_id == ring_next_id
        assert normal_edges[0].allowed_colors == (ALL_COLORS - {home_color})

    for idx in range(68):
        node_id = f"TRACK_{idx:02d}"
        if node_id in expected_ring_next:
            continue
        edges = graph.edges_for(node_id)
        assert len(edges) == 1
        assert edges[0].target_node_id == f"TRACK_{(idx + 1) % 68:02d}"
        assert edges[0].allowed_colors == ALL_COLORS
        assert edges[0].edge_kind == "NORMAL"

    for color in PlayerColor:
        for step in range(6):
            home_id = f"HOME_{color.value}_{step}"
            node = graph.get_node(home_id)
            assert node.node_type is NodeType.HOME_LANE
            assert node.is_safe is True
            assert node.owner_color is color
            edges = graph.edges_for(home_id)
            assert len(edges) == 1
            assert edges[0].target_node_id == f"HOME_{color.value}_{step + 1}"
            assert edges[0].allowed_colors == frozenset({color})
            assert edges[0].edge_kind == "HOME_STEP"

        last_home = f"HOME_{color.value}_6"
        edges = graph.edges_for(last_home)
        assert len(edges) == 1
        assert edges[0].target_node_id == "META"
        assert edges[0].allowed_colors == frozenset({color})
        assert edges[0].edge_kind == "GOAL_ENTRY"


@pytest.mark.parametrize("color", list(PlayerColor))
def test_exact_71_step_path_from_salida_to_meta_for_every_color(
    color: PlayerColor,
) -> None:
    """Every color traverses 63 ring steps, 7 home-lane steps, and 1 step into META (71 total)."""
    graph = BoardGraph()
    current = graph.salida_for(color)
    visited: list[str] = [current]

    for step in range(1, 72):
        nxt = graph.advance(current, color, 1)
        assert nxt is not None, f"{color.value} stalled before step {step} at {current}"
        visited.append(nxt)
        current = nxt

    assert len(visited) == 72
    assert visited[0] == SALIDA_BY_COLOR[color]
    assert visited[63] == TIP_SEGURO_BY_COLOR[color]
    assert visited[64:71] == [f"HOME_{color.value}_{i}" for i in range(7)]
    assert visited[71] == "META"
    assert graph.advance(SALIDA_BY_COLOR[color], color, 71) == "META"


def test_overshoot_meta_invalid_starts_and_capture_immunity() -> None:
    """Graph rejects overshooting META, blocks normal advance from JAIL/META, and flags capture safety."""
    graph = BoardGraph()

    assert graph.advance("HOME_RED_5", PlayerColor.RED, 2) == "META"
    assert graph.advance("HOME_RED_5", PlayerColor.RED, 3) is None
    assert graph.advance("HOME_BLUE_6", PlayerColor.BLUE, 1) == "META"
    assert graph.advance("HOME_BLUE_6", PlayerColor.BLUE, 2) is None
    assert graph.advance("META", PlayerColor.RED, 1) is None
    assert graph.advance("JAIL_RED", PlayerColor.RED, 1) is None

    assert graph.can_capture_on("TRACK_01") is True
    assert graph.can_capture_on("TRACK_00") is False
    assert graph.can_capture_on("TRACK_07") is False
    assert graph.can_capture_on("TRACK_12") is False
    assert graph.can_capture_on("HOME_RED_0") is False
    assert graph.can_capture_on("JAIL_RED") is False
    assert graph.can_capture_on("META") is False


def test_multistep_advance_crosses_bifurcation_and_ring_wrap() -> None:
    """Multi-step advance enters own HOME_LANE at tip SEGURO while rivals stay on the ring and wraps 67->00."""
    graph = BoardGraph()

    assert graph.advance("TRACK_61", PlayerColor.RED, 4) == "HOME_RED_1"
    assert graph.advance("TRACK_61", PlayerColor.YELLOW, 4) == "TRACK_65"
    assert graph.advance("TRACK_66", PlayerColor.BLUE, 3) == "TRACK_01"


def test_advance_boundary_inputs_and_unknown_node_errors() -> None:
    """advance handles steps=0, rejects negative steps, and get_node rejects unknown node IDs."""
    graph = BoardGraph()

    assert graph.advance("TRACK_10", PlayerColor.RED, 0) == "TRACK_10"
    with pytest.raises(ValueError):
        graph.advance("TRACK_10", PlayerColor.RED, -1)
    with pytest.raises(KeyError):
        graph.get_node("UNKNOWN_NODE")


def test_create_initial_tokens_builds_four_jailed_tokens() -> None:
    """create_initial_tokens produces 4 Token entities in JAIL_<COLOR> per data-model.md."""
    from src.domain.entities import Token

    graph = BoardGraph()
    for color in PlayerColor:
        tokens = graph.create_initial_tokens(color)
        assert len(tokens) == 4
        assert all(isinstance(t, Token) for t in tokens)
        assert [t.token_id for t in tokens] == [0, 1, 2, 3]
        assert all(t.owner_color is color for t in tokens)
        assert all(t.node_id == f"JAIL_{color.value}" for t in tokens)
        assert all(t.steps_from_salida == -1 for t in tokens)
        assert all(t.is_finished is False for t in tokens)
