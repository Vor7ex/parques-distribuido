"""Unit tests for memory and SQLite Repository implementations (T009)."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from src.domain.entities import (
    MatchParticipantRecord,
    MatchRecord,
    PlayerAccount,
)
from src.domain.enums import ErrorCode, PlayerColor
from src.domain.exceptions import DomainError
from src.repositories.base import MatchRepository, UserRepository
from src.repositories.memory_repo import (
    MemoryMatchRepository,
    MemoryUserRepository,
)
from src.repositories.sqlite_repo import (
    SQLiteMatchRepository,
    SQLiteUserRepository,
)


@pytest.fixture(params=["memory", "sqlite"])
def repos(
    request: pytest.FixtureRequest, tmp_path: Path
) -> tuple[UserRepository, MatchRepository]:
    """Provide paired UserRepository and MatchRepository for both backends."""
    if request.param == "memory":
        return MemoryUserRepository(), MemoryMatchRepository()
    db_path = tmp_path / "parques_test.db"
    return SQLiteUserRepository(db_path), SQLiteMatchRepository(db_path)


def _make_account(
    user_id: str,
    username: str,
    *,
    matches_played: int = 0,
    matches_won: int = 0,
    created_at_ms: int = 1_795_980_000_000,
) -> PlayerAccount:
    return PlayerAccount(
        user_id=user_id,
        username=username,
        password_hash="hash_hex",
        password_salt="salt_hex",
        created_at_ms=created_at_ms,
        matches_played=matches_played,
        matches_won=matches_won,
    )


def test_create_and_lookup_user_case_insensitive(
    repos: tuple[UserRepository, MatchRepository],
) -> None:
    """UserRepository stores accounts, looks up case-insensitively, and rejects duplicates."""
    user_repo, _ = repos
    account = _make_account("u-1", "Ana_01")

    created = user_repo.create_user(account)
    assert created == account

    by_exact = user_repo.get_by_username("Ana_01")
    by_lower = user_repo.get_by_username("ana_01")
    by_upper = user_repo.get_by_username("ANA_01")
    by_id = user_repo.get_by_id("u-1")

    assert by_exact == account
    assert by_lower == account
    assert by_upper == account
    assert by_id == account
    assert user_repo.get_by_username("missing") is None
    assert user_repo.get_by_id("missing") is None

    with pytest.raises(DomainError) as exc_info:
        user_repo.create_user(_make_account("u-2", "ana_01"))
    assert exc_info.value.code is ErrorCode.USERNAME_TAKEN


def test_increment_stats_and_missing_user(
    repos: tuple[UserRepository, MatchRepository],
) -> None:
    """increment_stats updates played/won counters and raises USER_NOT_FOUND when absent."""
    user_repo, _ = repos
    user_repo.create_user(_make_account("u-1", "carlos"))

    after_win = user_repo.increment_stats("u-1", won=True)
    assert after_win.matches_played == 1
    assert after_win.matches_won == 1

    after_loss = user_repo.increment_stats("u-1", won=False)
    assert after_loss.matches_played == 2
    assert after_loss.matches_won == 1

    persisted = user_repo.get_by_id("u-1")
    assert persisted is not None
    assert persisted.matches_played == 2
    assert persisted.matches_won == 1

    with pytest.raises(DomainError) as exc_info:
        user_repo.increment_stats("unknown-id", won=True)
    assert exc_info.value.code is ErrorCode.USER_NOT_FOUND


def test_leaderboard_ordering_and_top_10_limit(
    repos: tuple[UserRepository, MatchRepository],
) -> None:
    """get_leaderboard orders by matches_won, win rate, matches_played and caps at 10."""
    user_repo, _ = repos
    # Create 12 accounts; verify tie-breakers and limit=10
    accounts = [
        _make_account("u-top", "top_player", matches_played=10, matches_won=8),
        _make_account("u-rate-hi", "rate_hi", matches_played=5, matches_won=5),  # 100%
        _make_account("u-rate-lo", "rate_lo", matches_played=10, matches_won=5),  # 50%
        _make_account("u-zero-hi", "zero_more", matches_played=6, matches_won=0),  # 0%, 6 played
        _make_account("u-zero-lo", "zero_less", matches_played=2, matches_won=0),  # 0%, 2 played
        _make_account("u-zero-0", "zero_0", matches_played=0, matches_won=0),
        _make_account("u-zero-1", "zero_1", matches_played=0, matches_won=0),
    ]
    for idx in range(5):
        accounts.append(
            _make_account(
                f"u-extra-{idx}",
                f"extra_{idx}",
                matches_played=2,
                matches_won=1,
            )
        )
    for acc in accounts:
        user_repo.create_user(acc)

    leaderboard = user_repo.get_leaderboard()
    assert len(leaderboard) == 10
    assert [u.username for u in leaderboard[:3]] == [
        "top_player",
        "rate_hi",
        "rate_lo",
    ]
    assert [u.username for u in leaderboard[8:]] == [
        "zero_more",
        "zero_less",
    ]


def test_save_match_and_user_history_limit_10(
    repos: tuple[UserRepository, MatchRepository],
) -> None:
    """MatchRepository persists matches + bots and returns up to 10 most recent per user."""
    user_repo, match_repo = repos
    user_repo.create_user(_make_account("u-1", "ana"))
    user_repo.create_user(_make_account("u-2", "luis"))

    for i in range(12):
        match = MatchRecord(
            match_id=f"m-{i:02d}",
            started_at_ms=1_000 + i * 100,
            ended_at_ms=2_000 + i * 100,
            winner_user_id="u-1" if i % 2 == 0 else None,
            winner_name="ana" if i % 2 == 0 else "Bot Amarillo",
            winner_color=PlayerColor.RED if i % 2 == 0 else PlayerColor.YELLOW,
            finish_reason="FOUR_TOKENS_META",
        )
        participants = [
            MatchParticipantRecord(
                match_id=match.match_id,
                user_id="u-1",
                display_name="ana",
                color=PlayerColor.RED,
                is_bot=False,
                tokens_in_meta=4 if i % 2 == 0 else 2,
                captures_made=i,
                final_status="WON" if i % 2 == 0 else "LOST",
            ),
            MatchParticipantRecord(
                match_id=match.match_id,
                user_id=None,
                display_name="Bot Amarillo",
                color=PlayerColor.YELLOW,
                is_bot=True,
                tokens_in_meta=1 if i % 2 == 0 else 4,
                captures_made=0,
                final_status="LOST" if i % 2 == 0 else "WON",
            ),
        ]
        match_repo.save_match(match, participants)

    fetched = match_repo.get_match_by_id("m-11")
    assert fetched is not None
    assert fetched.winner_name == "Bot Amarillo"
    assert match_repo.get_match_by_id("non-existent") is None

    history = match_repo.get_user_history("u-1")
    assert len(history) == 10
    assert [m.match_id for m, _ in history] == [f"m-{i:02d}" for i in range(11, 1, -1)]
    assert all(p.user_id == "u-1" for _, p in history)
    assert match_repo.get_user_history("u-2") == []


def test_sqlite_persistence_and_error_translation(tmp_path: Path) -> None:
    """SQLite repositories persist across reopen and translate SQLite errors to DomainError."""
    db_path = tmp_path / "persist.db"
    user_repo = SQLiteUserRepository(db_path)
    match_repo = SQLiteMatchRepository(db_path)

    user_repo.create_user(_make_account("u-1", "ana"))
    match_repo.save_match(
        MatchRecord(
            match_id="m-1",
            started_at_ms=100,
            ended_at_ms=200,
            winner_user_id="u-1",
            winner_name="ana",
            winner_color=PlayerColor.RED,
            finish_reason="DEFAULT_DISCONNECT",
        ),
        [
            MatchParticipantRecord(
                match_id="m-1",
                user_id="u-1",
                display_name="ana",
                color=PlayerColor.RED,
                is_bot=False,
                tokens_in_meta=1,
                captures_made=0,
                final_status="WON",
            )
        ],
    )

    # Reopen against same SQLite file
    reopened_users = SQLiteUserRepository(db_path)
    reopened_matches = SQLiteMatchRepository(db_path)
    assert reopened_users.get_by_username("ANA") is not None
    assert len(reopened_matches.get_user_history("u-1")) == 1

    # IntegrityError (duplicate match_id) must translate to DomainError without leaking SQL
    with pytest.raises(DomainError) as dup_exc:
        reopened_matches.save_match(
            MatchRecord(
                match_id="m-1",
                started_at_ms=300,
                ended_at_ms=400,
                winner_user_id="u-1",
                winner_name="ana",
                winner_color=PlayerColor.RED,
                finish_reason="FOUR_TOKENS_META",
            ),
            [],
        )
    assert "sqlite" not in dup_exc.value.message.lower()
    assert "unique" not in dup_exc.value.message.lower()

    # OperationalError (dropped underlying table) must translate to DomainError
    with sqlite3.connect(db_path) as conn:
        conn.execute("DROP TABLE player_accounts")

    with pytest.raises(DomainError) as op_exc:
        reopened_users.get_by_username("ana")
    assert "sqlite" not in op_exc.value.message.lower()
    assert "no such table" not in op_exc.value.message.lower()


def test_sqlite_cross_instance_username_race_translates_to_username_taken(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Concurrent cross-instance IntegrityError on username translates to USERNAME_TAKEN."""
    db_path = tmp_path / "race.db"
    repo_a = SQLiteUserRepository(db_path)
    repo_b = SQLiteUserRepository(db_path)

    repo_a.create_user(_make_account("u-1", "ana"))

    # Direct cross-instance lookup detects duplicate
    with pytest.raises(DomainError) as direct_exc:
        repo_b.create_user(_make_account("u-2", "ANA"))
    assert direct_exc.value.code is ErrorCode.USERNAME_TAKEN

    # Simulate race where INSERT hits IntegrityError after pre-check misses
    original_open = repo_b._open_connection

    class _RaceConn:
        def __init__(self, real_conn: sqlite3.Connection) -> None:
            self._conn = real_conn

        def execute(self, sql: str, params: tuple = ()) -> sqlite3.Cursor:
            if sql.lstrip().startswith("SELECT 1"):
                # Pretend pre-check found nothing so INSERT collides with UNIQUE constraint
                return self._conn.execute(
                    "SELECT 1 FROM player_accounts WHERE 1 = 0"
                )
            return self._conn.execute(sql, params)

    import contextlib

    @contextlib.contextmanager
    def _racing_open():
        with original_open() as real_conn:
            yield _RaceConn(real_conn)

    monkeypatch.setattr(repo_b, "_open_connection", _racing_open)
    with pytest.raises(DomainError) as race_exc:
        repo_b.create_user(_make_account("u-2", "ANA"))
    assert race_exc.value.code is ErrorCode.USERNAME_TAKEN
    monkeypatch.undo()


