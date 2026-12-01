"""Thread-safe in-memory Repository implementations for fast tests and prototyping."""

from __future__ import annotations

from dataclasses import replace
from threading import RLock

from src.domain.entities import (
    MatchParticipantRecord,
    MatchRecord,
    PlayerAccount,
)
from src.domain.enums import ErrorCode
from src.domain.exceptions import DomainError
from src.repositories.base import (
    MatchRepository,
    UserRepository,
    validate_match_participants,
)


def _leaderboard_sort_key(account: PlayerAccount) -> tuple[int, float, int, int, str]:
    win_rate = (
        account.matches_won / account.matches_played
        if account.matches_played > 0
        else 0.0
    )
    return (
        -account.matches_won,
        -win_rate,
        -account.matches_played,
        account.created_at_ms,
        account.username.lower(),
    )


class MemoryUserRepository(UserRepository):
    """In-memory UserRepository protected by a reentrant lock."""

    def __init__(self) -> None:
        self._lock = RLock()
        self._users_by_id: dict[str, PlayerAccount] = {}
        self._id_by_username: dict[str, str] = {}

    def create_user(self, account: PlayerAccount) -> PlayerAccount:
        key = account.username.lower()
        with self._lock:
            if key in self._id_by_username:
                raise DomainError(
                    ErrorCode.USERNAME_TAKEN,
                    "Ese nombre de usuario ya está en uso.",
                )
            if account.user_id in self._users_by_id:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "El identificador de cuenta ya existe.",
                )
            stored = replace(account)
            self._users_by_id[stored.user_id] = stored
            self._id_by_username[key] = stored.user_id
            return replace(stored)

    def get_by_username(self, username: str) -> PlayerAccount | None:
        key = username.strip().lower()
        with self._lock:
            user_id = self._id_by_username.get(key)
            if user_id is None:
                return None
            return replace(self._users_by_id[user_id])

    def get_by_id(self, user_id: str) -> PlayerAccount | None:
        with self._lock:
            account = self._users_by_id.get(user_id)
            return replace(account) if account is not None else None

    def increment_stats(self, user_id: str, *, won: bool) -> PlayerAccount:
        with self._lock:
            account = self._users_by_id.get(user_id)
            if account is None:
                raise DomainError(
                    ErrorCode.USER_NOT_FOUND,
                    "Player account not found.",
                )
            account.matches_played += 1
            if won:
                account.matches_won += 1
            return replace(account)

    def get_leaderboard(self, limit: int = 10) -> list[PlayerAccount]:
        with self._lock:
            ordered = sorted(self._users_by_id.values(), key=_leaderboard_sort_key)
            return [replace(account) for account in ordered[: max(0, limit)]]


class MemoryMatchRepository(MatchRepository):
    """In-memory MatchRepository protected by a reentrant lock."""

    def __init__(self) -> None:
        self._lock = RLock()
        self._matches: dict[str, MatchRecord] = {}
        self._participants: dict[str, list[MatchParticipantRecord]] = {}

    def save_match(
        self, match: MatchRecord, participants: list[MatchParticipantRecord]
    ) -> None:
        validate_match_participants(match, participants)
        with self._lock:
            if match.match_id in self._matches:
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "Match record already exists.",
                )
            self._matches[match.match_id] = match
            self._participants[match.match_id] = list(participants)

    def get_user_history(
        self, user_id: str, limit: int = 10
    ) -> list[tuple[MatchRecord, MatchParticipantRecord]]:
        with self._lock:
            entries: list[tuple[MatchRecord, MatchParticipantRecord]] = []
            for match_id, participants in self._participants.items():
                match = self._matches[match_id]
                for participant in participants:
                    if participant.user_id == user_id:
                        entries.append((match, participant))
            entries.sort(key=lambda pair: pair[0].ended_at_ms, reverse=True)
            return entries[: max(0, limit)]

    def get_match_by_id(self, match_id: str) -> MatchRecord | None:
        with self._lock:
            return self._matches.get(match_id)
