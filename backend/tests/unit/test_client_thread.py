"""Unit tests for ConnectionRegistry and ClientThread lifecycle (T011)."""

from __future__ import annotations

import json
import os
import socket
import struct
import threading
import time

import pytest

from src.network.client_thread import ClientThread, ConnectionRegistry


def _send_client_handshake(sock: socket.socket) -> None:
    sock.sendall(
        b"GET / HTTP/1.1\r\n"
        b"Host: localhost:8765\r\n"
        b"Upgrade: websocket\r\n"
        b"Connection: Upgrade\r\n"
        b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
        b"Sec-WebSocket-Version: 13\r\n"
        b"\r\n"
    )
    response = sock.recv(4096).decode("latin-1")
    assert response.startswith("HTTP/1.1 101 Switching Protocols\r\n")


def _build_client_frame(opcode: int, payload: bytes) -> bytes:
    header = bytearray([0x80 | (opcode & 0x0F)])
    length = len(payload)
    if length < 126:
        header.append(0x80 | length)
    elif length <= 0xFFFF:
        header.append(0x80 | 126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(0x80 | 127)
        header.extend(struct.pack("!Q", length))
    mask_key = os.urandom(4)
    masked = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
    return bytes(header) + mask_key + masked


def _recv_exact(sock: socket.socket, size: int) -> bytes:
    buf = bytearray()
    while len(buf) < size:
        chunk = sock.recv(size - len(buf))
        if not chunk:
            raise EOFError("Socket closed")
        buf.extend(chunk)
    return bytes(buf)


def _recv_server_json(sock: socket.socket) -> dict:
    while True:
        b1, b2 = _recv_exact(sock, 2)
        opcode = b1 & 0x0F
        masked = bool(b2 & 0x80)
        length = b2 & 0x7F
        if length == 126:
            (length,) = struct.unpack("!H", _recv_exact(sock, 2))
        elif length == 127:
            (length,) = struct.unpack("!Q", _recv_exact(sock, 8))
        mask_key = _recv_exact(sock, 4) if masked else b""
        payload = _recv_exact(sock, length)
        if masked:
            payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
        if opcode == 0x1:
            return json.loads(payload.decode("utf-8"))


def test_client_thread_handshake_message_and_clean_close() -> None:
    """ClientThread handshakes, dispatches incoming JSON, sends unicast, and cleans up."""
    registry = ConnectionRegistry()
    received: list[tuple[str, dict]] = []
    disconnected: list[str] = []
    msg_event = threading.Event()

    def on_message(socket_id: str, data: dict) -> None:
        received.append((socket_id, data))
        registry.unicast(socket_id, {"event": "ack", "echo": data["event"]})
        msg_event.set()

    server_sock, client_sock = socket.socketpair()
    server_sock.settimeout(2.0)
    client_sock.settimeout(2.0)

    thread = ClientThread(
        sock=server_sock,
        registry=registry,
        on_message=on_message,
        on_disconnect=disconnected.append,
        socket_id="sock-1",
        ping_interval=None,
        close_timeout=0.2,
    )
    thread.start()
    try:
        _send_client_handshake(client_sock)
        deadline = time.monotonic() + 0.5
        while "sock-1" not in registry.active_ids() and time.monotonic() < deadline:
            time.sleep(0.005)
        assert "sock-1" in registry.active_ids()

        client_sock.sendall(
            _build_client_frame(
                0x1, json.dumps({"event": "room.join", "payload": {}}).encode("utf-8")
            )
        )
        assert msg_event.wait(timeout=2.0)
        assert received == [("sock-1", {"event": "room.join", "payload": {}})]

        reply = _recv_server_json(client_sock)
        assert reply == {"event": "ack", "echo": "room.join"}

        client_sock.sendall(_build_client_frame(0x8, struct.pack("!H", 1000)))
        thread.join(timeout=2.0)
        assert not thread.is_alive()
        assert registry.active_ids() == []
        assert disconnected == ["sock-1"]
    finally:
        client_sock.close()
        registry.close_all()


def test_abrupt_socket_drop_triggers_finally_cleanup() -> None:
    """Abrupt TCP socket close exits ClientThread without deadlock and runs cleanup once."""
    registry = ConnectionRegistry()
    disconnected: list[str] = []
    ready_event = threading.Event()

    server_sock, client_sock = socket.socketpair()
    server_sock.settimeout(2.0)
    client_sock.settimeout(2.0)

    def on_message(socket_id: str, data: dict) -> None:
        ready_event.set()

    thread = ClientThread(
        sock=server_sock,
        registry=registry,
        on_message=on_message,
        on_disconnect=disconnected.append,
        socket_id="sock-drop",
        ping_interval=None,
        close_timeout=0.1,
    )
    thread.start()
    try:
        _send_client_handshake(client_sock)
        client_sock.sendall(
            _build_client_frame(0x1, json.dumps({"event": "ping"}).encode("utf-8"))
        )
        assert ready_event.wait(timeout=2.0)

        # Simulate abrupt network drop (no WebSocket CLOSE frame)
        client_sock.close()
        thread.join(timeout=2.0)
        assert not thread.is_alive()
        assert registry.active_ids() == []
        assert disconnected == ["sock-drop"]
    finally:
        client_sock.close()
        registry.close_all()


def test_failed_handshake_closes_socket_without_registering() -> None:
    """Invalid HTTP upgrade terminates ClientThread cleanly without registering socket."""
    registry = ConnectionRegistry()
    disconnected: list[str] = []

    server_sock, client_sock = socket.socketpair()
    server_sock.settimeout(2.0)
    client_sock.settimeout(2.0)

    thread = ClientThread(
        sock=server_sock,
        registry=registry,
        on_message=lambda _sid, _msg: None,
        on_disconnect=disconnected.append,
        socket_id="sock-bad",
        ping_interval=None,
        close_timeout=0.1,
    )
    thread.start()
    try:
        client_sock.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
        thread.join(timeout=2.0)
        assert not thread.is_alive()
        assert registry.active_ids() == []
        assert disconnected == []
    finally:
        client_sock.close()
        registry.close_all()


def test_concurrent_unicast_and_broadcast_delivery() -> None:
    """Concurrent unicast and broadcast calls deliver intact frames even if one client drops."""
    registry = ConnectionRegistry()
    threads: list[ClientThread] = []
    client_socks: dict[str, socket.socket] = {}
    disconnected: list[str] = []

    try:
        for sid in ("c1", "c2", "c3"):
            srv, cli = socket.socketpair()
            srv.settimeout(2.0)
            cli.settimeout(2.0)
            t = ClientThread(
                sock=srv,
                registry=registry,
                on_message=lambda _sid, _msg: None,
                on_disconnect=disconnected.append,
                socket_id=sid,
                ping_interval=None,
                close_timeout=0.1,
            )
            t.start()
            _send_client_handshake(cli)
            threads.append(t)
            client_socks[sid] = cli

        deadline = time.monotonic() + 0.5
        while set(registry.active_ids()) != {"c1", "c2", "c3"} and time.monotonic() < deadline:
            time.sleep(0.005)
        assert set(registry.active_ids()) == {"c1", "c2", "c3"}

        # Drop c3 abruptly mid-test; broadcast to c1 and c2 must still succeed.
        client_socks["c3"].close()
        threads[2].join(timeout=2.0)

        def _send_broadcast(idx: int) -> None:
            registry.broadcast({"event": "bcast", "seq": idx})

        def _send_unicast(sid: str, idx: int) -> None:
            registry.unicast(sid, {"event": "ucast", "to": sid, "seq": idx})

        workers = [
            threading.Thread(target=_send_broadcast, args=(i,)) for i in range(5)
        ] + [
            threading.Thread(target=_send_unicast, args=("c1", i)) for i in range(3)
        ] + [
            threading.Thread(target=_send_unicast, args=("c2", i)) for i in range(3)
        ]
        for w in workers:
            w.start()
        for w in workers:
            w.join(timeout=2.0)

        for sid in ("c1", "c2"):
            msgs = [_recv_server_json(client_socks[sid]) for _ in range(8)]
            bcasts = sorted(m["seq"] for m in msgs if m["event"] == "bcast")
            ucasts = [m for m in msgs if m["event"] == "ucast"]
            assert bcasts == [0, 1, 2, 3, 4]
            assert sorted(m["seq"] for m in ucasts) == [0, 1, 2]
            assert all(m["to"] == sid for m in ucasts)
            client_socks[sid].sendall(_build_client_frame(0x8, struct.pack("!H", 1000)))

        for t in threads[:2]:
            t.join(timeout=2.0)
            assert not t.is_alive()

        assert registry.active_ids() == []
        assert set(disconnected) == {"c1", "c2", "c3"}
    finally:
        for cli in client_socks.values():
            cli.close()
        registry.close_all()


def test_stalled_handshake_times_out_without_registering() -> None:
    """ClientThread exits cleanly without registering when client stalls during handshake."""
    registry = ConnectionRegistry()
    disconnected: list[str] = []

    srv_sock, cli_sock = socket.socketpair()
    thread = ClientThread(
        sock=srv_sock,
        registry=registry,
        on_message=lambda _sid, _msg: None,
        on_disconnect=disconnected.append,
        socket_id="sock-stalled",
        ping_interval=None,
        close_timeout=0.1,
        handshake_timeout=0.05,
    )
    thread.start()
    try:
        thread.join(timeout=1.5)
        assert not thread.is_alive()
        assert registry.active_ids() == []
        assert disconnected == []
    finally:
        cli_sock.close()
        registry.close_all()


def test_ping_timeout_disconnects_silent_client() -> None:
    """ClientThread detects silent connection loss when keepalive ping is not answered."""
    import time

    registry = ConnectionRegistry()
    disconnected: list[str] = []
    disconnected_event = threading.Event()

    def on_disconnect(sid: str) -> None:
        disconnected.append(sid)
        disconnected_event.set()

    srv_sock, cli_sock = socket.socketpair()
    cli_sock.settimeout(2.0)
    thread = ClientThread(
        sock=srv_sock,
        registry=registry,
        on_message=lambda _sid, _msg: None,
        on_disconnect=on_disconnect,
        socket_id="sock-silent",
        ping_interval=0.15,
        ping_timeout=0.15,
        close_timeout=0.1,
        handshake_timeout=1.0,
    )
    thread.start()
    try:
        _send_client_handshake(cli_sock)
        deadline = time.monotonic() + 0.5
        while "sock-silent" not in registry.active_ids() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert "sock-silent" in registry.active_ids()

        # Client never sends Pong frames back; keepalive must drop it promptly.
        assert disconnected_event.wait(timeout=2.0)
        thread.join(timeout=2.0)
        assert not thread.is_alive()
        assert registry.active_ids() == []
        assert disconnected == ["sock-silent"]
    finally:
        cli_sock.close()
        registry.close_all()
