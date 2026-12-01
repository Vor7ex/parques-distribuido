import { describe, expect, it } from 'vitest';
import type { ServerToClientEnvelope } from '../src/contracts/events';
import {
  createSharedMockTransport,
  type ChannelLike,
} from '../src/services/sharedMockTransport';

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function createSimpleChannelHub() {
  const listenersByPeer = new Map<symbol, Set<(event: MessageEvent) => void>>();

  const createChannel = (): ChannelLike => {
    const id = Symbol('peer');
    const listeners = new Set<(event: MessageEvent) => void>();
    listenersByPeer.set(id, listeners);

    return {
      onmessage: null,
      postMessage: (data) => {
        const event = { data } as MessageEvent;
        for (const [otherId, otherListeners] of listenersByPeer) {
          if (otherId === id) {
            continue;
          }
          for (const listener of otherListeners) {
            listener(event);
          }
        }
      },
      addEventListener: (_type, listener) => {
        listeners.add(listener);
      },
      removeEventListener: (_type, listener) => {
        listeners.delete(listener);
      },
      close: () => {
        listenersByPeer.delete(id);
        listeners.clear();
      },
    };
  };

  return { createChannel };
}

function registerAndLogin(
  transport: ReturnType<typeof createSharedMockTransport>,
  received: ServerToClientEnvelope[],
  username: string,
): string {
  transport.send({
    event: 'auth.register',
    request_id: `reg-${username}`,
    payload: { username, password: 'secreto123' },
  });
  transport.send({
    event: 'auth.login',
    request_id: `login-${username}`,
    payload: { username, password: 'secreto123' },
  });
  const auth = [...received]
    .reverse()
    .find((m) => m.event === 'auth.authenticated');
  if (!auth || auth.event !== 'auth.authenticated') {
    throw new Error(`No auth token for ${username}`);
  }
  return auth.payload.session_token;
}

