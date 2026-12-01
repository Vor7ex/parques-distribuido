"""Portable SQLite Repository implementations translating DB errors to DomainError."""

from __future__ import annotations

import contextlib
import logging
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from threading import RLock

from src.domain.entities import (
    MatchParticipantRecord,
    MatchRecord,
    PlayerAccount,
)
from src.domain.enums import ErrorCode, PlayerColor
from src.domain.exceptions import DomainError
from src.repositories.base import (
    MatchRepository,
    UserRepository,
    validate_match_participants,
)

_LOGGER = logging.getLogger(__name__)
_DB_LOCKS_GUARD = RLock()
_DB_LOCKS: dict[Path, RLock] = {}


def _get_db_lock(db_path: Path) -> RLock:
    if str(db_path) == ":memory:":
        return RLock()
    resolved = db_path.resolve()
    with _DB_LOCKS_GUARD:
        lock = _DB_LOCKS.get(resolved)
        if lock is None:
            lock = RLock()
            _DB_LOCKS[resolved] = lock
        return lock

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS player_accounts (
    user_id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    matches_played INTEGER NOT NULL DEFAULT 0 CHECK (matches_played >= 0),
    matches_won INTEGER NOT NULL DEFAULT 0 CHECK (matches_won >= 0 AND matches_won <= matches_played),
    created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0)
);

CREATE TABLE IF NOT EXISTS matches (
    match_id TEXT PRIMARY KEY,
    started_at_ms INTEGER NOT NULL CHECK (started_at_ms >= 0),
    ended_at_ms INTEGER NOT NULL CHECK (ended_at_ms >= started_at_ms),
    winner_user_id TEXT REFERENCES player_accounts(user_id),
    winner_name TEXT NOT NULL,
    winner_color TEXT NOT NULL,
    finish_reason TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS match_participants (
    match_id TEXT NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
    user_id TEXT REFERENCES player_accounts(user_id),
    display_name TEXT NOT NULL,
    color TEXT NOT NULL,
    is_bot INTEGER NOT NULL CHECK (is_bot IN (0, 1)),
    tokens_in_meta INTEGER NOT NULL CHECK (tokens_in_meta BETWEEN 0 AND 4),
    captures_made INTEGER NOT NULL CHECK (captures_made >= 0),
    final_status TEXT NOT NULL,
    PRIMARY KEY (match_id, color)
);

CREATE INDEX IF NOT EXISTS idx_match_participants_user
    ON match_participants (user_id);

CREATE INDEX IF NOT EXISTS idx_matches_ended_at
    ON matches (ended_at_ms DESC);
"""


class _SQLiteBase:
    """Shared SQLite connection, schema initialization, and error translation."""

    def __init__(self, db_path: Path | str) -> None:
        self._db_path = Path(db_path)
        self._lock = _get_db_lock(self._db_path)
        self._initialize_schema()

    def _connect(self) -> sqlite3.Connection:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self._db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 5000")
        return conn

    @contextlib.contextmanager
    def _open_connection(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            try:
                with contextlib.closing(self._connect()) as conn:
                    with conn:
                        yield conn
            except DomainError:
                raise
            except sqlite3.IntegrityError as exc:
                _LOGGER.warning("Database integrity error: %s", exc)
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "Data integrity constraint violated.",
                ) from exc
            except (sqlite3.Error, OSError) as exc:
                _LOGGER.exception("Database operation failed")
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "Persistence operation failed.",
                ) from exc

    def _initialize_schema(self) -> None:
        with self._lock:
            try:
                with contextlib.closing(self._connect()) as conn:
                    if str(self._db_path) != ":memory:":
                        conn.execute("PRAGMA journal_mode = WAL")
                    conn.executescript(_SCHEMA_SQL)
            except (sqlite3.Error, OSError) as exc:
                _LOGGER.exception("Database schema initialization failed")
                raise DomainError(
                    ErrorCode.INVALID_PAYLOAD,
                    "Persistence initialization failed.",
                ) from exc


def _row_to_account(row: sqlite3.Row) -> PlayerAccount:
    return PlayerAccount(
        user_id=row["user_id"],
        username=row["username"],
        password_hash=row["password_hash"],
        password_salt=row["password_salt"],
        matches_played=row["matches_played"],
        matches_won=row["matches_won"],
        created_at_ms=row["created_at_ms"],
    )


def _row_to_match(row: sqlite3.Row) -> MatchRecord:
    return MatchRecord(
        match_id=row["match_id"],
        started_at_ms=row["started_at_ms"],
        ended_at_ms=row["ended_at_ms"],
        winner_user_id=row["winner_user_id"],
        winner_name=row["winner_name"],
        winner_color=PlayerColor(row["winner_color"]),
        finish_reason=row["finish_reason"],
    )


class SQLiteUserRepository(_SQLiteBase, UserRepository):
    """SQLite-backed UserRepository implementation."""

    def create_user(self, account: PlayerAccount) -> PlayerAccount:
        try:
            with self._open_connection() as conn:
                existing = conn.execute(
                    "SELECT 1 FROM player_accounts WHERE username = ?",
                    (account.username,),
                ).fetchone()
                if existing is not None:
                    raise DomainError(
                        ErrorCode.USERNAME_TAKEN,
                        "Ese nombre de usuario ya está en uso.",
                    )
                conn.execute(
                    """
                    INSERT INTO player_accounts (
                        user_id, username, password_hash, password_salt,
                        matches_played, matches_won, created_at_ms
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        account.user_id,
                        account.username,
                        account.password_hash,
                        account.password_salt,
                        account.matches_played,
                        account.matches_won,
                        account.created_at_ms,
                    ),
                )
        except DomainError as exc:
            if (
                isinstance(exc.__cause__, sqlite3.IntegrityError)
                and self.get_by_username(account.username) is not None
            ):
                raise DomainError(
                    ErrorCode.USERNAME_TAKEN,
                    "Ese nombre de usuario ya está en uso.",
                ) from exc
            raise
        return account

    def get_by_username(self, username: str) -> PlayerAccount | None:
        cleaned = username.strip()
        with self._open_connection() as conn:
            row = conn.execute(
                """
                SELECT user_id, username, password_hash, password_salt,
                       matches_played, matches_won, created_at_ms
                FROM player_accounts
                WHERE username = ?
                """,
                (cleaned,),
            ).fetchone()
            return _row_to_account(row) if row is not None else None

    def get_by_id(self, user_id: str) -> PlayerAccount | None:
        with self._open_connection() as conn:
            row = conn.execute(
                """
                SELECT user_id, username, password_hash, password_salt,
                       matches_played, matches_won, created_at_ms
                FROM player_accounts
                WHERE user_id = ?
                """,
                (user_id,),
            ).fetchone()
            return _row_to_account(row) if row is not None else None

    def increment_stats(self, user_id: str, *, won: bool) -> PlayerAccount:
        won_delta = 1 if won else 0
        with self._open_connection() as conn:
            cursor = conn.execute(
                """
                UPDATE player_accounts
                SET matches_played = matches_played + 1,
                    matches_won = matches_won + ?
                WHERE user_id = ?
                """,
                (won_delta, user_id),
            )
            if cursor.rowcount == 0:
                raise DomainError(
                    ErrorCode.USER_NOT_FOUND,
                    "Player account not found.",
                )
            row = conn.execute(
                """
                SELECT user_id, username, password_hash, password_salt,
                       matches_played, matches_won, created_at_ms
                FROM player_accounts
                WHERE user_id = ?
                """,
                (user_id,),
            ).fetchone()
            assert row is not None
            return _row_to_account(row)

    def get_leaderboard(self, limit: int = 10) -> list[PlayerAccount]:
        capped_limit = max(0, limit)
        with self._open_connection() as conn:
            rows = conn.execute(
                """
                SELECT user_id, username, password_hash, password_salt,
                       matches_played, matches_won, created_at_ms
                FROM player_accounts
                ORDER BY
                    matches_won DESC,
                    CASE
                        WHEN matches_played > 0
                        THEN CAST(matches_won AS REAL) / matches_played
                        ELSE 0.0
                    END DESC,
                    matches_played DESC,
                    created_at_ms ASC,
                    LOWER(username) ASC
                LIMIT ?
                """,
                (capped_limit,),
            ).fetchall()
            return [_row_to_account(row) for row in rows]


