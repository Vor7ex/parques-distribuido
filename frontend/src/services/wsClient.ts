import type {
  ClientToServerEnvelope,
  ServerToClientEnvelope,
} from '../contracts/events';
import { createMockServer } from './mockServer';
import { createSharedMockTransport } from './sharedMockTransport';

export type ConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export type TransportMode = 'mock' | 'ws';

export interface TransportEnv {
  VITE_WS_URL?: string;
  VITE_USE_MOCK?: string;
  MODE?: string;
  PROD?: boolean;
}

export interface WebSocketLocationLike {
  protocol: string;
  host: string;
}

export interface GameTransport {
  readonly mode: TransportMode;
  connect(): void;
  disconnect(): void;
  send(envelope: ClientToServerEnvelope): void;
  subscribe(listener: (message: ServerToClientEnvelope) => void): () => void;
  onStatusChange(listener: (status: ConnectionStatus) => void): () => void;
}

export interface CreateGameTransportOptions {
  env?: TransportEnv;
  createMock?: () => GameTransport;
  WebSocketCtor?: typeof WebSocket;
  sharedTabs?: boolean;
  location?: WebSocketLocationLike;
}

function shouldUseSharedMock(explicit?: boolean): boolean {
  if (explicit !== undefined) {
    return explicit;
  }
  const isVitest =
    typeof import.meta.env === 'object' && import.meta.env.MODE === 'test';
  return (
    !isVitest &&
    typeof BroadcastChannel === 'function' &&
    typeof window !== 'undefined' &&
    typeof window.localStorage !== 'undefined'
  );
}

export function resolveTransportMode(
  env: TransportEnv = import.meta.env,
): TransportMode {
  if (env.VITE_USE_MOCK === 'true' || env.MODE === 'mock') {
    return 'mock';
  }
  if (env.VITE_WS_URL?.trim()) {
    return 'ws';
  }
  return env.PROD ? 'ws' : 'mock';
}

export function resolveWebSocketUrl(
  rawUrl?: string,
  locationLike: WebSocketLocationLike | undefined =
    typeof window !== 'undefined' ? window.location : undefined,
): string {
  const trimmed = rawUrl?.trim();
  if (trimmed && !trimmed.startsWith('/')) {
    return trimmed;
  }
  if (!locationLike?.host) {
    throw new Error(
      'VITE_WS_URL o window.location es requerido para modo WebSocket.',
    );
  }
  const wsProtocol = locationLike.protocol === 'https:' ? 'wss:' : 'ws:';
  const path = trimmed && trimmed.startsWith('/') ? trimmed : '/ws';
  return `${wsProtocol}//${locationLike.host}${path}`;
}

function isServerEnvelope(value: unknown): value is ServerToClientEnvelope {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.event === 'string' &&
    (candidate.delivery === 'unicast' || candidate.delivery === 'broadcast') &&
    typeof candidate.payload === 'object' &&
    candidate.payload !== null &&
    !Array.isArray(candidate.payload)
  );
}

export function createWebSocketClient(
  url: string,
  WebSocketCtor: typeof WebSocket = globalThis.WebSocket,
): GameTransport {
  let socket: WebSocket | null = null;
  const pendingQueue: string[] = [];
  const messageListeners = new Set<(message: ServerToClientEnvelope) => void>();
  const statusListeners = new Set<(status: ConnectionStatus) => void>();

  const notifyStatus = (status: ConnectionStatus): void => {
    for (const listener of statusListeners) {
      listener(status);
    }
  };

  const connect = (): void => {
    if (
      socket &&
      (socket.readyState === WebSocketCtor.CONNECTING ||
        socket.readyState === WebSocketCtor.OPEN)
    ) {
      return;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocketCtor(url);
    } catch {
      notifyStatus('error');
      return;
    }
    socket = ws;
    notifyStatus('connecting');

    ws.onopen = () => {
      if (socket !== ws) {
        return;
      }
      notifyStatus('connected');
      while (pendingQueue.length > 0 && ws.readyState === WebSocketCtor.OPEN) {
        const frame = pendingQueue.shift();
        if (frame !== undefined) {
          ws.send(frame);
        }
      }
    };

    ws.onmessage = (event: MessageEvent<unknown>) => {
      if (typeof event.data !== 'string') {
        return;
      }
      try {
        const parsed: unknown = JSON.parse(event.data);
        if (!isServerEnvelope(parsed)) {
          return;
        }
        for (const listener of messageListeners) {
          listener(parsed);
        }
      } catch {
        return;
      }
    };

    ws.onerror = () => {
      if (socket === ws) {
        notifyStatus('error');
      }
    };

    ws.onclose = () => {
      if (socket === ws) {
        socket = null;
        pendingQueue.length = 0;
        notifyStatus('disconnected');
      }
    };
  };

  const disconnect = (): void => {
    pendingQueue.length = 0;
    if (!socket) {
      return;
    }
    const active = socket;
    socket = null;
    active.onopen = null;
    active.onmessage = null;
    active.onerror = null;
    active.onclose = null;
    active.close();
    notifyStatus('disconnected');
  };

  const send = (envelope: ClientToServerEnvelope): void => {
    if (
      !socket ||
      socket.readyState === WebSocketCtor.CLOSING ||
      socket.readyState === WebSocketCtor.CLOSED
    ) {
      notifyStatus('error');
      return;
    }

    const serialized = JSON.stringify(envelope);
    if (socket.readyState === WebSocketCtor.CONNECTING) {
      pendingQueue.push(serialized);
      return;
    }
    socket.send(serialized);
  };

  const subscribe = (
    listener: (message: ServerToClientEnvelope) => void,
  ): (() => void) => {
    messageListeners.add(listener);
    return () => {
      messageListeners.delete(listener);
    };
  };

  const onStatusChange = (
    listener: (status: ConnectionStatus) => void,
  ): (() => void) => {
    statusListeners.add(listener);
    return () => {
      statusListeners.delete(listener);
    };
  };

  return {
    mode: 'ws',
    connect,
    disconnect,
    send,
    subscribe,
    onStatusChange,
  };
}

export function createGameTransport(
  options: CreateGameTransportOptions = {},
): GameTransport {
  const env = options.env ?? import.meta.env;
  const mode = resolveTransportMode(env);

  if (mode === 'mock') {
    if (options.createMock) {
      return options.createMock();
    }
    return shouldUseSharedMock(options.sharedTabs)
      ? createSharedMockTransport()
      : createMockServer();
  }

  const url = resolveWebSocketUrl(env.VITE_WS_URL, options.location);
  return createWebSocketClient(url, options.WebSocketCtor);
}
