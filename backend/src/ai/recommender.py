"""Deterministic 1-ply heuristic move recommender over the 101-node Parqués graph (T042)."""

from __future__ import annotations

from dataclasses import dataclass
from uuid import uuid4

from src.domain.board_graph import BoardGraph
from src.domain.constants import STEPS_TO_META, format_token_ref
from src.domain.entities import GameRoom, MoveRecommendation, Participant, PlannedStep, Token
from src.domain.enums import NodeType, TurnPhase

_MAX_THREAT_DISTANCE = 12

# Exact 2-dice single-turn reachability probabilities P(d1 == d or d2 == d or d1 + d2 == d)
# for rivals with >= 2 active onboard tokens (can split or sum dice).
_PROB_TWO_OR_MORE_TOKENS: dict[int, float] = {
    1: 11.0 / 36.0,
    2: 12.0 / 36.0,
    3: 13.0 / 36.0,
    4: 14.0 / 36.0,
    5: 15.0 / 36.0,
    6: 16.0 / 36.0,
    7: 6.0 / 36.0,
    8: 5.0 / 36.0,
    9: 4.0 / 36.0,
    10: 3.0 / 36.0,
    11: 2.0 / 36.0,
    12: 1.0 / 36.0,
}

# Exact 2-dice sum probabilities P(d1 + d2 == d) when a rival has only 1 active onboard token.
_PROB_ONE_TOKEN: dict[int, float] = {
    1: 0.0,
    2: 1.0 / 36.0,
    3: 2.0 / 36.0,
    4: 3.0 / 36.0,
    5: 4.0 / 36.0,
    6: 5.0 / 36.0,
    7: 6.0 / 36.0,
    8: 5.0 / 36.0,
    9: 4.0 / 36.0,
    10: 3.0 / 36.0,
    11: 2.0 / 36.0,
    12: 1.0 / 36.0,
}

_W_META = 1000.0
_W_CAPTURE = 700.0
_W_CAPTURE_VICTIM_STEP = 0.5
_W_JAIL_EXIT = 450.0
_W_HOME_ENTRY = 350.0
_W_SAFE_ENTRY = 180.0
_W_SAFE_UNDER_THREAT_BONUS = 220.0
_W_THREAT_PROB_PENALTY = 300.0
_W_LEAVE_SAFE_TO_THREAT_PENALTY = 60.0
_W_CROWN_SAVED_STEP = 2.0
_W_PROGRESS_STEP = 2.0
_W_PROGRESS_POS = 0.5


@dataclass(frozen=True, slots=True)
class _CandidateAction:
    action_kind: str
    moves: list[PlannedStep]


@dataclass(frozen=True, slots=True)
class _EvaluatedCandidate:
    action: _CandidateAction
    score: float
    justification: str


