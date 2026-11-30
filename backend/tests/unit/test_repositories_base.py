"""Unit tests for abstract Repository interfaces (T008)."""

import inspect
from abc import ABC

import pytest

from src.domain.entities import MatchParticipantRecord, MatchRecord, PlayerAccount
from src.repositories.base import MatchRepository, UserRepository


def test_repositories_are_abstract_and_cannot_be_instantiated() -> None:
    """UserRepository and MatchRepository inherit ABC and reject direct instantiation."""
    assert issubclass(UserRepository, ABC)
    assert issubclass(MatchRepository, ABC)

    with pytest.raises(TypeError):
        UserRepository()  # type: ignore[abstract]

    with pytest.raises(TypeError):
        MatchRepository()  # type: ignore[abstract]


def test_incomplete_repository_subclass_raises_type_error() -> None:
    """Subclasses omitting any abstract method cannot be instantiated."""

    class PartialUserRepo(UserRepository):
        def create_user(self, account: PlayerAccount) -> PlayerAccount:
            return account

    class PartialMatchRepo(MatchRepository):
        def save_match(
            self, match: MatchRecord, participants: list[MatchParticipantRecord]
        ) -> None:
            return None

    with pytest.raises(TypeError):
        PartialUserRepo()  # type: ignore[abstract]

    with pytest.raises(TypeError):
        PartialMatchRepo()  # type: ignore[abstract]


def test_concrete_repository_subclasses_satisfy_contract() -> None:
    """Concrete subclasses implementing all methods expose expected signatures."""

    class DummyUserRepo(UserRepository):
        def create_user(self, account: PlayerAccount) -> PlayerAccount:
            return account

        def get_by_username(self, username: str) -> PlayerAccount | None:
            return None

        def get_by_id(self, user_id: str) -> PlayerAccount | None:
            return None

        def increment_stats(self, user_id: str, *, won: bool) -> PlayerAccount:
            raise NotImplementedError

        def get_leaderboard(self, limit: int = 10) -> list[PlayerAccount]:
            return []

    class DummyMatchRepo(MatchRepository):
        def save_match(
            self, match: MatchRecord, participants: list[MatchParticipantRecord]
        ) -> None:
            return None

        def get_user_history(
            self, user_id: str, limit: int = 10
        ) -> list[tuple[MatchRecord, MatchParticipantRecord]]:
            return []

        def get_match_by_id(self, match_id: str) -> MatchRecord | None:
            return None

    user_repo = DummyUserRepo()
    match_repo = DummyMatchRepo()

    assert isinstance(user_repo, UserRepository)
    assert isinstance(match_repo, MatchRepository)
    assert inspect.signature(UserRepository.get_leaderboard).parameters["limit"].default == 10
    assert inspect.signature(MatchRepository.get_user_history).parameters["limit"].default == 10
    assert (
        inspect.signature(UserRepository.increment_stats).parameters["won"].kind
        is inspect.Parameter.KEYWORD_ONLY
    )
