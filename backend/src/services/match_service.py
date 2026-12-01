"""Match lifecycle orchestration, Berkeley sync, turn timers, and persistence (T033)."""

from __future__ import annotations

import logging
import threading
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from src.ai.bot_player import BotPlayer
from src.ai.recommender import HeuristicRecommender
from src.domain.clock import now_ms, synced_now_ms
from src.domain.constants import format_token_ref
from src.domain.entities import GameRoom, MatchParticipantRecord, MatchRecord, Participant
from src.domain.enums import ErrorCode, RoomStatus, TurnPhase
from src.domain.exceptions import DomainError
from src.domain.rules_engine import MoveOutcome, RulesEngine
from src.domain.turn_semaphore import TurnSemaphore, TurnTimer, pass_turn_on_timeout
from src.repositories.base import MatchRepository, UserRepository
from src.services.auth_service import AuthService
from src.services.room_service import RoomService
from src.sync.berkeley import BerkeleyCoordinator

if TYPE_CHECKING:
    from src.network.dispatcher import EventDispatcher

_LOGGER = logging.getLogger(__name__)

_COLOR_LABELS_ES: dict[str, str] = {
    "RED": "Rojo",
    "YELLOW": "Amarillo",
    "BLUE": "Azul",
    "GREEN": "Verde",
}


