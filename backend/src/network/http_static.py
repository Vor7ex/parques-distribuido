"""Minimal stdlib HTTP static file and healthcheck handler for monolith mode."""

from __future__ import annotations

import mimetypes
import socket
import urllib.parse
from dataclasses import dataclass
from http import HTTPStatus
from pathlib import Path, PurePosixPath
from typing import Any

_CONTENT_TYPES: dict[str, str] = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
}

_HEALTH_BODY = b'{"status":"ok"}'


@dataclass(frozen=True, slots=True)
class HttpRequestHead:
    """Parsed HTTP/1.x request line and lowercase header map."""

    method: str
    target: str
    version: str
    headers: dict[str, str]


class ReplaySocket:
    """Socket wrapper that replays pre-read HTTP bytes before delegating to the TCP socket."""

    def __init__(self, sock: socket.socket, initial_bytes: bytes) -> None:
        self._sock = sock
        self._buffer = bytearray(initial_bytes)

    def recv(self, bufsize: int, flags: int = 0) -> bytes:
        """Return buffered bytes first, then read directly from the underlying socket."""
        if bufsize <= 0:
            return b""
        if self._buffer and flags == 0:
            chunk = bytes(self._buffer[:bufsize])
            del self._buffer[:bufsize]
            return chunk
        if self._buffer and flags == socket.MSG_PEEK:
            return bytes(self._buffer[:bufsize])
        return self._sock.recv(bufsize, flags)

    def sendall(self, data: bytes | bytearray | memoryview, flags: int = 0) -> None:
        self._sock.sendall(data, flags)

    def settimeout(self, value: float | None) -> None:
        self._sock.settimeout(value)

    def gettimeout(self) -> float | None:
        return self._sock.gettimeout()

    def shutdown(self, how: int) -> None:
        self._sock.shutdown(how)

    def close(self) -> None:
        self._sock.close()

    def __getattr__(self, name: str) -> Any:
        return getattr(self._sock, name)


def read_http_request_head(
    sock: socket.socket,
    *,
    timeout: float | None = 5.0,
    max_bytes: int = 16_384,
) -> tuple[HttpRequestHead, bytes]:
    """Read and parse the initial HTTP request head without losing body/upgrade bytes."""
    prev_timeout = sock.gettimeout()
    buf = bytearray()
    try:
        if timeout is not None:
            sock.settimeout(timeout)
        while b"\r\n\r\n" not in buf:
            if len(buf) >= max_bytes:
                raise ValueError("HTTP request header exceeds maximum allowed size")
            chunk = sock.recv(min(4096, max_bytes - len(buf)))
            if not chunk:
                raise EOFError("Connection closed before completing HTTP request head")
            buf.extend(chunk)
    finally:
        try:
            sock.settimeout(prev_timeout)
        except OSError:
            pass

    header_end = buf.index(b"\r\n\r\n")
    head_text = bytes(buf[:header_end]).decode("latin-1")
    lines = head_text.split("\r\n")
    parts = lines[0].split(" ", 2)
    if len(parts) != 3:
        raise ValueError(f"Invalid HTTP request line: {lines[0]!r}")

    method, target, version = parts
    headers: dict[str, str] = {}
    for line in lines[1:]:
        if ":" not in line:
            continue
        key, val = line.split(":", 1)
        lower_key = key.strip().lower()
        # Combine repeated headers (e.g. Connection) per RFC 9110.
        if lower_key in headers:
            headers[lower_key] = f"{headers[lower_key]}, {val.strip()}"
        else:
            headers[lower_key] = val.strip()

    return HttpRequestHead(method=method.upper(), target=target, version=version, headers=headers), bytes(buf)


def is_websocket_upgrade(headers: dict[str, str]) -> bool:
    """Return True when HTTP headers request a WebSocket protocol upgrade."""
    return headers.get("upgrade", "").strip().lower() == "websocket"


def _guess_content_type(file_path: Path) -> str:
    suffix = file_path.suffix.lower()
    if suffix in _CONTENT_TYPES:
        return _CONTENT_TYPES[suffix]
    guessed, _ = mimetypes.guess_type(file_path.name)
    return guessed or "application/octet-stream"


def _format_http_response(
    status: HTTPStatus,
    body: bytes,
    *,
    content_type: str,
    cache_control: str = "no-cache",
    extra_headers: tuple[tuple[str, str], ...] = (),
    include_body: bool = True,
) -> bytes:
    header_lines = [
        f"HTTP/1.1 {status.value} {status.phrase}",
        f"Content-Type: {content_type}",
        f"Content-Length: {len(body)}",
        f"Cache-Control: {cache_control}",
        "X-Content-Type-Options: nosniff",
        "Connection: close",
    ]
    for k, v in extra_headers:
        header_lines.append(f"{k}: {v}")
    raw_head = ("\r\n".join(header_lines) + "\r\n\r\n").encode("latin-1")
    return raw_head + (body if include_body else b"")


def build_static_http_response(method: str, target: str, static_dir: Path) -> bytes:
    """Build a raw HTTP/1.1 response serving /healthz or static SPA assets."""
    upper_method = method.upper()
    if upper_method not in ("GET", "HEAD"):
        return _format_http_response(
            HTTPStatus.METHOD_NOT_ALLOWED,
            b"Method Not Allowed",
            content_type="text/plain; charset=utf-8",
            extra_headers=(("Allow", "GET, HEAD"),),
        )

    include_body = upper_method == "GET"
    raw_path = target.split("?", 1)[0]
    unquoted = urllib.parse.unquote(raw_path)

    if unquoted == "/healthz":
        return _format_http_response(
            HTTPStatus.OK,
            _HEALTH_BODY,
            content_type="application/json; charset=utf-8",
            cache_control="no-store",
            include_body=include_body,
        )

    if "\x00" in unquoted or "\\" in unquoted or ".." in PurePosixPath(unquoted).parts:
        return _format_http_response(
            HTTPStatus.NOT_FOUND,
            b"Not Found",
            content_type="text/plain; charset=utf-8",
            include_body=include_body,
        )

    static_root = static_dir.resolve()
    rel = unquoted.lstrip("/") or "index.html"
    candidate = (static_root / rel).resolve()
    if not candidate.is_relative_to(static_root):
        return _format_http_response(
            HTTPStatus.NOT_FOUND,
            b"Not Found",
            content_type="text/plain; charset=utf-8",
            include_body=include_body,
        )

    if candidate.is_dir():
        candidate = candidate / "index.html"

    # SPA fallback only for extensionless routes; missing files with extensions stay 404.
    if not candidate.is_file():
        if Path(rel).suffix:
            return _format_http_response(
                HTTPStatus.NOT_FOUND,
                b"Not Found",
                content_type="text/plain; charset=utf-8",
                include_body=include_body,
            )
        candidate = static_root / "index.html"
        if not candidate.is_file():
            return _format_http_response(
                HTTPStatus.NOT_FOUND,
                b"Not Found",
                content_type="text/plain; charset=utf-8",
                include_body=include_body,
            )

    rel_parts = candidate.relative_to(static_root).parts
    if candidate.name == "index.html":
        cache_control = "no-cache"
    elif rel_parts and rel_parts[0] == "assets":
        cache_control = "public, max-age=31536000, immutable"
    else:
        cache_control = "public, max-age=3600"

    body = candidate.read_bytes()
    return _format_http_response(
        HTTPStatus.OK,
        body,
        content_type=_guess_content_type(candidate),
        cache_control=cache_control,
        include_body=include_body,
    )
