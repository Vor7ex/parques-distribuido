"""Autonomous server-side Bot player reusing HeuristicRecommender (T043)."""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import TYPE_CHECKING

from src.ai.recommender import HeuristicRecommender
from src.domain.entities import GameRoom, MoveRecommendation

if TYPE_CHECKING:
    from src.services.match_service import MatchService


class BotPlayer:
    """Chooses and executes legal Parqués turns autonomously on behalf of Bot participants."""

    def __init__(
        self,
        *,
        recommender: HeuristicRecommender | None = None,
        delay_seconds: float = 0.7,
    ) -> None:
        if delay_seconds < 0:
            raise ValueError("delay_seconds must be non-negative")
        self._recommender = (
            recommender if recommender is not None else HeuristicRecommender()
        )
        self._delay_seconds = float(delay_seconds)

    @property
    def delay_seconds(self) -> float:
        """Pause duration before each autonomous Bot action."""
        return self._delay_seconds

    def choose_recommendation(
        self,
        room: GameRoom,
        bot_id: str,
        *,
        dice: tuple[int, int] | None = None,
    ) -> MoveRecommendation | None:
        """Select the top heuristic play for bot_id in the current room state."""
        return self._recommender.recommend(room, bot_id, dice=dice)

    def schedule(self, callback: Callable[[], None]) -> threading.Timer:
        """Schedule a daemon timer to run callback after delay_seconds."""
        timer = threading.Timer(self._delay_seconds, callback)
        timer.daemon = True
        timer.start()
        return timer

    def execute_turn(
        self,
        match_service: MatchService,
        room: GameRoom,
        bot_id: str,
        *,
        dice: tuple[int, int] | None = None,
    ) -> bool:
        """Execute the Bot's decided action through MatchService; returns False if none legal."""
        rec = self.choose_recommendation(room, bot_id, dice=dice)
        if rec is None:
            return False

        if rec.action_kind == "CROWN":
            match_service.crown_token(
                bot_id,
                token_id=rec.moves[0].token_id,
                request_id=None,
            )
            return True

        if rec.action_kind == "JAIL_EXIT_ALL":
            match_service.jail_choice(
                bot_id,
                choice="EXIT_ALL",
                request_id=None,
            )
            return True

        if rec.action_kind == "JAIL_EXIT_ONE_AND_MOVE":
            board_step = rec.moves[-1]
            match_service.jail_choice(
                bot_id,
                choice="EXIT_ONE_AND_MOVE",
                move={
                    "token_id": board_step.token_id,
                    "to_node_id": board_step.to_node,
                },
                request_id=None,
            )
            return True

        match_service.move_token(
            bot_id,
            moves=[
                {"token_id": step.token_id, "to_node_id": step.to_node}
                for step in rec.moves
            ],
            request_id=None,
        )
        return True
