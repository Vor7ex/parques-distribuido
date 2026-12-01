import { describe, expect, it, vi } from 'vitest';
import {
  buildClientEnvelope,
  type ServerToClientEnvelope,
} from '../src/contracts/events';
import {
  createGameTransport,
  createWebSocketClient,
  resolveTransportMode,
  resolveWebSocketUrl,
  type ConnectionStatus,
  type GameTransport,
} from '../src/services/wsClient';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close'));
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitMessage(data: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }

  emitError(): void {
    this.onerror?.(new Event('error'));
  }

  emitAbruptClose(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close'));
  }
}

describe('services/wsClient (T015)', () => {
  it('selects mock or ws transport mode from env configuration', () => {
    expect(resolveTransportMode({})).toBe('mock');
    expect(resolveTransportMode({ VITE_WS_URL: '   ' })).toBe('mock');
    expect(
      resolveTransportMode({
        VITE_WS_URL: 'ws://localhost:8765',
        VITE_USE_MOCK: 'true',
      }),
    ).toBe('mock');
    expect(
      resolveTransportMode({
        VITE_WS_URL: 'ws://localhost:8765',
      }),
    ).toBe('ws');
    expect(resolveTransportMode({ MODE: 'mock' })).toBe('mock');
    expect(resolveTransportMode({ PROD: true })).toBe('ws');
    expect(resolveTransportMode({ PROD: true, VITE_USE_MOCK: 'true' })).toBe(
      'mock',
    );

    expect(
      resolveWebSocketUrl(undefined, { protocol: 'http:', host: 'parques.local:8765' }),
    ).toBe('ws://parques.local:8765/ws');
    expect(
      resolveWebSocketUrl(undefined, {
        protocol: 'https:',
        host: 'parques.up.railway.app',
      }),
    ).toBe('wss://parques.up.railway.app/ws');
    expect(
      resolveWebSocketUrl('/custom-ws', {
        protocol: 'https:',
        host: 'parques.up.railway.app',
      }),
    ).toBe('wss://parques.up.railway.app/custom-ws');
    expect(
      resolveWebSocketUrl('ws://localhost:8765', {
        protocol: 'https:',
        host: 'ignored.example.com',
      }),
    ).toBe('ws://localhost:8765');

    FakeWebSocket.instances = [];
    const sameOriginTransport = createGameTransport({
      env: { PROD: true },
      location: { protocol: 'https:', host: 'parques.up.railway.app' },
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });
    expect(sameOriginTransport.mode).toBe('ws');
    sameOriginTransport.connect();
    expect(FakeWebSocket.instances[0].url).toBe(
      'wss://parques.up.railway.app/ws',
    );

    const mockTransport: GameTransport = {
      mode: 'mock',
      connect: vi.fn(),
      disconnect: vi.fn(),
      send: vi.fn(),
      subscribe: () => () => {},
      onStatusChange: () => () => {},
    };
    const selected = createGameTransport({
      env: { VITE_WS_URL: '   ' },
      createMock: () => mockTransport,
    });
    expect(selected.mode).toBe('mock');
  });

  it('connects once, tracks status transitions, and flushes queued sends on open', () => {
    FakeWebSocket.instances = [];
    const client = createWebSocketClient(
      'ws://localhost:8765',
      FakeWebSocket as unknown as typeof WebSocket,
    );
    const statuses: ConnectionStatus[] = [];
    client.onStatusChange((status) => statuses.push(status));

    client.connect();
    client.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(statuses).toEqual(['connecting']);

    const loginMsg = buildClientEnvelope('auth.login', {
      username: 'ana',
      password: 'secret-password',
    });
    client.send(loginMsg);

    const socket = FakeWebSocket.instances[0];
    expect(socket.sent).toHaveLength(0);

    socket.emitOpen();
    expect(statuses).toEqual(['connecting', 'connected']);
    expect(socket.sent).toEqual([JSON.stringify(loginMsg)]);

    client.disconnect();
    expect(statuses).toEqual(['connecting', 'connected', 'disconnected']);
  });

  it('delivers typed unicast and broadcast envelopes and honors unsubscribe', () => {
    FakeWebSocket.instances = [];
    const client = createWebSocketClient(
      'ws://localhost:8765',
      FakeWebSocket as unknown as typeof WebSocket,
    );
    const received: ServerToClientEnvelope[] = [];
    const unsubscribe = client.subscribe((msg) => received.push(msg));

    client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.emitOpen();

    const unicastMsg: ServerToClientEnvelope = {
      event: 'auth.authenticated',
      delivery: 'unicast',
      timestamp_ms: 1795980000100,
      payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
    };
    const broadcastMsg: ServerToClientEnvelope = {
      event: 'room.state_updated',
      delivery: 'broadcast',
      timestamp_ms: 1795980000200,
      room_id: 'global',
      payload: {
        status: 'WAITING',
        locked: false,
        host_user_id: 'u-1',
        participants: [],
      },
    };

    socket.emitMessage(JSON.stringify(unicastMsg));
    unsubscribe();
    socket.emitMessage(JSON.stringify(broadcastMsg));

    expect(received).toEqual([unicastMsg]);
  });

  it('ignores malformed JSON, non-envelope objects, and binary frames safely', () => {
    FakeWebSocket.instances = [];
    const client = createWebSocketClient(
      'ws://localhost:8765',
      FakeWebSocket as unknown as typeof WebSocket,
    );
    const received: ServerToClientEnvelope[] = [];
    client.subscribe((msg) => received.push(msg));

    client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.emitOpen();

    expect(() => {
      socket.emitMessage('{malformed json');
      socket.emitMessage('null');
      socket.emitMessage(JSON.stringify({ foo: 'bar' }));
      socket.emitMessage(new ArrayBuffer(8));
    }).not.toThrow();

    expect(received).toHaveLength(0);
  });

  it('handles socket errors, abrupt closes, and clears queued sends on disconnect', () => {
    FakeWebSocket.instances = [];
    const client = createWebSocketClient(
      'ws://localhost:8765',
      FakeWebSocket as unknown as typeof WebSocket,
    );
    const statuses: ConnectionStatus[] = [];
    client.onStatusChange((status) => statuses.push(status));

    const rollMsg = buildClientEnvelope(
      'match.roll_dice',
      {},
      { sessionToken: 'tok-1' },
    );

    expect(() => client.send(rollMsg)).not.toThrow();
    expect(statuses).toContain('error');

    client.connect();
    const socket = FakeWebSocket.instances[0];
    client.send(rollMsg);
    client.disconnect();
    expect(socket.sent).toHaveLength(0);

    client.connect();
    const secondSocket = FakeWebSocket.instances[1];
    secondSocket.emitError();
    secondSocket.emitAbruptClose();

    expect(statuses).toContain('error');
    expect(statuses[statuses.length - 1]).toBe('disconnected');
  });

  it('transitions to error instead of throwing if WebSocket constructor fails', () => {
    class ThrowingWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      constructor() {
        throw new DOMException('Invalid URL', 'SyntaxError');
      }
    }

    const client = createWebSocketClient(
      'invalid://url',
      ThrowingWebSocket as unknown as typeof WebSocket,
    );
    const statuses: ConnectionStatus[] = [];
    client.onStatusChange((status) => statuses.push(status));

    expect(() => client.connect()).not.toThrow();
    expect(statuses).toEqual(['error']);
  });

  it('rejects incoming envelopes whose payload is an array instead of a plain object', () => {
    FakeWebSocket.instances = [];
    const client = createWebSocketClient(
      'ws://localhost:8765',
      FakeWebSocket as unknown as typeof WebSocket,
    );
    const received: ServerToClientEnvelope[] = [];
    client.subscribe((msg) => received.push(msg));

    client.connect();
    const socket = FakeWebSocket.instances[0];
    socket.emitOpen();

    socket.emitMessage(
      JSON.stringify({
        event: 'auth.registered',
        delivery: 'unicast',
        timestamp_ms: 1795980000001,
        payload: [],
      }),
    );

    expect(received).toHaveLength(0);
  });

  it('ignores late close events from a replaced socket connection', () => {
    FakeWebSocket.instances = [];
    const client = createWebSocketClient(
      'ws://localhost:8765',
      FakeWebSocket as unknown as typeof WebSocket,
    );
    const statuses: ConnectionStatus[] = [];
    client.onStatusChange((status) => statuses.push(status));

    client.connect();
    const firstSocket = FakeWebSocket.instances[0];
    const staleOnClose = firstSocket.onclose;
    firstSocket.emitOpen();

    client.disconnect();
    client.connect();
    const secondSocket = FakeWebSocket.instances[1];
    secondSocket.emitOpen();

    staleOnClose?.(new CloseEvent('close'));

    expect(statuses[statuses.length - 1]).toBe('connected');
  });

  it('allows disconnect before connect and stops status updates after unsubscribe', () => {
    FakeWebSocket.instances = [];
    const client = createWebSocketClient(
      'ws://localhost:8765',
      FakeWebSocket as unknown as typeof WebSocket,
    );
    const statuses: ConnectionStatus[] = [];

    expect(() => client.disconnect()).not.toThrow();

    const unsubscribe = client.onStatusChange((status) => statuses.push(status));
    client.connect();
    unsubscribe();
    FakeWebSocket.instances[0].emitOpen();

    expect(statuses).toEqual(['connecting']);
  });
});