def test_sqlite_get_by_username_uses_index_without_full_table_scan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """get_by_username executes an indexed lookup leveraging UNIQUE COLLATE NOCASE."""
    import contextlib

    db_path = tmp_path / "indexed.db"
    repo = SQLiteUserRepository(db_path)
    repo.create_user(_make_account("u-idx", "Ana_Idx"))

    captured_queries: list[tuple[str, tuple]] = []
    original_open = repo._open_connection

    class _SpyConn:
        def __init__(self, real_conn: sqlite3.Connection) -> None:
            self._conn = real_conn

        def execute(self, sql: str, params: tuple = ()) -> sqlite3.Cursor:
            captured_queries.append((sql, params))
            return self._conn.execute(sql, params)

    @contextlib.contextmanager
    def _spy_open():
        with original_open() as real_conn:
            yield _SpyConn(real_conn)

    monkeypatch.setattr(repo, "_open_connection", _spy_open)
    found = repo.get_by_username("ana_idx")
    monkeypatch.undo()

    assert found is not None
    assert found.user_id == "u-idx"
    assert len(captured_queries) == 1
    sql, params = captured_queries[0]

    with sqlite3.connect(db_path) as conn:
        plan_rows = conn.execute(f"EXPLAIN QUERY PLAN {sql}", params).fetchall()
    plan_text = " ".join(str(row[3]) for row in plan_rows)
    assert "SEARCH player_accounts USING" in plan_text
    assert "SCAN player_accounts" not in plan_text