class HeuristicRecommender:
    """Evaluates all legal 1-ply moves on BoardGraph and justifies the top choice in Spanish."""

    def __init__(self, graph: BoardGraph | None = None) -> None:
        self._graph = graph if graph is not None else BoardGraph()

    def recommend(
        self,
        room: GameRoom,
        participant_id: str,
        *,
        dice: tuple[int, ...] | None = None,
    ) -> MoveRecommendation | None:
        """Return the highest-scoring MoveRecommendation for participant_id, or None if no legal play."""
        actor = room.find_participant(participant_id)
        if actor is None or actor.color is None:
            return None

        resolved_dice = dice if dice is not None else room.pending_dice
        if room.turn_phase is TurnPhase.WAIT_CROWN_CHOICE:
            # RulesEngine clears room.pending_dice on the 3rd pair; accept explicit dice or fallback.
            crown_dice = resolved_dice if resolved_dice is not None else (1, 1)
            candidates = self._enumerate_crown_candidates(actor)
            effective_dice = crown_dice
        elif room.turn_phase is TurnPhase.WAIT_ACTION:
            if resolved_dice is None:
                return None
            candidates = self._enumerate_action_candidates(actor, resolved_dice)
            effective_dice = resolved_dice
        else:
            return None

        if not candidates:
            return None

        threat_cache: dict[tuple[str, frozenset[tuple[str, int]]], float] = {}
        best: _EvaluatedCandidate | None = None
        for candidate in candidates:
            evaluated = self._evaluate_candidate(room, actor, candidate, threat_cache)
            if best is None or self._is_better(evaluated, best):
                best = evaluated

        assert best is not None
        return MoveRecommendation(
            recommendation_id=f"rec-{uuid4().hex[:12]}",
            participant_id=actor.participant_id,
            dice=effective_dice,
            action_kind=best.action.action_kind,
            moves=best.action.moves,
            justification=best.justification,
            score=round(best.score, 4),
        )

    def _enumerate_crown_candidates(
        self, actor: Participant
    ) -> list[_CandidateAction]:
        return [
            _CandidateAction(
                action_kind="CROWN",
                moves=[
                    PlannedStep(
                        token_id=tok.token_id,
                        from_node=tok.node_id,
                        to_node="META",
                        steps=0,
                    )
                ],
            )
            for tok in actor.tokens
            if not tok.is_finished
        ]

    def _enumerate_action_candidates(
        self, actor: Participant, dice: tuple[int, ...]
    ) -> list[_CandidateAction]:
        assert actor.color is not None
        onboard = [
            tok
            for tok in actor.tokens
            if not tok.is_finished and not tok.node_id.startswith("JAIL_")
        ]
        if len(dice) == 1:
            die = dice[0]
            single_candidates: list[_CandidateAction] = []
            for tok in onboard:
                to_node = self._graph.advance(tok.node_id, actor.color, die)
                if to_node is not None:
                    single_candidates.append(
                        _CandidateAction(
                            action_kind="MOVE_SINGLE",
                            moves=[
                                PlannedStep(
                                    token_id=tok.token_id,
                                    from_node=tok.node_id,
                                    to_node=to_node,
                                    steps=die,
                                )
                            ],
                        )
                    )
            return single_candidates

        d1, d2 = dice
        jailed = [tok for tok in actor.tokens if tok.node_id.startswith("JAIL_")]

        # Regla #3: pairs with 1 in jail & onboard use EXIT_ONE_AND_MOVE when legal; 2+ in jail use EXIT_ALL.
        if d1 == d2 and 1 <= len(jailed) <= 3:
            salida = self._graph.salida_for(actor.color)
            exit_all = _CandidateAction(
                action_kind="JAIL_EXIT_ALL",
                moves=[
                    PlannedStep(
                        token_id=tok.token_id,
                        from_node=tok.node_id,
                        to_node=salida,
                        steps=0,
                    )
                    for tok in jailed
                ],
            )
            if len(jailed) == 1 and onboard:
                jail_tok = jailed[0]
                one_and_move: list[_CandidateAction] = []
                for tok in onboard:
                    to_node = self._graph.advance(tok.node_id, actor.color, d1)
                    if to_node is not None:
                        one_and_move.append(
                            _CandidateAction(
                                action_kind="JAIL_EXIT_ONE_AND_MOVE",
                                moves=[
                                    PlannedStep(
                                        token_id=jail_tok.token_id,
                                        from_node=jail_tok.node_id,
                                        to_node=salida,
                                        steps=0,
                                    ),
                                    PlannedStep(
                                        token_id=tok.token_id,
                                        from_node=tok.node_id,
                                        to_node=to_node,
                                        steps=d1,
                                    ),
                                ],
                            )
                        )
                if one_and_move:
                    return one_and_move
            return [exit_all]

        if not onboard:
            return []

        candidates: list[_CandidateAction] = []
        total_steps = d1 + d2
        for tok in onboard:
            to_node = self._graph.advance(tok.node_id, actor.color, total_steps)
            if to_node is not None:
                candidates.append(
                    _CandidateAction(
                        action_kind="MOVE_SUM",
                        moves=[
                            PlannedStep(
                                token_id=tok.token_id,
                                from_node=tok.node_id,
                                to_node=to_node,
                                steps=total_steps,
                            )
                        ],
                    )
                )

        if len(onboard) >= 2:
            die_pairings = ((d1, d2),) if d1 == d2 else ((d1, d2), (d2, d1))
            seen_splits: set[tuple[tuple[int, str], tuple[int, str]]] = set()
            for step_a, step_b in die_pairings:
                for tok_a in onboard:
                    to_a = self._graph.advance(tok_a.node_id, actor.color, step_a)
                    if to_a is None:
                        continue
                    for tok_b in onboard:
                        if tok_b.token_id == tok_a.token_id:
                            continue
                        to_b = self._graph.advance(tok_b.node_id, actor.color, step_b)
                        if to_b is None:
                            continue
                        key = tuple(
                            sorted(
                                ((tok_a.token_id, to_a), (tok_b.token_id, to_b))
                            )
                        )
                        if key in seen_splits:
                            continue
                        seen_splits.add(key)
                        candidates.append(
                            _CandidateAction(
                                action_kind="MOVE_SPLIT",
                                moves=[
                                    PlannedStep(
                                        token_id=tok_a.token_id,
                                        from_node=tok_a.node_id,
                                        to_node=to_a,
                                        steps=step_a,
                                    ),
                                    PlannedStep(
                                        token_id=tok_b.token_id,
                                        from_node=tok_b.node_id,
                                        to_node=to_b,
                                        steps=step_b,
                                    ),
                                ],
                            )
                        )

        if candidates:
            return candidates

        # Fallback MOVE_SINGLE only when neither MOVE_SUM nor MOVE_SPLIT has any legal play.
        distinct_dice = (d1,) if d1 == d2 else (d1, d2)
        for tok in onboard:
            for die in distinct_dice:
                to_node = self._graph.advance(tok.node_id, actor.color, die)
                if to_node is not None:
                    candidates.append(
                        _CandidateAction(
                            action_kind="MOVE_SINGLE",
                            moves=[
                                PlannedStep(
                                    token_id=tok.token_id,
                                    from_node=tok.node_id,
                                    to_node=to_node,
                                    steps=die,
                                )
                            ],
                        )
                    )
        return candidates

    def _evaluate_candidate(
        self,
        room: GameRoom,
        actor: Participant,
        candidate: _CandidateAction,
        threat_cache: dict[tuple[str, frozenset[tuple[str, int]]], float],
    ) -> _EvaluatedCandidate:
        assert actor.color is not None
        if candidate.action_kind == "CROWN":
            step = candidate.moves[0]
            tok = actor.tokens[step.token_id]
            saved_steps = STEPS_TO_META - max(0, tok.steps_from_salida)
            threat_before = self._threat_at(
                room, actor, tok.node_id, frozenset(), threat_cache
            )
            score = (
                _W_META
                + saved_steps * _W_CROWN_SAVED_STEP
                + threat_before * _W_THREAT_PROB_PENALTY
            )
            justification = (
                f"Corona directamente la ficha {format_token_ref(tok.token_id)} en META tras lograr 3 pares consecutivos."
            )
            return _EvaluatedCandidate(candidate, score, justification)

        # Collect distinct captured rival tokens across all final destination nodes.
        captured_victims: dict[tuple[str, int], Token] = {}
        for step in candidate.moves:
            can_capture_step = self._graph.can_capture_on(
                step.to_node
            ) or step.from_node.startswith("JAIL_")
            if not can_capture_step:
                continue
            for other in room.participants:
                if (
                    other.participant_id == actor.participant_id
                    or other.color is actor.color
                    or other.connection_status != "CONNECTED"
                ):
                    continue
                for vtok in other.tokens:
                    if vtok.node_id == step.to_node:
                        captured_victims[(other.participant_id, vtok.token_id)] = vtok

        captured_keys = frozenset(captured_victims.keys())
        move_by_token = {step.token_id: step for step in candidate.moves}

        # Global board risk delta across all 4 tokens of actor (before vs after).
        risk_before = 0.0
        risk_after = 0.0
        for tok in actor.tokens:
            if tok.is_finished or tok.node_id.startswith("JAIL_"):
                continue
            risk_before += self._threat_at(
                room, actor, tok.node_id, frozenset(), threat_cache
            )
            after_node = (
                move_by_token[tok.token_id].to_node
                if tok.token_id in move_by_token
                else tok.node_id
            )
            risk_after += self._threat_at(
                room, actor, after_node, captured_keys, threat_cache
            )

        meta_count = 0
        jail_exits = 0
        home_entries = 0
        safe_entries = 0
        safe_under_threat = 0
        left_safe_into_threat = 0
        progress_score = 0.0

        meta_step: PlannedStep | None = None
        capture_step: PlannedStep | None = None
        home_step: PlannedStep | None = None
        safe_step: PlannedStep | None = None
        escape_step: PlannedStep | None = None
        best_advance_step: PlannedStep | None = None
        best_advance_new_steps = -1

        for step in candidate.moves:
            tok = actor.tokens[step.token_id]
            from_type = self._graph.get_node(step.from_node).node_type
            to_type = self._graph.get_node(step.to_node).node_type

            if step.to_node == "META":
                meta_count += 1
                if meta_step is None:
                    meta_step = step

            if from_type is NodeType.JAIL:
                jail_exits += 1
            else:
                new_steps = tok.steps_from_salida + step.steps
                progress_score += (
                    step.steps * _W_PROGRESS_STEP + new_steps * _W_PROGRESS_POS
                )
                if new_steps > best_advance_new_steps:
                    best_advance_new_steps = new_steps
                    best_advance_step = step

            if (
                capture_step is None
                and (
                    self._graph.can_capture_on(step.to_node)
                    or step.from_node.startswith("JAIL_")
                )
                and any(v.node_id == step.to_node for v in captured_victims.values())
            ):
                capture_step = step

            if from_type is not NodeType.HOME_LANE and to_type is NodeType.HOME_LANE:
                home_entries += 1
                if home_step is None:
                    home_step = step

            if from_type is NodeType.ORDINARY and to_type in (
                NodeType.SEGURO,
                NodeType.SALIDA,
            ):
                safe_entries += 1
                if safe_step is None:
                    safe_step = step
                if (
                    self._threat_at(
                        room, actor, step.from_node, frozenset(), threat_cache
                    )
                    > 0.0
                ):
                    safe_under_threat += 1

            threat_before_tok = self._threat_at(
                room, actor, step.from_node, frozenset(), threat_cache
            )
            threat_after_tok = self._threat_at(
                room, actor, step.to_node, captured_keys, threat_cache
            )
            if (
                escape_step is None
                and threat_before_tok > 0.0
                and threat_after_tok < threat_before_tok
            ):
                escape_step = step

            if (
                from_type in (NodeType.SEGURO, NodeType.SALIDA)
                and to_type is NodeType.ORDINARY
                and threat_after_tok > 0.0
            ):
                left_safe_into_threat += 1

        capture_score = sum(
            _W_CAPTURE + max(0, v.steps_from_salida) * _W_CAPTURE_VICTIM_STEP
            for v in captured_victims.values()
        )
        risk_delta_score = (risk_before - risk_after) * _W_THREAT_PROB_PENALTY

        total_score = (
            meta_count * _W_META
            + capture_score
            + jail_exits * _W_JAIL_EXIT
            + home_entries * _W_HOME_ENTRY
            + safe_entries * _W_SAFE_ENTRY
            + safe_under_threat * _W_SAFE_UNDER_THREAT_BONUS
            + risk_delta_score
            - left_safe_into_threat * _W_LEAVE_SAFE_TO_THREAT_PENALTY
            + progress_score
        )

        justification = self._build_justification(
            candidate=candidate,
            victims_count=len(captured_victims),
            meta_step=meta_step,
            capture_step=capture_step,
            jail_exits=jail_exits,
            home_step=home_step,
            safe_step=safe_step,
            safe_under_threat=safe_under_threat,
            escape_step=escape_step,
            best_advance_step=best_advance_step,
        )
        return _EvaluatedCandidate(candidate, total_score, justification)

    def _threat_at(
        self,
        room: GameRoom,
        actor: Participant,
        node_id: str,
        captured_keys: frozenset[tuple[str, int]],
        cache: dict[tuple[str, frozenset[tuple[str, int]]], float],
    ) -> float:
        node = self._graph.get_node(node_id)
        if node.node_type is not NodeType.ORDINARY:
            return 0.0

        cache_key = (node_id, captured_keys)
        cached = cache.get(cache_key)
        if cached is not None:
            return cached

        total_prob = 0.0
        for other in room.participants:
            if (
                other.participant_id == actor.participant_id
                or other.color is None
                or other.color is actor.color
                or other.connection_status != "CONNECTED"
            ):
                continue

            active_rival_tokens = [
                tok
                for tok in other.tokens
                if (other.participant_id, tok.token_id) not in captured_keys
                and not tok.is_finished
                and not tok.node_id.startswith("JAIL_")
            ]
            if not active_rival_tokens:
                continue

            prob_table = (
                _PROB_TWO_OR_MORE_TOKENS
                if len(active_rival_tokens) >= 2
                else _PROB_ONE_TOKEN
            )
            for rtok in active_rival_tokens:
                # Only external-ring rivals can threaten an ORDINARY ring square; walking step-by-step
                # automatically stops following the ring if the rival branches into HOME_<COLOR>_0.
                if not rtok.node_id.startswith("TRACK_"):
                    continue
                cur = rtok.node_id
                for distance in range(1, _MAX_THREAT_DISTANCE + 1):
                    nxt = self._graph.next_node(cur, other.color)
                    if nxt is None or not nxt.startswith("TRACK_"):
                        break
                    if nxt == node_id:
                        total_prob += prob_table[distance]
                        break
                    cur = nxt

        cache[cache_key] = total_prob
        return total_prob

    def _build_justification(
        self,
        *,
        candidate: _CandidateAction,
        victims_count: int,
        meta_step: PlannedStep | None,
        capture_step: PlannedStep | None,
        jail_exits: int,
        home_step: PlannedStep | None,
        safe_step: PlannedStep | None,
        safe_under_threat: int,
        escape_step: PlannedStep | None,
        best_advance_step: PlannedStep | None,
    ) -> str:
        if meta_step is not None and capture_step is not None:
            return (
                f"Corona la ficha {format_token_ref(meta_step.token_id)} en META y captura "
                f"{victims_count} ficha(s) rival(es) en {capture_step.to_node}."
            )
        if meta_step is not None:
            if candidate.action_kind == "JAIL_EXIT_ONE_AND_MOVE":
                return (
                    f"Saca 1 ficha de la cárcel y corona la ficha {format_token_ref(meta_step.token_id)} en META."
                )
            return f"Corona la ficha {format_token_ref(meta_step.token_id)} directamente en META."

        if capture_step is not None:
            plural = "ficha rival" if victims_count == 1 else "fichas rivales"
            if candidate.action_kind == "JAIL_EXIT_ONE_AND_MOVE":
                return (
                    f"Saca 1 ficha de la cárcel y captura {victims_count} {plural} "
                    f"en {capture_step.to_node}."
                )
            return (
                f"Captura {victims_count} {plural} en {capture_step.to_node} "
                f"avanzando {capture_step.steps} casillas."
            )

        if candidate.action_kind == "JAIL_EXIT_ALL":
            return (
                f"Saca {jail_exits} ficha(s) de la cárcel a SALIDA y conserva el turno."
            )
        if candidate.action_kind == "JAIL_EXIT_ONE_AND_MOVE":
            board_step = candidate.moves[-1]
            return (
                f"Saca 1 ficha de la cárcel y avanza la ficha {format_token_ref(board_step.token_id)} "
                f"hasta {board_step.to_node}."
            )

        if home_step is not None:
            return (
                f"Ingresa la ficha {format_token_ref(home_step.token_id)} a su pasillo seguro "
                f"({home_step.to_node})."
            )

        if safe_step is not None:
            if safe_under_threat > 0:
                return (
                    f"Protege la ficha {format_token_ref(safe_step.token_id)} en zona segura "
                    f"({safe_step.to_node}) evitando amenaza rival."
                )
            return (
                f"Asegura la ficha {format_token_ref(safe_step.token_id)} en {safe_step.to_node}."
            )

        if escape_step is not None:
            return (
                f"Aleja la ficha {format_token_ref(escape_step.token_id)} de una zona de amenaza "
                f"hasta {escape_step.to_node}."
            )

        target = best_advance_step or candidate.moves[0]
        return (
            f"Avanza la ficha {format_token_ref(target.token_id)} hasta {target.to_node} "
            f"sumando progreso hacia META."
        )

    def _is_better(
        self, candidate: _EvaluatedCandidate, current_best: _EvaluatedCandidate
    ) -> bool:
        if candidate.score != current_best.score:
            return candidate.score > current_best.score
        cand_key = (
            min(s.token_id for s in candidate.action.moves),
            candidate.action.action_kind,
            tuple((s.token_id, s.to_node) for s in candidate.action.moves),
        )
        best_key = (
            min(s.token_id for s in current_best.action.moves),
            current_best.action.action_kind,
            tuple((s.token_id, s.to_node) for s in current_best.action.moves),
        )
        return cand_key < best_key