class SQLiteMatchRepository(_SQLiteBase, MatchRepository):
    """SQLite-backed MatchRepository implementation."""

    def save_match(
        self, match: MatchRecord, participants: list[MatchParticipantRecord]
    ) -> None:
        validate_match_participants(match, participants)
        with self._open_connection() as conn:
            conn.execute(
                """
                INSERT INTO matches (
                    match_id, started_at_ms, ended_at_ms,
                    winner_user_id, winner_name, winner_color, finish_reason
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    match.match_id,
                    match.started_at_ms,
                    match.ended_at_ms,
                    match.winner_user_id,
                    match.winner_name,
                    match.winner_color.value,
                    match.finish_reason,
                ),
            )
            conn.executemany(
                """
                INSERT INTO match_participants (
                    match_id, user_id, display_name, color,
                    is_bot, tokens_in_meta, captures_made, final_status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        p.match_id,
                        p.user_id,
                        p.display_name,
                        p.color.value,
                        1 if p.is_bot else 0,
                        p.tokens_in_meta,
                        p.captures_made,
                        p.final_status,
                    )
                    for p in participants
                ],
            )

    def get_user_history(
        self, user_id: str, limit: int = 10
    ) -> list[tuple[MatchRecord, MatchParticipantRecord]]:
        capped_limit = max(0, limit)
        with self._open_connection() as conn:
            rows = conn.execute(
                """
                SELECT
                    m.match_id, m.started_at_ms, m.ended_at_ms,
                    m.winner_user_id, m.winner_name, m.winner_color, m.finish_reason,
                    mp.user_id AS p_user_id, mp.display_name AS p_display_name,
                    mp.color AS p_color, mp.is_bot AS p_is_bot,
                    mp.tokens_in_meta AS p_tokens_in_meta,
                    mp.captures_made AS p_captures_made,
                    mp.final_status AS p_final_status
                FROM matches m
                INNER JOIN match_participants mp ON mp.match_id = m.match_id
                WHERE mp.user_id = ?
                ORDER BY m.ended_at_ms DESC
                LIMIT ?
                """,
                (user_id, capped_limit),
            ).fetchall()
            return [
                (
                    _row_to_match(row),
                    MatchParticipantRecord(
                        match_id=row["match_id"],
                        user_id=row["p_user_id"],
                        display_name=row["p_display_name"],
                        color=PlayerColor(row["p_color"]),
                        is_bot=bool(row["p_is_bot"]),
                        tokens_in_meta=row["p_tokens_in_meta"],
                        captures_made=row["p_captures_made"],
                        final_status=row["p_final_status"],
                    ),
                )
                for row in rows
            ]

    def get_match_by_id(self, match_id: str) -> MatchRecord | None:
        with self._open_connection() as conn:
            row = conn.execute(
                """
                SELECT match_id, started_at_ms, ended_at_ms,
                       winner_user_id, winner_name, winner_color, finish_reason
                FROM matches
                WHERE match_id = ?
                """,
                (match_id,),
            ).fetchone()
            return _row_to_match(row) if row is not None else None
