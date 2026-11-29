import type {
  ClientToServerEnvelope,
  DieValue,
  ServerToClientEnvelope,
} from '../contracts/events';
import {
  createMockEngine,
  type MockServerSnapshot,
} from './mockServer';
import type { ConnectionStatus, GameTransport } from './wsClient';

export interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener?(
    type: 'message',
    listener: (event: MessageEvent) => void,
  ): void;
  removeEventListener?(
    type: 'message',
    listener: (event: MessageEvent) => void,
  ): void;
  onmessage: ((event: MessageEvent) => void) | null;
  close(): void;
}

export interface SharedMockOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  createChannel?: (name: string) => ChannelLike;
  storageKey?: string;
  channelName?: string;
  tabId?: string;
  now?: () => number;
  rollDice?: () => [DieValue, DieValue];
  registerUnloadCleanup?: boolean;
}

export interface SharedMockTransport extends GameTransport {
  cleanupTab(): void;
}

interface PersistedMockState {
  snapshot: MockServerSnapshot;
  tabSessions: Record<string, string>;
  activeTabs: Record<string, number>;
}

type ChannelPacket =
  | {
      type: 'BROADCAST';
      originTabId: string;
      messages: ServerToClientEnvelope[];
    }
  | {
      type: 'SYNC_RELAY';
      originTabId: string;
      targetTabIds: string[];
      message: ServerToClientEnvelope;
    };

const DEFAULT_STORAGE_KEY = 'parques_distribuido_mock_state_v3';
const DEFAULT_CHANNEL_NAME = 'parques_distribuido_mock_channel';

function createTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `tab-${crypto.randomUUID()}`;
  }
  return `tab-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

function createDefaultChannel(name: string): ChannelLike {
  return new BroadcastChannel(name) as unknown as ChannelLike;
}

function isPersistedState(value: unknown): value is PersistedMockState {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.snapshot === 'object' &&
    candidate.snapshot !== null &&
    typeof candidate.tabSessions === 'object' &&
    candidate.tabSessions !== null &&
    typeof candidate.activeTabs === 'object' &&
    candidate.activeTabs !== null
  );
}

export function createSharedMockTransport(
  options: SharedMockOptions = {},
): SharedMockTransport {
  const now = options.now ?? (() => Date.now());
  const engine = createMockEngine({ now, rollDice: options.rollDice });
  const storage = options.storage ?? window.localStorage;
  const createChannel = options.createChannel ?? createDefaultChannel;
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
  const channelName = options.channelName ?? DEFAULT_CHANNEL_NAME;
  const tabId = options.tabId ?? createTabId();
  const shouldRegisterUnload = options.registerUnloadCleanup ?? true;

  let connected = false;
  let channel: ChannelLike | null = null;
  let unloadHandler: (() => void) | null = null;

  const messageListeners = new Set<(message: ServerToClientEnvelope) => void>();
  const statusListeners = new Set<(status: ConnectionStatus) => void>();

  const emitStatus = (status: ConnectionStatus): void => {
    for (const listener of statusListeners) {
      listener(status);
    }
  };

  const deliverLocal = (messages: ServerToClientEnvelope[]): void => {
    for (const msg of messages) {
      for (const listener of messageListeners) {
        listener(msg);
      }
    }
  };

  const loadPersisted = (): PersistedMockState => {
    try {
      const raw = storage.getItem(storageKey);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isPersistedState(parsed)) {
          return parsed;
        }
      }
    } catch {
      return {
        snapshot: engine.getSnapshot(),
        tabSessions: {},
        activeTabs: {},
      };
    }
    return {
      snapshot: engine.getSnapshot(),
      tabSessions: {},
      activeTabs: {},
    };
  };

  const savePersisted = (persisted: PersistedMockState): void => {
    storage.setItem(storageKey, JSON.stringify(persisted));
  };

  const captureEngineSend = (
    envelope: ClientToServerEnvelope,
  ): ServerToClientEnvelope[] => {
    const captured: ServerToClientEnvelope[] = [];
    const unsubscribe = engine.subscribe((msg) => {
      captured.push(msg);
    });
    engine.send(envelope);
    unsubscribe();
    return captured;
  };

  const handleChannelMessage = (event: MessageEvent): void => {
    const packet = event.data as ChannelPacket | undefined;
    if (!packet || packet.originTabId === tabId) {
      return;
    }
    if (packet.type === 'BROADCAST') {
      deliverLocal(packet.messages);
      return;
    }
    if (packet.type === 'SYNC_RELAY' && packet.targetTabIds.includes(tabId)) {
      deliverLocal([packet.message]);
    }
  };

  const attachChannel = (target: ChannelLike): void => {
    if (typeof target.addEventListener === 'function') {
      target.addEventListener('message', handleChannelMessage);
      return;
    }
    target.onmessage = handleChannelMessage;
  };

  const detachChannel = (target: ChannelLike): void => {
    if (typeof target.removeEventListener === 'function') {
      target.removeEventListener('message', handleChannelMessage);
    }
    if (target.onmessage === handleChannelMessage) {
      target.onmessage = null;
    }
    target.close();
  };

  const postPacket = (packet: ChannelPacket): void => {
    if (channel) {
      channel.postMessage(packet);
      return;
    }
    const temp = createChannel(channelName);
    temp.postMessage(packet);
    temp.close();
  };

  const publishBroadcasts = (broadcasts: ServerToClientEnvelope[]): void => {
    if (broadcasts.length === 0) {
      return;
    }
    postPacket({
      type: 'BROADCAST',
      originTabId: tabId,
      messages: broadcasts,
    });
  };

  const revokeOwnTabAndSyncRoom = (
    persisted: PersistedMockState,
  ): ServerToClientEnvelope[] => {
    const broadcasts: ServerToClientEnvelope[] = [];
    const ownedTokens = Object.entries(persisted.tabSessions)
      .filter(([, ownerTab]) => ownerTab === tabId)
      .map(([token]) => token);

    for (const token of ownedTokens) {
      delete persisted.tabSessions[token];
      const emitted = captureEngineSend({
        event: 'auth.logout',
        session_token: token,
        payload: {},
      });
      for (const msg of emitted) {
        if (msg.delivery === 'broadcast') {
          broadcasts.push(msg);
        }
      }
    }

    const snap = engine.getSnapshot();
    const activeSessionUserIds = new Set(
      snap.sessions.map(([, session]) => session.userId),
    );
    const hasLiveHumanInRoom = snap.room.participants.some(
      (participant) =>
        !participant.isBot && activeSessionUserIds.has(participant.participantId),
    );
    if (
      (Object.keys(persisted.activeTabs).length === 0 || !hasLiveHumanInRoom) &&
      (snap.room.participants.length > 0 || snap.room.status !== 'WAITING')
    ) {
      engine.resetRoom();
      broadcasts.push(engine.getRoomStateEnvelope(null));
    }

    return broadcasts;
  };

  const cleanupTab = (): void => {
    const persisted = loadPersisted();
    delete persisted.activeTabs[tabId];

    engine.restoreSnapshot(persisted.snapshot);
    engine.connect();
    const broadcasts = revokeOwnTabAndSyncRoom(persisted);
    persisted.snapshot = engine.getSnapshot();
    savePersisted(persisted);

    publishBroadcasts(broadcasts);
  };

  const connect = (): void => {
    if (!channel) {
      channel = createChannel(channelName);
      attachChannel(channel);
    }

    const persisted = loadPersisted();
    engine.restoreSnapshot(persisted.snapshot);
    engine.connect();
    persisted.activeTabs[tabId] = now();
    const broadcasts = revokeOwnTabAndSyncRoom(persisted);
    persisted.snapshot = engine.getSnapshot();
    savePersisted(persisted);
    publishBroadcasts(broadcasts);

    if (
      shouldRegisterUnload &&
      typeof window !== 'undefined' &&
      !unloadHandler
    ) {
      unloadHandler = () => cleanupTab();
      window.addEventListener('pagehide', unloadHandler);
    }

    connected = true;
    emitStatus('connected');
  };

  const disconnect = (): void => {
    connected = false;
    cleanupTab();
    if (unloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', unloadHandler);
      unloadHandler = null;
    }
    if (channel) {
      detachChannel(channel);
      channel = null;
    }
    engine.disconnect();
    emitStatus('disconnected');
  };

  const send = (envelope: ClientToServerEnvelope): void => {
    if (!connected) {
      emitStatus('error');
      return;
    }

    const persisted = loadPersisted();
    engine.restoreSnapshot(persisted.snapshot);
    engine.connect();

    const captured = captureEngineSend(envelope);

    for (const msg of captured) {
      if (msg.event === 'auth.authenticated') {
        persisted.tabSessions[msg.payload.session_token] = tabId;
      } else if (
        msg.event === 'auth.logged_out' &&
        'session_token' in envelope
      ) {
        delete persisted.tabSessions[envelope.session_token];
      } else if (
        msg.event === 'server.error' &&
        msg.payload.code === 'UNAUTHENTICATED' &&
        'session_token' in envelope
      ) {
        delete persisted.tabSessions[envelope.session_token];
      }
    }

    persisted.activeTabs[tabId] = now();
    const nextSnapshot = engine.getSnapshot();
    persisted.snapshot = nextSnapshot;
    savePersisted(persisted);

    const localMessages = [...captured];
    const hasLogin = captured.some((m) => m.event === 'auth.authenticated');
    if (
      hasLogin &&
      (nextSnapshot.room.participants.length > 0 ||
        nextSnapshot.room.status !== 'WAITING')
    ) {
      localMessages.push(engine.getRoomStateEnvelope(envelope.request_id));
    }
    deliverLocal(localMessages);

    const broadcasts = captured.filter((m) => m.delivery === 'broadcast');
    publishBroadcasts(broadcasts);

    const syncRequest = captured.find((m) => m.event === 'time.sync_request');
    if (syncRequest && nextSnapshot.room.syncPendingUserIds.length > 0) {
      const pendingUsers = new Set(nextSnapshot.room.syncPendingUserIds);
      const userTabMap = new Map<string, string>();
      for (const [token, session] of nextSnapshot.sessions) {
        if (pendingUsers.has(session.userId)) {
          const ownerTab = persisted.tabSessions[token];
          if (ownerTab && ownerTab !== tabId) {
            userTabMap.set(ownerTab, token);
          }
        }
      }
      const targetTabIds = Array.from(userTabMap.keys());
      if (targetTabIds.length > 0) {
        postPacket({
          type: 'SYNC_RELAY',
          originTabId: tabId,
          targetTabIds,
          message: syncRequest,
        });
      }
    }
  };

  return {
    mode: 'mock',
    connect,
    disconnect,
    send,
    subscribe: (listener) => {
      messageListeners.add(listener);
      return () => {
        messageListeners.delete(listener);
      };
    },
    onStatusChange: (listener) => {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    cleanupTab,
  };
}
