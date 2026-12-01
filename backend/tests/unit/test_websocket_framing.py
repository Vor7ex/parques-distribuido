"""Unit tests for WebSocket handshake and JSON framing via ServerConnection (T010)."""

from __future__ import annotations

import json
import os
import socket
import struct
import threading

import pytest

from src.network.websocket_framing import (
    WebSocketChannel,
    WebSocketFramingError,
    perform_server_handshake,
)


def _build_client_frame(
    opcode: int, payload: bytes, *, fin: bool = True, mask: bool = True
) -> bytes:
    """Encode a WebSocket frame from client to server."""
    first_byte = (0x80 if fin else 0x00) | (opcode & 0x0F)
    length = len(payload)
    mask_bit = 0x80 if mask else 0x00

    header = bytearray([first_byte])
    if length < 126:
        header.append(mask_bit | length)
    elif length <= 0xFFFF:
        header.append(mask_bit | 126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(mask_bit | 127)
        header.extend(struct.pack("!Q", length))

    if not mask:
        return bytes(header) + payload

    mask_key = os.urandom(4)
    masked = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
    return bytes(header) + mask_key + masked


def _recv_exact_test(sock: socket.socket, size: int) -> bytes:
    chunks = bytearray()
    while len(chunks) < size:
        chunk = sock.recv(size - len(chunks))
        if not chunk:
            raise EOFError("Socket closed prematurely in test helper")
        chunks.extend(chunk)
    return bytes(chunks)


def _read_server_frame(sock: socket.socket) -> tuple[bool, int, bool, bytes]:
    """Read and decode a frame sent by the server."""
    b1, b2 = _recv_exact_test(sock, 2)
    fin = bool(b1 & 0x80)
    opcode = b1 & 0x0F
    masked = bool(b2 & 0x80)
    length = b2 & 0x7F
    if length == 126:
        (length,) = struct.unpack("!H", _recv_exact_test(sock, 2))
    elif length == 127:
        (length,) = struct.unpack("!Q", _recv_exact_test(sock, 8))

    mask_key = _recv_exact_test(sock, 4) if masked else b""
    payload = _recv_exact_test(sock, length)
    if masked:
        payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
    return fin, opcode, masked, payload


def _handshake_pair() -> tuple[WebSocketChannel, socket.socket]:
    """Create a socketpair and complete the RFC 6455 handshake."""
    server_sock, client_sock = socket.socketpair()
    server_sock.settimeout(2.0)
    client_sock.settimeout(2.0)

    client_sock.sendall(
        b"GET / HTTP/1.1\r\n"
        b"Host: localhost:8765\r\n"
        b"Upgrade: websocket\r\n"
        b"Connection: Upgrade\r\n"
        b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
        b"Sec-WebSocket-Version: 13\r\n"
        b"\r\n"
    )
    channel = perform_server_handshake(
        server_sock, ping_interval=None, close_timeout=0.5
    )
    response = client_sock.recv(4096).decode("latin-1")
    assert response.startswith("HTTP/1.1 101 Switching Protocols\r\n")
    assert "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" in response
    return channel, client_sock


def test_rfc6455_handshake_success_and_invalid_request() -> None:
    """perform_server_handshake returns a WebSocketChannel and rejects invalid HTTP."""
    channel, client_sock = _handshake_pair()
    try:
        assert isinstance(channel, WebSocketChannel)
    finally:
        channel.close()
        client_sock.close()

    bad_server, bad_client = socket.socketpair()
    try:
        bad_server.settimeout(2.0)
        bad_client.settimeout(2.0)
        bad_client.sendall(
            b"GET / HTTP/1.1\r\n"
            b"Host: localhost:8765\r\n"
            b"Connection: close\r\n"
            b"\r\n"
        )
        with pytest.raises(WebSocketFramingError):
            perform_server_handshake(bad_server, ping_interval=None, close_timeout=0.5)
    finally:
        bad_server.close()
        bad_client.close()


def test_handshake_times_out_when_client_sends_nothing() -> None:
    """perform_server_handshake aborts stalled TCP connections once handshake_timeout elapses."""
    srv_sock, cli_sock = socket.socketpair()
    try:
        with pytest.raises(WebSocketFramingError, match="handshake failed"):
            perform_server_handshake(
                srv_sock,
                ping_interval=None,
                close_timeout=0.1,
                handshake_timeout=0.05,
            )
    finally:
        srv_sock.close()
        cli_sock.close()


@pytest.mark.parametrize(
    "payload_obj",
    [
        {"event": "ping", "n": 1},
        {"event": "medium", "data": "x" * 300},
        {"event": "large", "data": "y" * 70_000},
    ],
)
def test_json_frame_roundtrip_short_medium_and_large(payload_obj: dict) -> None:
    """recv_json and send_json handle 7-bit, 16-bit, and 64-bit frame lengths."""
    channel, client_sock = _handshake_pair()
    try:
        raw_bytes = json.dumps(payload_obj).encode("utf-8")
        client_frame = _build_client_frame(0x1, raw_bytes, fin=True, mask=True)

        sender_error: list[BaseException] = []

        def _client_send() -> None:
            try:
                client_sock.sendall(client_frame)
            except BaseException as exc:  # pragma: no cover - diagnostic guard
                sender_error.append(exc)

        sender = threading.Thread(target=_client_send, daemon=True)
        sender.start()
        received = channel.recv_json()
        sender.join(timeout=2.0)

        assert not sender_error
        assert received == payload_obj

        writer = threading.Thread(
            target=channel.send_json, args=(payload_obj,), daemon=True
        )
        writer.start()
        fin, opcode, masked, wire_payload = _read_server_frame(client_sock)
        writer.join(timeout=2.0)

        assert fin is True
        assert opcode == 0x1
        assert masked is False
        assert json.loads(wire_payload.decode("utf-8")) == payload_obj
    finally:
        channel.close()
        client_sock.close()


def test_ping_pong_and_close_frame_handling() -> None:
    """PING triggers automatic PONG before delivering text; CLOSE returns None."""
    channel, client_sock = _handshake_pair()
    try:
        ping_frame = _build_client_frame(0x9, b"hb", fin=True, mask=True)
        text_frame = _build_client_frame(
            0x1, json.dumps({"event": "auth.logout", "payload": {}}).encode("utf-8")
        )
        client_sock.sendall(ping_frame + text_frame)

        assert channel.recv_json() == {"event": "auth.logout", "payload": {}}

        fin, opcode, masked, pong_payload = _read_server_frame(client_sock)
        assert fin is True
        assert opcode == 0xA
        assert masked is False
        assert pong_payload == b"hb"

        close_frame = _build_client_frame(0x8, struct.pack("!H", 1000))
        client_sock.sendall(close_frame)
        assert channel.recv_json() is None
    finally:
        channel.close()
        client_sock.close()


def test_fragmented_text_frame_reassembly() -> None:
    """Multi-frame text message (FIN=0 then opcode=0x0, FIN=1) reassembles cleanly."""
    channel, client_sock = _handshake_pair()
    try:
        raw = json.dumps({"event": "match.move_token", "n": 42}).encode("utf-8")
        midpoint = len(raw) // 2
        part1 = _build_client_frame(0x1, raw[:midpoint], fin=False, mask=True)
        part2 = _build_client_frame(0x0, raw[midpoint:], fin=True, mask=True)
        client_sock.sendall(part1 + part2)

        assert channel.recv_json() == {"event": "match.move_token", "n": 42}
    finally:
        channel.close()
        client_sock.close()


def test_rejects_unmasked_client_frame_and_invalid_json() -> None:
    """Unmasked client frames, malformed JSON, and non-object JSON raise WebSocketFramingError."""
    for bad_frame in (
        _build_client_frame(0x1, b'{"a": 1}', fin=True, mask=False),
        _build_client_frame(0x1, b"{not valid json", fin=True, mask=True),
        _build_client_frame(0x1, b"[1, 2, 3]", fin=True, mask=True),
    ):
        channel, client_sock = _handshake_pair()
        try:
            client_sock.sendall(bad_frame)
            with pytest.raises(WebSocketFramingError):
                channel.recv_json()
        finally:
            channel.close()
            client_sock.close()