class MatchService:
    """Coordinates US2 match flow: Berkeley sync, initial roll, turns, rules, and match persistence."""

    def __init__(
        self,
        *,
        user_repo: UserRepository,
        match_repo: MatchRepository,
        auth_service: AuthService,
        room_service: RoomService,
        dispatcher: EventDispatcher,
        rules_engine: RulesEngine | None = None,
        recommender: HeuristicRecommender | None = None,
        bot_player: BotPlayer | None = None,
        berkeley_coordinator: BerkeleyCoordinator | None = None,
        turn_semaphore: TurnSemaphore | None = None,
        turn_timer: TurnTimer | None = None,
        turn_timeout_seconds: float = 60.0,
        berkeley_timeout_ms: int = 1_500,
        berkeley_max_skew_ms: int = 5_000,
    ) -> None:
        self._user_repo = user_repo
        self._match_repo = match_repo
        self._auth_service = auth_service
        self._room_service = room_service
        self._dispatcher = dispatcher
        self._rules = rules_engine if rules_engine is not None else RulesEngine()
        self._recommender = (
            recommender
            if recommender is not None
            else HeuristicRecommender(graph=self._rules.graph)
        )
        self._bot_player = (
            bot_player
            if bot_player is not None
            else BotPlayer(recommender=self._recommender, delay_seconds=0.7)
        )
        self._berkeley = (
            berkeley_coordinator
            if berkeley_coordinator is not None
            else BerkeleyCoordinator(
                timeout_ms=berkeley_timeout_ms,
                max_skew_ms=berkeley_max_skew_ms,
            )
        )
        self._semaphore = turn_semaphore if turn_semaphore is not None else TurnSemaphore()
        self._turn_timer = (
            turn_timer
            if turn_timer is not None
            else TurnTimer(default_timeout_seconds=turn_timeout_seconds)
        )
        self._turn_timeout_seconds = float(turn_timeout_seconds)
        self._berkeley_timeout_ms = berkeley_timeout_ms

        self._active_sync_id: str | None = None
        self._sync_sockets: list[str] = []
        self._berkeley_timer: threading.Timer | None = None
        self._bot_timer: threading.Timer | None = None
        self._draining_bot_initial_rolls: bool = False
        self._captures_by_participant: dict[str, int] = {}
        self._disconnected_tokens_in_meta: dict[str, int] = {}
        self._turn_generation: int = 0
        self._is_shutdown: bool = False

    @property
    def room_service(self) -> RoomService:
        """Expose underlying RoomService."""
        return self._room_service

    def _cancel_bot_timer_locked(self) -> None:
        if self._bot_timer is not None:
            self._bot_timer.cancel()
            self._bot_timer = None

    def _reset_active_timers_locked(self) -> None:
        self._cancel_berkeley_timer_locked()
        self._cancel_bot_timer_locked()
        if self._active_sync_id is not None:
            self._berkeley.cancel_round(self._active_sync_id)
        self._active_sync_id = None
        self._sync_sockets = []
        self._turn_generation += 1
        self._turn_timer.cancel()
        self._semaphore.force_release()

    def shutdown(self) -> None:
        """Cancel active Berkeley and turn timers cleanly during server shutdown."""
        with self._room_service.lock:
            self._is_shutdown = True
            self._reset_active_timers_locked()
            self._berkeley.clear()

    def start_match(self, requester_user_id: str, *, request_id: str | None = None) -> None:
        """Validate start preconditions, lock the global room, and initiate Berkeley sync."""
        with self._room_service.lock:
            room = self._room_service.validate_can_start(requester_user_id)
            room.status = RoomStatus.SYNCING
            room.match_id = str(uuid4())
            self._rules.initialize_match_state(room)
            self._captures_by_participant = {
                p.participant_id: 0 for p in room.participants
            }
            self._disconnected_tokens_in_meta.clear()

            human_sockets: list[str] = []
            for participant in room.participants:
                if not participant.is_bot and participant.connection_status == "CONNECTED":
                    session = self._auth_service.get_session_by_user_id(
                        participant.participant_id
                    )
                    if session is not None:
                        human_sockets.append(session.socket_id)

            self._dispatcher.send_broadcast(
                event="room.state_updated",
                payload=self._room_service.state_payload(),
                request_id=request_id,
            )

            round_state = self._berkeley.start_round(
                human_sockets, server_t0_ms=now_ms()
            )
            self._active_sync_id = round_state.sync_id
            self._sync_sockets = list(human_sockets)

            if not human_sockets:
                self._finalize_berkeley_locked(
                    round_state.sync_id, request_id=request_id
                )
                return

            self._cancel_berkeley_timer_locked()
            timer = threading.Timer(
                self._berkeley_timeout_ms / 1_000.0,
                self._on_berkeley_timeout,
                args=(round_state.sync_id,),
            )
            timer.daemon = True
            self._berkeley_timer = timer
            timer.start()

            for sock_id in human_sockets:
                self._dispatcher.send_unicast(
                    socket_id=sock_id,
                    event="time.sync_request",
                    payload={
                        "sync_id": round_state.sync_id,
                        "server_t0_ms": round_state.server_t0_ms,
                    },
                    request_id=request_id,
                )

    def submit_sync_time(
        self,
        socket_id: str,
        *,
        sync_id: str,
        client_time_ms: int,
        request_id: str | None = None,
    ) -> None:
        """Record a client's Berkeley timestamp and finalize once all clients report."""
        with self._room_service.lock:
            room = self._room_service.room
            if room.status is not RoomStatus.SYNCING or self._active_sync_id != sync_id:
                raise DomainError(
                    ErrorCode.INVALID_PHASE,
                    "No active Berkeley synchronization round accepts samples right now.",
                    related_event="time.sync_client_time",
                )
            all_received = self._berkeley.record_sample(
                sync_id,
                socket_id=socket_id,
                client_time_ms=client_time_ms,
                server_t1_ms=now_ms(),
            )
            if all_received and self._active_sync_id == sync_id:
                self._finalize_berkeley_locked(sync_id, request_id=request_id)

    def _on_berkeley_timeout(self, sync_id: str) -> None:
        with self._room_service.lock:
            if self._active_sync_id != sync_id:
                return
            try:
                self._finalize_berkeley_locked(sync_id, request_id=None)
            except Exception:
                _LOGGER.exception(
                    "Unhandled error during Berkeley sync timeout for sync_id=%s",
                    sync_id,
                )

    def _cancel_berkeley_timer_locked(self) -> None:
        if self._berkeley_timer is not None:
            self._berkeley_timer.cancel()
            self._berkeley_timer = None

    def _finalize_berkeley_locked(
        self, sync_id: str, *, request_id: str | None
    ) -> None:
        self._cancel_berkeley_timer_locked()
        self._active_sync_id = None
        target_sockets = list(self._sync_sockets)
        self._sync_sockets = []

        room = self._room_service.room
        now = now_ms()
        result = self._berkeley.finalize(sync_id, server_now_ms=now)
        room.synced_epoch_offset_ms = result.server_offset_ms
        room.started_at_ms = result.synced_epoch_ms

        for sock_id, offset_ms in result.client_offsets_ms.items():
            self._auth_service.update_clock_offset(sock_id, offset_ms)

        for sock_id in target_sockets:
            offset_ms = result.client_offsets_ms.get(sock_id, result.server_offset_ms)
            rtt_ms = result.rtts_ms.get(sock_id, self._berkeley_timeout_ms)
            self._dispatcher.send_unicast(
                socket_id=sock_id,
                event="time.sync_adjustment",
                payload={
                    "sync_id": sync_id,
                    "offset_ms": offset_ms,
                    "synced_epoch_ms": result.synced_epoch_ms,
                    "rtt_ms": rtt_ms,
                },
                request_id=request_id if sock_id in result.client_offsets_ms else None,
            )

        room.status = RoomStatus.INITIAL_ROLL
        room.turn_phase = TurnPhase.WAIT_INITIAL_ROLL
        assert room.match_id is not None
        assert room.started_at_ms is not None
        self._dispatcher.send_broadcast(
            event="match.started",
            payload={
                "match_id": room.match_id,
                "started_at_ms": room.started_at_ms,
                "phase": "INITIAL_ROLL",
                "turn_order": list(room.turn_order),
                "tokens_snapshot": self._tokens_snapshot(room),
            },
            request_id=request_id,
        )
        self._drain_bot_initial_rolls_locked(room)

    def roll_initial(
        self, participant_id: str, *, request_id: str | None = None
    ) -> None:
        """Execute an initial 2-dice roll and start the winner's turn once resolved."""
        with self._room_service.lock:
            room = self._room_service.room
            outcome = self._rules.roll_initial(room, participant_id)
            self._dispatcher.send_broadcast(
                event="match.initial_roll_result",
                payload={
                    "participant_id": outcome.participant_id,
                    "display_name": outcome.display_name,
                    "dice": list(outcome.dice),
                    "total": outcome.total,
                    "tie_break_round": outcome.tie_break_round,
                    "pending_participants": list(outcome.pending_participants),
                    "winner_participant_id": outcome.winner_participant_id,
                },
                request_id=request_id,
            )

            if outcome.winner_participant_id is not None:
                self._activate_turn_locked(
                    room,
                    outcome.winner_participant_id,
                    reason="INITIAL_WINNER",
                    request_id=request_id,
                )
            elif not self._draining_bot_initial_rolls:
                self._drain_bot_initial_rolls_locked(room)

    def _drain_bot_initial_rolls_locked(self, room: GameRoom) -> None:
        self._draining_bot_initial_rolls = True
        try:
            while room.status is RoomStatus.INITIAL_ROLL and not self._is_shutdown:
                pending = self._rules.pending_initial_participants(room)
                if not pending:
                    break
                pending_parts = [room.find_participant(pid) for pid in pending]
                if any(p is not None and not p.is_bot for p in pending_parts):
                    break
                next_bot = next(
                    (p for p in pending_parts if p is not None and p.is_bot), None
                )
                if next_bot is None:
                    break
                self.roll_initial(next_bot.participant_id, request_id=None)
        finally:
            self._draining_bot_initial_rolls = False

    def roll_dice(
        self, participant_id: str, *, request_id: str | None = None
    ) -> None:
        """Roll centralized dice for the active participant and broadcast turn/board updates."""
        with self._room_service.lock:
            room = self._room_service.room
            outcome = self._rules.roll_dice(room, participant_id)
            actor = room.find_participant(participant_id)
            assert actor is not None
            if len(outcome.dice) == 1:
                die = outcome.dice[0]
                if not outcome.has_legal_moves:
                    notice = f"{actor.display_name} sacó un {die} y se pasa de la meta."
                else:
                    notice = f"{actor.display_name} sacó un {die}."
            else:
                notice = (
                    f"{actor.display_name} lanzó ({outcome.dice[0]}-{outcome.dice[1]})."
                )
            self._dispatcher.send_broadcast(
                event="match.dice_rolled",
                payload={
                    "participant_id": outcome.participant_id,
                    "is_bot": outcome.is_bot,
                    "dice": list(outcome.dice),
                    "is_pair": outcome.is_pair,
                    "consecutive_pairs": outcome.consecutive_pairs,
                    "jail_attempts_left": outcome.jail_attempts_left,
                    "has_legal_moves": outcome.has_legal_moves,
                    "turn_phase": outcome.turn_phase.value,
                    "notice_text": notice,
                },
                request_id=request_id,
            )

            if outcome.auto_exited_tokens:
                if outcome.auto_exit_captures:
                    self._captures_by_participant[outcome.participant_id] = (
                        self._captures_by_participant.get(outcome.participant_id, 0)
                        + len(outcome.auto_exit_captures)
                    )
                    exit_notice = (
                        f"¡{actor.display_name} salió de la cárcel y capturó "
                        f"{len(outcome.auto_exit_captures)} ficha(s) rival(es) en su salida!"
                    )
                else:
                    exit_notice = (
                        f"{actor.display_name} sacó sus fichas de la cárcel con pares."
                    )
                self._dispatcher.send_broadcast(
                    event="match.board_updated",
                    payload={
                        "actor_participant_id": outcome.participant_id,
                        "is_bot": outcome.is_bot,
                        "action_kind": "JAIL_EXIT_ALL",
                        "moved_tokens": outcome.auto_exited_tokens,
                        "captures": outcome.auto_exit_captures,
                        "tokens_snapshot": self._tokens_snapshot(room),
                        "notice_text": exit_notice,
                    },
                    request_id=request_id,
                )
                self._activate_turn_locked(
                    room,
                    outcome.participant_id,
                    reason="PAIRS_RETAIN",
                    request_id=request_id,
                )
            elif outcome.next_participant_id is not None:
                self._activate_turn_locked(
                    room,
                    outcome.next_participant_id,
                    reason=outcome.turn_reason or "NO_LEGAL_MOVES",
                    request_id=request_id,
                )
            elif actor.is_bot:
                self._schedule_bot_step_locked(room, actor.participant_id)
            elif outcome.has_legal_moves:
                self._emit_move_recommendation_locked(
                    room,
                    actor,
                    dice=outcome.dice,
                    request_id=request_id,
                )

    def _emit_move_recommendation_locked(
        self,
        room: GameRoom,
        actor: Participant,
        *,
        dice: tuple[int, ...],
        request_id: str | None,
    ) -> None:
        rec = self._recommender.recommend(room, actor.participant_id, dice=dice)
        if rec is None:
            return
        session = self._auth_service.get_session_by_user_id(actor.participant_id)
        if session is None:
            return
        self._dispatcher.send_unicast(
            socket_id=session.socket_id,
            event="match.move_recommendation",
            payload={
                "recommendation_id": rec.recommendation_id,
                "dice": list(rec.dice),
                "action_kind": rec.action_kind,
                "suggested_moves": [
                    {
                        "token_id": step.token_id,
                        "from_node_id": step.from_node,
                        "to_node_id": step.to_node,
                        "steps": step.steps,
                    }
                    for step in rec.moves
                ],
                "justification": rec.justification,
            },
            request_id=request_id,
        )

    def jail_choice(
        self,
        participant_id: str,
        *,
        choice: str,
        move: dict[str, Any] | None = None,
        request_id: str | None = None,
    ) -> None:
        """Apply EXIT_ALL or EXIT_ONE_AND_MOVE and broadcast updates."""
        with self._room_service.lock:
            room = self._room_service.room
            outcome = self._rules.apply_jail_choice(
                room, participant_id, choice=choice, move=move
            )
            self._finalize_move_outcome_locked(room, outcome, request_id=request_id)

    def move_token(
        self,
        participant_id: str,
        *,
        moves: list[dict[str, Any]],
        request_id: str | None = None,
    ) -> None:
        """Validate and execute token movement(s) and broadcast updates."""
        with self._room_service.lock:
            room = self._room_service.room
            outcome = self._rules.apply_move_token(room, participant_id, moves)
            self._finalize_move_outcome_locked(room, outcome, request_id=request_id)

    def crown_token(
        self,
        participant_id: str,
        *,
        token_id: int,
        request_id: str | None = None,
    ) -> None:
        """Crown an unfinished token after 3 consecutive pairs and broadcast updates."""
        with self._room_service.lock:
            room = self._room_service.room
            outcome = self._rules.apply_crown_token(
                room, participant_id, token_id=token_id
            )
            self._finalize_move_outcome_locked(room, outcome, request_id=request_id)

    def _finalize_move_outcome_locked(
        self,
        room: GameRoom,
        outcome: MoveOutcome,
        *,
        request_id: str | None,
    ) -> None:
        if outcome.captures:
            self._captures_by_participant[outcome.actor_participant_id] = (
                self._captures_by_participant.get(outcome.actor_participant_id, 0)
                + len(outcome.captures)
            )
        actor = room.find_participant(outcome.actor_participant_id)
        actor_name = actor.display_name if actor is not None else outcome.actor_participant_id
        self._dispatcher.send_broadcast(
            event="match.board_updated",
            payload={
                "actor_participant_id": outcome.actor_participant_id,
                "is_bot": outcome.is_bot,
                "action_kind": outcome.action_kind,
                "moved_tokens": outcome.moved_tokens,
                "captures": outcome.captures,
                "tokens_snapshot": self._tokens_snapshot(room),
                "notice_text": self._build_move_notice(actor_name, outcome),
            },
            request_id=request_id,
        )

        if outcome.winner_participant_id is not None:
            self._complete_match_locked(
                room,
                winner_participant_id=outcome.winner_participant_id,
                finish_reason="FOUR_TOKENS_META",
                request_id=request_id,
            )
            return

        if outcome.turn_retained:
            self._activate_turn_locked(
                room,
                outcome.actor_participant_id,
                reason="PAIRS_RETAIN",
                request_id=request_id,
            )
        elif outcome.next_participant_id is not None:
            self._activate_turn_locked(
                room,
                outcome.next_participant_id,
                reason=outcome.turn_reason,
                request_id=request_id,
            )

    def _activate_turn_locked(
        self,
        room: GameRoom,
        participant_id: str,
        *,
        reason: str,
        request_id: str | None,
    ) -> None:
        participant = room.find_participant(participant_id)
        assert participant is not None and participant.color is not None

        self._semaphore.force_release()
        self._semaphore.try_acquire(participant_id)
        self._cancel_bot_timer_locked()
        self._turn_generation += 1
        generation = self._turn_generation

        if participant.is_bot:
            room.turn_deadline_ms = None
            self._turn_timer.cancel()
        else:
            synced_now = synced_now_ms(room.synced_epoch_offset_ms)
            room.turn_deadline_ms = self._turn_timer.compute_deadline_ms(
                synced_now, timeout_seconds=self._turn_timeout_seconds
            )
            match_id = room.match_id
            self._turn_timer.arm(
                timeout_seconds=self._turn_timeout_seconds,
                callback=lambda m=match_id, g=generation: self._on_turn_timeout(m, g),
            )

        color_label = _COLOR_LABELS_ES.get(participant.color.value, participant.color.value)
        self._dispatcher.send_broadcast(
            event="match.turn_changed",
            payload={
                "active_participant_id": participant.participant_id,
                "active_color": participant.color.value,
                "turn_phase": room.turn_phase.value,
                "turn_deadline_ms": room.turn_deadline_ms,
                "jail_attempts_left": room.jail_attempts_left,
                "consecutive_pairs": room.consecutive_pairs,
                "reason": reason,
                "notice_text": f"Turno de {participant.display_name} ({color_label}).",
            },
            request_id=request_id,
        )
        if participant.is_bot and not self._is_shutdown:
            self._schedule_bot_step_locked(room, participant.participant_id)

    def _schedule_bot_step_locked(self, room: GameRoom, bot_id: str) -> None:
        if self._is_shutdown or room.status is not RoomStatus.IN_PROGRESS:
            return
        self._cancel_bot_timer_locked()
        self._turn_generation += 1
        generation = self._turn_generation
        match_id = room.match_id
        self._bot_timer = self._bot_player.schedule(
            lambda m=match_id, g=generation, b=bot_id: self._on_bot_step(m, g, b)
        )

    def _on_bot_step(
        self, expected_match_id: str | None, expected_generation: int, bot_id: str
    ) -> None:
        with self._room_service.lock:
            if self._is_shutdown:
                return
            room = self._room_service.room
            if (
                room.status is not RoomStatus.IN_PROGRESS
                or room.match_id != expected_match_id
                or self._turn_generation != expected_generation
                or not room.turn_order
                or room.turn_order[room.active_turn_index] != bot_id
            ):
                return

            try:
                if room.turn_phase is TurnPhase.WAIT_ROLL:
                    self.roll_dice(bot_id, request_id=None)
                    return

                if room.turn_phase in (
                    TurnPhase.WAIT_ACTION,
                    TurnPhase.WAIT_CROWN_CHOICE,
                ):
                    if not self._bot_player.execute_turn(self, room, bot_id):
                        _LOGGER.warning(
                            "Bot %s had no recommended play in phase %s; passing turn.",
                            bot_id,
                            room.turn_phase.value,
                        )
                        next_id = self._rules.advance_turn_after_disconnect(room)
                        self._activate_turn_locked(
                            room,
                            next_id,
                            reason="NO_LEGAL_MOVES",
                            request_id=None,
                        )
            except Exception:
                _LOGGER.exception(
                    "Unhandled error during bot step for bot_id=%s match_id=%s",
                    bot_id,
                    expected_match_id,
                )

    def _on_turn_timeout(self, expected_match_id: str | None, expected_generation: int) -> None:
        with self._room_service.lock:
            room = self._room_service.room
            if (
                room.status is not RoomStatus.IN_PROGRESS
                or room.match_id != expected_match_id
                or self._turn_generation != expected_generation
            ):
                return

            try:
                synced_now = synced_now_ms(room.synced_epoch_offset_ms)
                next_id = pass_turn_on_timeout(
                    room,
                    now_ms=synced_now,
                    timer=self._turn_timer,
                    semaphore=self._semaphore,
                    timeout_seconds=self._turn_timeout_seconds,
                )
                self._activate_turn_locked(
                    room,
                    next_id,
                    reason="TIMEOUT",
                    request_id=None,
                )
            except Exception:
                _LOGGER.exception(
                    "Unhandled error during turn timeout for match_id=%s",
                    expected_match_id,
                )

    def handle_disconnect(self, socket_id: str) -> None:
        """Handle abrupt or clean socket disconnection in waiting room or active match (RF-09, RNF-02)."""
        with self._room_service.lock:
            session = self._auth_service.revoke_by_socket(socket_id)
            if session is None or self._is_shutdown:
                return
            if self._auth_service.get_session_by_user_id(session.user_id) is not None:
                return
            self._handle_user_disconnect_locked(session.user_id, socket_id=socket_id)

    def handle_user_disconnect(
        self, user_id: str, *, socket_id: str | None = None
    ) -> None:
        """Handle explicit logout or disconnection of user_id during an active match."""
        with self._room_service.lock:
            if self._is_shutdown:
                return
            if self._auth_service.get_session_by_user_id(user_id) is not None:
                return
            self._handle_user_disconnect_locked(user_id, socket_id=socket_id)

    def _handle_user_disconnect_locked(
        self, user_id: str, *, socket_id: str | None
    ) -> None:
        room = self._room_service.room
        if room.status is RoomStatus.WAITING:
            if self._room_service.remove_if_present_waiting(user_id):
                self._dispatcher.send_broadcast(
                    event="room.state_updated",
                    payload=self._room_service.state_payload(),
                    request_id=None,
                )
            return

        if room.status is RoomStatus.FINISHED:
            return

        participant = room.find_participant(user_id)
        if participant is None or participant.connection_status == "DISCONNECTED":
            return

        removed_tokens = [
            {"token_id": tok.token_id, "from_node_id": tok.node_id}
            for tok in participant.tokens
        ]
        self._disconnected_tokens_in_meta[participant.participant_id] = sum(
            1 for tok in participant.tokens if tok.is_finished
        )
        participant.connection_status = "DISCONNECTED"
        participant.tokens = []

        new_host_id = self._room_service.reassign_host_if_needed()
        remaining_active = [
            p for p in room.participants if p.connection_status == "CONNECTED"
        ]

        self._dispatcher.send_broadcast(
            event="match.player_disconnected",
            payload={
                "disconnected_participant_id": participant.participant_id,
                "display_name": participant.display_name,
                "removed_tokens": removed_tokens,
                "new_host_user_id": new_host_id,
                "remaining_active_count": len(remaining_active),
                "notice_text": f"{participant.display_name} se desconectó; sus fichas fueron retiradas.",
            },
            request_id=None,
        )

        if len(remaining_active) == 1:
            self._reset_active_timers_locked()
            self._complete_match_locked(
                room,
                winner_participant_id=remaining_active[0].participant_id,
                finish_reason="DEFAULT_DISCONNECT",
                request_id=None,
            )
            return

        if not remaining_active or not any(not p.is_bot for p in remaining_active):
            self._reset_active_timers_locked()
            self._unlock_room_after_match_locked(room)
            self._dispatcher.send_broadcast(
                event="room.state_updated",
                payload=self._room_service.state_payload(),
                request_id=None,
            )
            return

        if room.status is RoomStatus.SYNCING:
            if socket_id is not None and socket_id in self._sync_sockets:
                self._sync_sockets = [s for s in self._sync_sockets if s != socket_id]
            if (
                self._active_sync_id is not None
                and socket_id is not None
                and self._berkeley.remove_expected_socket(
                    self._active_sync_id, socket_id
                )
            ):
                self._finalize_berkeley_locked(self._active_sync_id, request_id=None)
            return

        if room.status is RoomStatus.INITIAL_ROLL:
            winner_id = self._rules.handle_participant_disconnect_initial_roll(
                room, participant.participant_id
            )
            if winner_id is not None:
                self._activate_turn_locked(
                    room,
                    winner_id,
                    reason="INITIAL_WINNER",
                    request_id=None,
                )
            else:
                self._drain_bot_initial_rolls_locked(room)
            return

        if room.status is RoomStatus.IN_PROGRESS:
            was_active = bool(
                room.turn_order
                and room.turn_order[room.active_turn_index] == participant.participant_id
            )
            if was_active:
                self._turn_generation += 1
                self._turn_timer.cancel()
                self._semaphore.force_release()
                next_id = self._rules.advance_turn_after_disconnect(room)
                self._activate_turn_locked(
                    room,
                    next_id,
                    reason="DISCONNECT",
                    request_id=None,
                )

    def _complete_match_locked(
        self,
        room: GameRoom,
        *,
        winner_participant_id: str,
        finish_reason: str,
        request_id: str | None,
    ) -> None:
        self._turn_generation += 1
        self._turn_timer.cancel()
        self._semaphore.force_release()

        winner = room.find_participant(winner_participant_id)
        assert winner is not None and winner.color is not None
        match_id = room.match_id or str(uuid4())
        started_at_ms = room.started_at_ms if room.started_at_ms is not None else now_ms()
        ended_at_ms = max(
            started_at_ms, synced_now_ms(room.synced_epoch_offset_ms)
        )

        summary_payload: list[dict[str, Any]] = []
        participant_records: list[MatchParticipantRecord] = []

        for participant in room.participants:
            assert participant.color is not None
            tokens_in_meta = (
                self._disconnected_tokens_in_meta.get(participant.participant_id, 0)
                if participant.connection_status == "DISCONNECTED"
                else sum(1 for tok in participant.tokens if tok.is_finished)
            )
            captures_made = self._captures_by_participant.get(
                participant.participant_id, 0
            )
            if participant.participant_id == winner_participant_id:
                final_status = "WON"
            elif participant.connection_status == "DISCONNECTED":
                final_status = "DISCONNECTED"
            else:
                final_status = "LOST"

            summary_payload.append(
                {
                    "participant_id": participant.participant_id,
                    "display_name": participant.display_name,
                    "color": participant.color.value,
                    "is_bot": participant.is_bot,
                    "tokens_in_meta": tokens_in_meta,
                    "captures_made": captures_made,
                    "final_status": final_status,
                }
            )
            participant_records.append(
                MatchParticipantRecord(
                    match_id=match_id,
                    user_id=None if participant.is_bot else participant.participant_id,
                    display_name=participant.display_name,
                    color=participant.color,
                    is_bot=participant.is_bot,
                    tokens_in_meta=tokens_in_meta,
                    captures_made=captures_made,
                    final_status=final_status,
                )
            )

        match_record = MatchRecord(
            match_id=match_id,
            started_at_ms=started_at_ms,
            ended_at_ms=ended_at_ms,
            winner_user_id=None if winner.is_bot else winner.participant_id,
            winner_name=winner.display_name,
            winner_color=winner.color,
            finish_reason=finish_reason,
        )
        self._match_repo.save_match(match_record, participant_records)

        for participant in room.participants:
            if not participant.is_bot:
                self._user_repo.increment_stats(
                    participant.participant_id,
                    won=(participant.participant_id == winner_participant_id),
                )

        self._unlock_room_after_match_locked(room)

        self._dispatcher.send_broadcast(
            event="match.finished",
            payload={
                "match_id": match_id,
                "winner_participant_id": winner.participant_id,
                "winner_name": winner.display_name,
                "winner_color": winner.color.value,
                "finish_reason": finish_reason,
                "summary": summary_payload,
                "room_unlocked": True,
            },
            request_id=request_id,
        )
        self._dispatcher.send_broadcast(
            event="room.state_updated",
            payload=self._room_service.state_payload(),
            request_id=request_id,
        )

    def _unlock_room_after_match_locked(self, room: GameRoom) -> None:
        remaining: list[Participant] = []
        for participant in room.participants:
            if participant.connection_status == "CONNECTED":
                participant.tokens = []
                remaining.append(participant)
        if not any(not p.is_bot for p in remaining):
            remaining = []
        room.participants = remaining
        self._room_service.reassign_host_if_needed()
        room.status = RoomStatus.WAITING
        room.turn_order = []
        room.active_turn_index = 0
        room.turn_phase = TurnPhase.WAIT_INITIAL_ROLL
        room.turn_deadline_ms = None
        room.initial_rolls = {}
        room.pending_dice = None
        room.consecutive_pairs = 0
        room.jail_attempts_left = 0
        room.synced_epoch_offset_ms = 0
        room.match_id = None
        room.started_at_ms = None
        self._rules.clear_match_state(room)
        self._captures_by_participant.clear()
        self._disconnected_tokens_in_meta.clear()

    def _tokens_snapshot(self, room: GameRoom) -> list[dict[str, Any]]:
        snapshot: list[dict[str, Any]] = []
        for participant in room.participants:
            if participant.connection_status != "CONNECTED":
                continue
            for token in participant.tokens:
                snapshot.append(
                    {
                        "participant_id": participant.participant_id,
                        "token_id": token.token_id,
                        "color": token.owner_color.value,
                        "node_id": token.node_id,
                        "steps_from_salida": token.steps_from_salida,
                    }
                )
        return snapshot

    def _build_move_notice(self, actor_name: str, outcome: MoveOutcome) -> str:
        if outcome.action_kind == "CROWN":
            tok = outcome.moved_tokens[0]
            return f"{actor_name} coronó ficha {format_token_ref(tok['token_id'])} por 3 pares."
        if outcome.action_kind == "JAIL_EXIT_ALL":
            return f"{actor_name} sacó sus fichas de la cárcel."
        if outcome.action_kind == "JAIL_EXIT_ONE_AND_MOVE":
            moved = outcome.moved_tokens[-1]
            return (
                f"{actor_name} sacó una ficha y movió ficha "
                f"{format_token_ref(moved['token_id'])} a {moved['to_node_id']}."
            )
        if len(outcome.moved_tokens) == 2:
            m1, m2 = outcome.moved_tokens
            return (
                f"{actor_name} movió ficha {format_token_ref(m1['token_id'])} a {m1['to_node_id']} "
                f"y ficha {format_token_ref(m2['token_id'])} a {m2['to_node_id']}."
            )
        m = outcome.moved_tokens[0]
        return f"{actor_name} movió ficha {format_token_ref(m['token_id'])} a {m['to_node_id']}."