describe('services/sharedMockTransport', () => {
  it('shares registered accounts, room joins and color selection between tabs while keeping unicast private', () => {
    const storage = createMemoryStorage();
    const hub = createSimpleChannelHub();

    const tabA = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-a',
      registerUnloadCleanup: false,
    });
    const tabB = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-b',
      registerUnloadCleanup: false,
    });

    const receivedA: ServerToClientEnvelope[] = [];
    const receivedB: ServerToClientEnvelope[] = [];
    tabA.subscribe((msg) => receivedA.push(msg));
    tabB.subscribe((msg) => receivedB.push(msg));

    tabA.connect();
    tabB.connect();

    const tokenA = registerAndLogin(tabA, receivedA, 'ana');
    expect(receivedB.some((m) => m.event === 'auth.registered')).toBe(false);
    expect(receivedB.some((m) => m.event === 'auth.authenticated')).toBe(false);

    tabA.send({
      event: 'room.join',
      request_id: 'r-3',
      session_token: tokenA,
      room_id: 'global',
      payload: {},
    });
    tabA.send({
      event: 'room.select_color',
      request_id: 'r-4',
      session_token: tokenA,
      room_id: 'global',
      payload: { color: 'RED' },
    });

    expect(
      receivedB.filter((m) => m.event === 'room.state_updated').length,
    ).toBeGreaterThanOrEqual(2);

    const tokenB = registerAndLogin(tabB, receivedB, 'carlos');
    tabB.send({
      event: 'room.join',
      request_id: 'r-7',
      session_token: tokenB,
      room_id: 'global',
      payload: {},
    });
    tabB.send({
      event: 'room.select_color',
      request_id: 'r-8',
      session_token: tokenB,
      room_id: 'global',
      payload: { color: 'RED' },
    });

    const errB = receivedB.find(
      (m) => m.event === 'server.error' && m.payload.code === 'COLOR_TAKEN',
    );
    expect(errB).toBeDefined();
    expect(receivedA.some((m) => m.event === 'server.error')).toBe(false);

    const lastRoomA = [...receivedA]
      .reverse()
      .find((m) => m.event === 'room.state_updated');
    expect(lastRoomA?.event).toBe('room.state_updated');
    if (lastRoomA && lastRoomA.event === 'room.state_updated') {
      expect(lastRoomA.payload.participants).toHaveLength(2);
      expect(lastRoomA.payload.host_user_id).toBe('u-1');
    }

    tabA.disconnect();
    tabB.disconnect();
  });

  it('delivers current room state snapshot immediately when a second tab logs in after first joined', () => {
    const storage = createMemoryStorage();
    const hub = createSimpleChannelHub();

    const tabA = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-a',
      registerUnloadCleanup: false,
    });
    const receivedA: ServerToClientEnvelope[] = [];
    tabA.subscribe((msg) => receivedA.push(msg));
    tabA.connect();

    const tokenA = registerAndLogin(tabA, receivedA, 'ana');
    tabA.send({
      event: 'room.join',
      request_id: 'r-3',
      session_token: tokenA,
      room_id: 'global',
      payload: {},
    });

    const tabB = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-b',
      registerUnloadCleanup: false,
    });
    const receivedB: ServerToClientEnvelope[] = [];
    tabB.subscribe((msg) => receivedB.push(msg));
    tabB.connect();

    registerAndLogin(tabB, receivedB, 'carlos');

    const roomForB = receivedB.find((m) => m.event === 'room.state_updated');
    expect(roomForB).toBeDefined();
    if (roomForB && roomForB.event === 'room.state_updated') {
      expect(roomForB.payload.participants).toHaveLength(1);
      expect(roomForB.payload.participants[0].display_name).toBe('ana');
    }

    tabA.disconnect();
    tabB.disconnect();
  });

  it('removes tab participant and reassigns host when a tab leaves on unload', () => {
    const storage = createMemoryStorage();
    const hub = createSimpleChannelHub();

    const tabA = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-a',
      registerUnloadCleanup: false,
    });
    const tabB = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-b',
      registerUnloadCleanup: false,
    });

    const receivedA: ServerToClientEnvelope[] = [];
    const receivedB: ServerToClientEnvelope[] = [];
    tabA.subscribe((msg) => receivedA.push(msg));
    tabB.subscribe((msg) => receivedB.push(msg));

    tabA.connect();
    tabB.connect();

    const tokenA = registerAndLogin(tabA, receivedA, 'ana');
    tabA.send({
      event: 'room.join',
      request_id: 'r-3',
      session_token: tokenA,
      room_id: 'global',
      payload: {},
    });

    const tokenB = registerAndLogin(tabB, receivedB, 'carlos');
    tabB.send({
      event: 'room.join',
      request_id: 'r-6',
      session_token: tokenB,
      room_id: 'global',
      payload: {},
    });

    tabA.cleanupTab();

    const lastRoomB = [...receivedB]
      .reverse()
      .find((m) => m.event === 'room.state_updated');
    expect(lastRoomB?.event).toBe('room.state_updated');
    if (lastRoomB && lastRoomB.event === 'room.state_updated') {
      expect(lastRoomB.payload.participants).toHaveLength(1);
      expect(lastRoomB.payload.participants[0].display_name).toBe('carlos');
      expect(lastRoomB.payload.host_user_id).toBe(
        lastRoomB.payload.participants[0].participant_id,
      );
    }

    tabB.disconnect();
  });

  it('keeps room clean when strict mode calls disconnect and reconnect before any unload', () => {
    const storage = createMemoryStorage();
    const hub = createSimpleChannelHub();

    const tabA = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-a',
      registerUnloadCleanup: false,
    });
    const receivedA: ServerToClientEnvelope[] = [];
    tabA.subscribe((msg) => receivedA.push(msg));

    tabA.connect();
    tabA.disconnect();
    tabA.connect();

    const token = registerAndLogin(tabA, receivedA, 'ana');
    expect(token).toBeTruthy();
    tabA.disconnect();
  });

  it('revokes orphaned sessions from room when the same tabId reconnects after losing client state', () => {
    const storage = createMemoryStorage();
    const hub = createSimpleChannelHub();

    const tabA = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-a',
      registerUnloadCleanup: false,
    });
    const tabB = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-b',
      registerUnloadCleanup: false,
    });

    const receivedA: ServerToClientEnvelope[] = [];
    const receivedB: ServerToClientEnvelope[] = [];
    tabA.subscribe((msg) => receivedA.push(msg));
    tabB.subscribe((msg) => receivedB.push(msg));

    tabA.connect();
    tabB.connect();

    const tokenA = registerAndLogin(tabA, receivedA, 'ana');
    tabA.send({
      event: 'room.join',
      request_id: 'r-1',
      session_token: tokenA,
      room_id: 'global',
      payload: {},
    });

    const tokenB = registerAndLogin(tabB, receivedB, 'carlos');
    tabB.send({
      event: 'room.join',
      request_id: 'r-2',
      session_token: tokenB,
      room_id: 'global',
      payload: {},
    });

    tabA.disconnect();

    const tabAReloaded = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-a',
      registerUnloadCleanup: false,
    });
    tabAReloaded.connect();

    const lastRoomB = [...receivedB]
      .reverse()
      .find((m) => m.event === 'room.state_updated');
    expect(lastRoomB?.event).toBe('room.state_updated');
    if (lastRoomB && lastRoomB.event === 'room.state_updated') {
      expect(lastRoomB.payload.participants).toHaveLength(1);
      expect(lastRoomB.payload.participants[0].display_name).toBe('carlos');
      expect(lastRoomB.payload.host_user_id).toBe(
        lastRoomB.payload.participants[0].participant_id,
      );
    }

    tabAReloaded.disconnect();
    tabB.disconnect();
  });

  it('keeps background tab sessions alive across idle time and clears room only when tabs unload', () => {
    let clock = 1000;
    const storage = createMemoryStorage();
    const hub = createSimpleChannelHub();

    const tabA = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-a',
      now: () => clock,
      registerUnloadCleanup: false,
    });
    const receivedA: ServerToClientEnvelope[] = [];
    tabA.subscribe((msg) => receivedA.push(msg));
    tabA.connect();

    const tokenA = registerAndLogin(tabA, receivedA, 'ana');
    tabA.send({
      event: 'room.join',
      request_id: 'r-1',
      session_token: tokenA,
      room_id: 'global',
      payload: {},
    });

    clock = 300000;

    const tabB = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-b',
      now: () => clock,
      registerUnloadCleanup: false,
    });
    const receivedB: ServerToClientEnvelope[] = [];
    tabB.subscribe((msg) => receivedB.push(msg));
    tabB.connect();

    registerAndLogin(tabB, receivedB, 'carlos');

    const roomForB = receivedB.find((m) => m.event === 'room.state_updated');
    expect(roomForB?.event).toBe('room.state_updated');
    if (roomForB && roomForB.event === 'room.state_updated') {
      expect(roomForB.payload.participants).toHaveLength(1);
      expect(roomForB.payload.participants[0].display_name).toBe('ana');
    }

    tabA.cleanupTab();
    tabB.cleanupTab();

    const tabC = createSharedMockTransport({
      storage,
      createChannel: hub.createChannel,
      tabId: 'tab-c',
      now: () => clock,
      registerUnloadCleanup: false,
    });
    const receivedC: ServerToClientEnvelope[] = [];
    tabC.subscribe((msg) => receivedC.push(msg));
    tabC.connect();

    registerAndLogin(tabC, receivedC, 'sofia');
    expect(receivedC.some((m) => m.event === 'room.state_updated')).toBe(false);

    tabA.disconnect();
    tabB.disconnect();
    tabC.disconnect();
  });

  it('supports opening three duplicated/fresh tabs with automatic tabIds without invalidating existing sessions', () => {
    const storage = createMemoryStorage();
    const hub = createSimpleChannelHub();

    const mountWithStrictMode = () => {
      const transport = createSharedMockTransport({
        storage,
        createChannel: hub.createChannel,
        registerUnloadCleanup: false,
      });
      const received: ServerToClientEnvelope[] = [];
      transport.subscribe((msg) => received.push(msg));
      transport.connect();
      transport.disconnect();
      transport.connect();
      return { transport, received };
    };

    const tab1 = mountWithStrictMode();
    const token1 = registerAndLogin(tab1.transport, tab1.received, 'ana');
    tab1.transport.send({
      event: 'room.join',
      request_id: 'r-1',
      session_token: token1,
      room_id: 'global',
      payload: {},
    });

    const tab2 = mountWithStrictMode();
    const token2 = registerAndLogin(tab2.transport, tab2.received, 'carlos');
    tab2.transport.send({
      event: 'room.join',
      request_id: 'r-2',
      session_token: token2,
      room_id: 'global',
      payload: {},
    });

    const tab3 = mountWithStrictMode();
    const token3 = registerAndLogin(tab3.transport, tab3.received, 'sofia');
    const preJoinTab3 = [...tab3.received]
      .reverse()
      .find((m) => m.event === 'room.state_updated');
    expect(preJoinTab3?.event).toBe('room.state_updated');
    if (preJoinTab3 && preJoinTab3.event === 'room.state_updated') {
      expect(preJoinTab3.payload.participants).toHaveLength(2);
    }

    tab3.transport.send({
      event: 'room.join',
      request_id: 'r-3',
      session_token: token3,
      room_id: 'global',
      payload: {},
    });

    for (const tab of [tab1, tab2, tab3]) {
      expect(tab.received.some((m) => m.event === 'server.error')).toBe(false);
      const lastRoom = [...tab.received]
        .reverse()
        .find((m) => m.event === 'room.state_updated');
      expect(lastRoom?.event).toBe('room.state_updated');
      if (lastRoom && lastRoom.event === 'room.state_updated') {
        expect(lastRoom.payload.participants).toHaveLength(3);
      }
    }

    tab1.transport.disconnect();
    tab2.transport.disconnect();
    tab3.transport.disconnect();
  });

  it('completes Berkeley sync and emits match.started across two tabs', () => {
    const storage = createMemoryStorage();
    const hub = createSimpleChannelHub();

    const tab1 = createSharedMockTransport({
      storage,
      createChannel: () => hub.createChannel(),
    });
    const tab2 = createSharedMockTransport({
      storage,
      createChannel: () => hub.createChannel(),
    });

    const received1: ServerToClientEnvelope[] = [];
    const received2: ServerToClientEnvelope[] = [];
    let token1 = '';
    let token2 = '';

    tab1.subscribe((msg) => {
      received1.push(msg);
      if (msg.event === 'time.sync_request') {
        tab1.send({
          event: 'time.sync_client_time',
          session_token: token1,
          room_id: 'global',
          payload: { sync_id: msg.payload.sync_id, client_time_ms: 1000 },
        });
      }
    });
    tab2.subscribe((msg) => {
      received2.push(msg);
      if (msg.event === 'time.sync_request') {
        tab2.send({
          event: 'time.sync_client_time',
          session_token: token2,
          room_id: 'global',
          payload: { sync_id: msg.payload.sync_id, client_time_ms: 1000 },
        });
      }
    });
    tab1.connect();
    tab2.connect();

    token1 = registerAndLogin(tab1, received1, 'ana');
    token2 = registerAndLogin(tab2, received2, 'luis');

    tab1.send({ event: 'room.join', session_token: token1, room_id: 'global', payload: {} });
    tab1.send({ event: 'room.select_color', session_token: token1, room_id: 'global', payload: { color: 'RED' } });
    tab2.send({ event: 'room.join', session_token: token2, room_id: 'global', payload: {} });
    tab2.send({ event: 'room.select_color', session_token: token2, room_id: 'global', payload: { color: 'YELLOW' } });

    tab1.send({ event: 'room.start_match', session_token: token1, room_id: 'global', payload: {} });

    expect(received1.some((m) => m.event === 'match.started')).toBe(true);
    expect(received2.some((m) => m.event === 'match.started')).toBe(true);

    tab1.disconnect();
    tab2.disconnect();
  });
});
