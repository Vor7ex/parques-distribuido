"""Player history, global leaderboard, and win-probability statistics service (T048)."""

from __future__ import annotations

from typing import Any

from src.domain.enums import ErrorCode
from src.domain.exceptions import DomainError
from src.repositories.base import MatchRepository, UserRepository

_HISTORY_LIMIT = 10
_LEADERBOARD_LIMIT = 10


def _compute_win_rate_pct(matches_won: int, matches_played: int) -> float:
    """Compute win percentage rounded to 2 decimals, returning 0.0 for zero matches."""
    if matches_played <= 0:
        return 0.0
    return round((matches_won / matches_played) * 100.0, 2)


class StatsService:
    """Queries personal history, global Top 10 leaderboard, and win probability (RF-13)."""

    def __init__(
        self,
        user_repo: UserRepository,
        match_repo: MatchRepository,
    ) -> None:
        self._user_repo = user_repo
        self._match_repo = match_repo

    def query_stats(
        self,
        requester_user_id: str,
        *,
        target_username: str | None = None,
    ) -> dict[str, Any]:
        """Build the stats.response payload for an authenticated player."""
        if target_username is None:
            target_account = self._user_repo.get_by_id(requester_user_id)
            if target_account is None:
                raise DomainError(
                    ErrorCode.USER_NOT_FOUND,
                    "No se encontró la cuenta del jugador.",
                    related_event="stats.query",
                )
        else:
            if not isinstance(target_username, str) or not target_username.strip():
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "El nombre de usuario consultado no puede estar vacío.",
                    related_event="stats.query",
                )
            clean_target = target_username.strip()
            target_account = self._user_repo.get_by_username(clean_target)
            if target_account is None:
                raise DomainError(
                    ErrorCode.USER_NOT_FOUND,
                    f"El jugador '{clean_target}' no existe.",
                    related_event="stats.query",
                )

        history_rows = self._match_repo.get_user_history(
            requester_user_id, limit=_HISTORY_LIMIT
        )
        personal_history = [
            {
                "match_id": match_record.match_id,
                "ended_at_ms": match_record.ended_at_ms,
                "color": participant_record.color.value,
                "outcome": participant_record.final_status,
                "winner_name": match_record.winner_name,
                "tokens_in_meta": participant_record.tokens_in_meta,
            }
            for match_record, participant_record in history_rows
        ]

        leaderboard_accounts = self._user_repo.get_leaderboard(
            limit=_LEADERBOARD_LIMIT
        )
        leaderboard = [
            {
                "username": account.username,
                "matches_won": account.matches_won,
                "matches_played": account.matches_played,
                "win_rate_pct": _compute_win_rate_pct(
                    account.matches_won, account.matches_played
                ),
            }
            for account in leaderboard_accounts
        ]

        target_probability = {
            "username": target_account.username,
            "matches_played": target_account.matches_played,
            "matches_won": target_account.matches_won,
            "win_probability_pct": _compute_win_rate_pct(
                target_account.matches_won, target_account.matches_played
            ),
            "has_history": target_account.matches_played > 0,
        }

        return {
            "personal_history": personal_history,
            "leaderboard": leaderboard,
            "target_probability": target_probability,
        }
