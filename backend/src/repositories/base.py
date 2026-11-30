"""Abstract Repository interfaces decoupling persistence from domain/services (RD-01)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Sequence

from src.domain.entities import MatchParticipantRecord, MatchRecord, PlayerAccount
from src.domain.enums import ErrorCode, PlayerColor
from src.domain.exceptions import DomainError


def validate_match_participants(
    match: MatchRecord,
    participants: Sequence[MatchParticipantRecord],
) -> None:
    """Validate match_id consistency and color uniqueness across match participants."""
    seen_colors: set[PlayerColor] = set()
    for participant in participants:
        if participant.match_id != match.match_id:
            raise DomainError(
                ErrorCode.INVALID_PAYLOAD,
                "Participant record match_id does not match MatchRecord.",
            )
        if participant.color in seen_colors:
            raise DomainError(
                ErrorCode.INVALID_PAYLOAD,
                "Duplicate participant color in match record.",
            )
        seen_colors.add(participant.color)


class UserRepository(ABC):
    """Persistence contract for player accounts and aggregated win/loss statistics."""

    @abstractmethod
    def create_user(self, account: PlayerAccount) -> PlayerAccount:
        """Persist a new player account, rejecting duplicate usernames."""

    @abstractmethod
    def get_by_username(self, username: str) -> PlayerAccount | None:
        """Fetch a player account by case-insensitive username, or None if missing."""

    @abstractmethod
    def get_by_id(self, user_id: str) -> PlayerAccount | None:
        """Fetch a player account by unique user_id, or None if missing."""

    @abstractmethod
    def increment_stats(self, user_id: str, *, won: bool) -> PlayerAccount:
        """Increment matches_played (and matches_won when won=True) for a user."""

    @abstractmethod
    def get_leaderboard(self, limit: int = 10) -> list[PlayerAccount]:
        """Return top players ordered by matches_won, win rate, and matches_played."""


class MatchRepository(ABC):
    """Persistence contract for completed match records and participant outcomes."""

    @abstractmethod
    def save_match(
        self, match: MatchRecord, participants: list[MatchParticipantRecord]
    ) -> None:
        """Atomically persist a finished match and all its participant records."""

    @abstractmethod
    def get_user_history(
        self, user_id: str, limit: int = 10
    ) -> list[tuple[MatchRecord, MatchParticipantRecord]]:
        """Return up to limit recent matches for user_id ordered by ended_at_ms DESC."""

    @abstractmethod
    def get_match_by_id(self, match_id: str) -> MatchRecord | None:
        """Fetch a finished match record by match_id, or None if missing."""
