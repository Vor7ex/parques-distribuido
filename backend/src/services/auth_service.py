"""Authentication and in-memory session management service (T020)."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from dataclasses import replace
from threading import RLock
from uuid import uuid4

from src.domain.clock import now_ms
from src.domain.constants import USERNAME_RE
from src.domain.entities import ClientSession, PlayerAccount
from src.domain.enums import ErrorCode
from src.domain.exceptions import DomainError
from src.repositories.base import UserRepository

_PBKDF2_ITERATIONS = 310_000
_SALT_BYTES = 16
_MIN_PASSWORD_LEN = 6
_MAX_PASSWORD_LEN = 128


def _hash_password(password: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt,
        _PBKDF2_ITERATIONS,
    ).hex()


class AuthService:
    """Handles account registration, PBKDF2-SHA256 verification, and active sessions."""

    def __init__(self, user_repo: UserRepository) -> None:
        self._user_repo = user_repo
        self._lock = RLock()
        self._sessions_by_token: dict[str, ClientSession] = {}
        self._token_by_socket: dict[str, str] = {}

    def register(self, username: str, password: str) -> PlayerAccount:
        """Create a new player account with a unique random salt and PBKDF2-SHA256 hash."""
        if not isinstance(username, str) or not isinstance(password, str):
            raise DomainError(
                ErrorCode.INVALID_PAYLOAD,
                "El usuario y la contraseña deben ser texto válido.",
                related_event="auth.register",
            )

        clean_username = username.strip()
        if USERNAME_RE.fullmatch(clean_username) is None:
            raise DomainError(
                ErrorCode.INVALID_PAYLOAD,
                "El usuario debe tener entre 3 y 24 caracteres (letras, números, '_' o '-').",
                related_event="auth.register",
            )
        if not (_MIN_PASSWORD_LEN <= len(password) <= _MAX_PASSWORD_LEN):
            raise DomainError(
                ErrorCode.INVALID_PAYLOAD,
                "La contraseña debe tener entre 6 y 128 caracteres.",
                related_event="auth.register",
            )

        salt_bytes = secrets.token_bytes(_SALT_BYTES)
        account = PlayerAccount(
            user_id=str(uuid4()),
            username=clean_username,
            password_hash=_hash_password(password, salt_bytes),
            password_salt=salt_bytes.hex(),
            created_at_ms=now_ms(),
        )
        return self._user_repo.create_user(account)

    def login(self, username: str, password: str, socket_id: str) -> ClientSession:
        """Verify credentials and bind a fresh CSPRNG session token to socket_id."""
        if not isinstance(socket_id, str) or not socket_id.strip():
            raise DomainError(
                ErrorCode.INVALID_PAYLOAD,
                "Se requiere una conexión válida para iniciar sesión.",
                related_event="auth.login",
            )
        if not isinstance(username, str) or not isinstance(password, str):
            raise DomainError(
                ErrorCode.INVALID_CREDENTIALS,
                "Usuario o contraseña incorrectos.",
                related_event="auth.login",
            )

        clean_username = username.strip()
        account = self._user_repo.get_by_username(clean_username)
        if account is None:
            raise DomainError(
                ErrorCode.INVALID_CREDENTIALS,
                "Usuario o contraseña incorrectos.",
                related_event="auth.login",
            )

        expected_hash = _hash_password(password, bytes.fromhex(account.password_salt))
        if not hmac.compare_digest(expected_hash, account.password_hash):
            raise DomainError(
                ErrorCode.INVALID_CREDENTIALS,
                "Usuario o contraseña incorrectos.",
                related_event="auth.login",
            )

        session = ClientSession(
            session_token=secrets.token_urlsafe(32),
            user_id=account.user_id,
            username=account.username,
            socket_id=socket_id,
            last_seen_ms=now_ms(),
        )
        with self._lock:
            previous_token = self._token_by_socket.pop(socket_id, None)
            if previous_token is not None:
                self._sessions_by_token.pop(previous_token, None)
            self._sessions_by_token[session.session_token] = session
            self._token_by_socket[socket_id] = session.session_token
            return replace(session)

    def validate_session(
        self,
        session_token: str | None,
        *,
        socket_id: str | None = None,
    ) -> ClientSession:
        """Validate an active session token and optionally verify socket ownership."""
        if not isinstance(session_token, str) or not session_token:
            raise DomainError(
                ErrorCode.UNAUTHENTICATED,
                "Debes iniciar sesión para continuar.",
            )

        with self._lock:
            session = self._sessions_by_token.get(session_token)
            if session is None:
                raise DomainError(
                    ErrorCode.UNAUTHENTICATED,
                    "Tu sesión es inválida o ha expirado.",
                )
            if socket_id is not None and session.socket_id != socket_id:
                raise DomainError(
                    ErrorCode.UNAUTHENTICATED,
                    "La sesión no pertenece a esta conexión.",
                )
            session.last_seen_ms = now_ms()
            return replace(session)

    def logout(
        self,
        session_token: str | None,
        *,
        socket_id: str | None = None,
    ) -> ClientSession:
        """Revoke an active session and return the terminated session snapshot."""
        if not isinstance(session_token, str) or not session_token:
            raise DomainError(
                ErrorCode.UNAUTHENTICATED,
                "Debes iniciar sesión para continuar.",
                related_event="auth.logout",
            )

        with self._lock:
            session = self._sessions_by_token.get(session_token)
            if session is None or (
                socket_id is not None and session.socket_id != socket_id
            ):
                raise DomainError(
                    ErrorCode.UNAUTHENTICATED,
                    "Tu sesión es inválida o ha expirado.",
                    related_event="auth.logout",
                )
            self._sessions_by_token.pop(session_token, None)
            if self._token_by_socket.get(session.socket_id) == session_token:
                self._token_by_socket.pop(session.socket_id, None)
            return replace(session)

    def revoke_by_socket(self, socket_id: str) -> ClientSession | None:
        """Revoke any active session associated with a disconnected socket_id."""
        with self._lock:
            token = self._token_by_socket.pop(socket_id, None)
            if token is None:
                return None
            session = self._sessions_by_token.pop(token, None)
            return replace(session) if session is not None else None

    def get_session_by_user_id(self, user_id: str) -> ClientSession | None:
        """Return a snapshot of the active session for user_id, if connected."""
        with self._lock:
            for session in self._sessions_by_token.values():
                if session.user_id == user_id:
                    return replace(session)
            return None

    def update_clock_offset(self, socket_id: str, clock_offset_ms: int) -> None:
        """Update the Berkeley clock offset on the active session bound to socket_id."""
        with self._lock:
            token = self._token_by_socket.get(socket_id)
            if token is None:
                return
            session = self._sessions_by_token.get(token)
            if session is not None:
                session.clock_offset_ms = clock_offset_ms