def test_save_match_validates_participant_match_id_and_unique_colors(
    repos: tuple[UserRepository, MatchRepository],
) -> None:
    """Both Memory and SQLite MatchRepository reject mismatched match_id and duplicate colors."""
    user_repo, match_repo = repos
    user_repo.create_user(_make_account("u-1", "ana"))
    user_repo.create_user(_make_account("u-2", "luis"))

    match = MatchRecord(
        match_id="m-val-1",
        started_at_ms=100,
        ended_at_ms=200,
        winner_user_id="u-1",
        winner_name="ana",
        winner_color=PlayerColor.RED,
        finish_reason="FOUR_TOKENS_META",
    )

    # Mismatched participant match_id
    with pytest.raises(DomainError) as bad_id:
        match_repo.save_match(
            match,
            [
                MatchParticipantRecord(
                    match_id="other-match",
                    user_id="u-1",
                    display_name="ana",
                    color=PlayerColor.RED,
                    is_bot=False,
                    tokens_in_meta=4,
                    captures_made=0,
                    final_status="WON",
                )
            ],
        )
    assert bad_id.value.code is ErrorCode.INVALID_PAYLOAD

    # Duplicate color within same match
    with pytest.raises(DomainError) as dup_color:
        match_repo.save_match(
            match,
            [
                MatchParticipantRecord(
                    match_id="m-val-1",
                    user_id="u-1",
                    display_name="ana",
                    color=PlayerColor.RED,
                    is_bot=False,
                    tokens_in_meta=4,
                    captures_made=0,
                    final_status="WON",
                ),
                MatchParticipantRecord(
                    match_id="m-val-1",
                    user_id="u-2",
                    display_name="luis",
                    color=PlayerColor.RED,
                    is_bot=False,
                    tokens_in_meta=1,
                    captures_made=0,
                    final_status="LOST",
                ),
            ],
        )
    assert dup_color.value.code is ErrorCode.INVALID_PAYLOAD


def test_sqlite_repositories_share_lock_and_use_wal_mode(tmp_path: Path) -> None:
    """SQLiteUserRepository and SQLiteMatchRepository on the same db_path share an RLock and use WAL."""
    db_path = tmp_path / "shared_lock.db"
    user_repo = SQLiteUserRepository(db_path)
    match_repo = SQLiteMatchRepository(db_path)

    assert user_repo._lock is match_repo._lock

    with sqlite3.connect(db_path) as conn:
        mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
    assert str(mode).lower() == "wal"
