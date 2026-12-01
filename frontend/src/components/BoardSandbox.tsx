import { useCallback, useEffect, useRef, useState } from 'react';
import { App } from '../App';
import { SALIDA_NODE } from '../contracts/boardRules';
import type {
  ClientToServerEnvelope,
  DieValue,
  MatchFinishReason,
  MatchParticipantSummary,
  NodeId,
  ParticipantInfo,
  PlayerColor,
  ServerToClientEnvelope,
  TokenSnapshot,
  TurnPhase,
  UnicastPayloadByEvent,
} from '../contracts/events';
import { buildClientEnvelope } from '../contracts/events';
import {
  createMockEngine,
  type MockServerEngine,
  type MockServerSnapshot,
} from '../services/mockServer';
import type { GameTransport } from '../services/wsClient';
import styles from './BoardSandbox.module.css';

type ScenarioMode =
  | 'JAIL'
  | 'ON_TRACK'
  | 'MIXED_JAIL'
  | 'CAPTURE'
  | 'HOME_META'
  | 'THIRD_JAIL_FAIL'
  | 'URGENT_TIMER'
  | 'INITIAL_ROLL';

const SANDBOX_PLAYERS_SPEC: ReadonlyArray<{
  username: string;
  displayName: string;
  color: PlayerColor;
}> = [
  { username: 'ana', displayName: 'Ana', color: 'RED' },
  { username: 'luis', displayName: 'Luis', color: 'YELLOW' },
  { username: 'sofia', displayName: 'Sofía', color: 'BLUE' },
  { username: 'mateo', displayName: 'Mateo', color: 'GREEN' },
];

interface PlayerSession {
  userId: string;
  username: string;
  displayName: string;
  color: PlayerColor;
  sessionToken: string;
}

interface SandboxRuntime {
  engine: MockServerEngine | null;
  sessions: PlayerSession[];
  activeSessionUserId: string;
  activeParticipantId: string | null;
  turnPhase: TurnPhase | null;
  pendingInitialIds: string[];
  pendingRecommendation: UnicastPayloadByEvent['match.move_recommendation'] | null;
  latestTokens: TokenSnapshot[];
  controlAll: boolean;
  forcePairs: boolean;
  rollQueue: Array<[DieValue, DieValue]>;
  bootstrapped: boolean;
  uiMessageListener: ((msg: ServerToClientEnvelope) => void) | null;
  uiStatusListener: ((status: 'connected' | 'disconnected') => void) | null;
  bootstrapTimer: number | null;
  rivalTimer: number | null;
  initialTurnWaitMs: number | null;
  lastInitialWasTie: boolean;
}

function randomDie(): DieValue {
  return (Math.floor(Math.random() * 6) + 1) as DieValue;
}

function randomDice(): [DieValue, DieValue] {
  return [randomDie(), randomDie()];
}

function toParticipantDisplayMap(
  sessions: readonly PlayerSession[],
): Map<string, string> {
  return new Map(sessions.map((s) => [s.userId, s.displayName] as const));
}

function rewriteDisplayNames(
  msg: ServerToClientEnvelope,
  names: Map<string, string>,
): ServerToClientEnvelope {
  if (msg.event === 'room.state_updated') {
    return {
      ...msg,
      payload: {
        ...msg.payload,
        participants: msg.payload.participants.map((p) => ({
          ...p,
          display_name: names.get(p.participant_id) ?? p.display_name,
        })),
      },
    };
  }
  if (msg.event === 'match.initial_roll_result') {
    return {
      ...msg,
      payload: {
        ...msg.payload,
        display_name:
          names.get(msg.payload.participant_id) ?? msg.payload.display_name,
      },
    };
  }
  return msg;
}

function extractSnapshotData(
  engine: MockServerEngine,
  sessions: readonly PlayerSession[],
): {
  participants: ParticipantInfo[];
  tokens: TokenSnapshot[];
  matchId: string;
  turnOrder: string[];
} {
  const names = toParticipantDisplayMap(sessions);
  const snap = engine.getSnapshot();
  return {
    participants: snap.room.participants.map((p) => ({
      participant_id: p.participantId,
      display_name: names.get(p.participantId) ?? p.displayName,
      is_bot: false,
      color: p.color,
      connection_status: p.connectionStatus,
    })),
    tokens: snap.room.participants.flatMap((p) =>
      p.tokens.map((t) => ({
        participant_id: p.participantId,
        token_id: t.tokenId,
        color: t.color,
        node_id: t.nodeId,
        steps_from_salida: t.stepsFromSalida,
      })),
    ),
    matchId: snap.room.matchId ?? 'sandbox-match',
    turnOrder: [...snap.room.turnOrder],
  };
}

function setParticipantTokenPositions(
  snapshot: MockServerSnapshot,
  color: PlayerColor,
  positions: Partial<Record<0 | 1 | 2 | 3, { nodeId: NodeId; steps: number }>>,
): void {
  const participant = snapshot.room.participants.find((p) => p.color === color);
  if (!participant) {
    return;
  }
  participant.tokens = participant.tokens.map((token) => {
    const target = positions[token.tokenId];
    return target
      ? { ...token, nodeId: target.nodeId, stepsFromSalida: target.steps }
      : token;
  });
}

function seedSandboxStats(snapshot: MockServerSnapshot): void {
  const now = Date.now();
  const extraUsers: MockServerSnapshot['users'] = [
    [
      'carlos',
      {
        userId: 'u-sandbox-carlos',
        username: 'carlos',
        password: 'password123',
        matchesPlayed: 6,
        matchesWon: 5,
        history: [],
      },
    ],
    [
      'elena',
      {
        userId: 'u-sandbox-elena',
        username: 'elena',
        password: 'password123',
        matchesPlayed: 4,
        matchesWon: 2,
        history: [],
      },
    ],
  ];

  for (const [key, user] of snapshot.users) {
    if (key === 'ana') {
      user.matchesPlayed = 4;
      user.matchesWon = 3;
      user.history = [
        {
          match_id: 'sb-m-3',
          ended_at_ms: now - 3_600_000,
          color: 'RED',
          outcome: 'WON',
          winner_name: 'ana',
          tokens_in_meta: 4,
        },
        {
          match_id: 'sb-m-2',
          ended_at_ms: now - 7_200_000,
          color: 'BLUE',
          outcome: 'LOST',
          winner_name: 'carlos',
          tokens_in_meta: 2,
        },
        {
          match_id: 'sb-m-1',
          ended_at_ms: now - 86_400_000,
          color: 'GREEN',
          outcome: 'DISCONNECTED',
          winner_name: 'luis',
          tokens_in_meta: 1,
        },
      ];
    } else if (key === 'luis') {
      user.matchesPlayed = 5;
      user.matchesWon = 2;
    } else if (key === 'sofia') {
      user.matchesPlayed = 3;
      user.matchesWon = 1;
    } else if (key === 'mateo') {
      user.matchesPlayed = 0;
      user.matchesWon = 0;
    }
  }

  for (const [key, extra] of extraUsers) {
    if (!snapshot.users.some(([k]) => k === key)) {
      snapshot.users.push([key, extra]);
    }
  }
}

function placeTokensForScenario(
  snapshot: MockServerSnapshot,
  mode: ScenarioMode,
): void {
  if (mode === 'JAIL' || mode === 'THIRD_JAIL_FAIL' || mode === 'INITIAL_ROLL') {
    return;
  }

  for (const participant of snapshot.room.participants) {
    if (!participant.color) {
      continue;
    }
    const salida = SALIDA_NODE[participant.color];
    participant.tokens = participant.tokens.map((t) =>
      t.tokenId === 0 || t.tokenId === 1
        ? { ...t, nodeId: salida, stepsFromSalida: 0 }
        : t,
    );
  }

  if (mode === 'MIXED_JAIL') {
    setParticipantTokenPositions(snapshot, 'RED', {
      0: { nodeId: 'TRACK_04', steps: 4 },
      1: { nodeId: 'TRACK_10', steps: 10 },
    });
    return;
  }

  if (mode === 'CAPTURE') {
    setParticipantTokenPositions(snapshot, 'RED', {
      0: { nodeId: 'TRACK_05', steps: 5 },
      1: { nodeId: 'TRACK_10', steps: 10 },
    });
    setParticipantTokenPositions(snapshot, 'YELLOW', {
      0: { nodeId: 'TRACK_09', steps: 60 },
    });
    setParticipantTokenPositions(snapshot, 'BLUE', {
      0: { nodeId: 'TRACK_14', steps: 48 },
    });
    return;
  }

  if (mode === 'HOME_META') {
    setParticipantTokenPositions(snapshot, 'RED', {
      0: { nodeId: 'META', steps: 71 },
      1: { nodeId: 'META', steps: 71 },
      2: { nodeId: 'META', steps: 71 },
      3: { nodeId: 'HOME_RED_3', steps: 67 },
    });
  }
}

function applyPostInitialSetup(
  engine: MockServerEngine,
  mode: ScenarioMode,
  initialTurnEvents: ServerToClientEnvelope[],
  rollQueue: Array<[DieValue, DieValue]>,
): void {
  const turnChanged = initialTurnEvents.find(
    (ev): ev is Extract<ServerToClientEnvelope, { event: 'match.turn_changed' }> =>
      ev.event === 'match.turn_changed',
  );

  if (mode === 'THIRD_JAIL_FAIL') {
    const snapshot = engine.getSnapshot();
    snapshot.room.jailAttemptsLeft = 1;
    engine.restoreSnapshot(snapshot);
    if (turnChanged) {
      turnChanged.payload.jail_attempts_left = 1;
    }
    rollQueue.push([2, 5]);
    return;
  }

  if (mode === 'URGENT_TIMER') {
    const urgentDeadline = Date.now() + 12_000;
    const snapshot = engine.getSnapshot();
    snapshot.room.turnDeadlineMs = urgentDeadline;
    engine.restoreSnapshot(snapshot);
    if (turnChanged) {
      turnChanged.payload.turn_deadline_ms = urgentDeadline;
    }
    return;
  }

  if (mode === 'MIXED_JAIL') {
    rollQueue.push([3, 3]);
  } else if (mode === 'CAPTURE') {
    rollQueue.push([4, 5]);
  } else if (mode === 'HOME_META') {
    rollQueue.push([4, 4]);
  }
}

function setupSandboxEngine(
  rollDice: () => [DieValue, DieValue],
  rollQueue: Array<[DieValue, DieValue]>,
  mode: ScenarioMode,
): {
  engine: MockServerEngine;
  sessions: PlayerSession[];
  initialTurnEvents: ServerToClientEnvelope[];
} {
  const engine = createMockEngine({ rollDice });
  const sessions: PlayerSession[] = [];
  let latestAuth: { sessionToken: string; userId: string } | null = null;
  let lastSyncId: string | null = null;
  const initialTurnEvents: ServerToClientEnvelope[] = [];
  let captureTurnEvents = false;

  const unsubscribe = engine.subscribe((msg) => {
    if (msg.event === 'auth.authenticated') {
      latestAuth = {
        sessionToken: msg.payload.session_token,
        userId: msg.payload.user_id,
      };
    } else if (msg.event === 'time.sync_request') {
      lastSyncId = msg.payload.sync_id;
    }
    if (captureTurnEvents) {
      initialTurnEvents.push(msg);
    }
  });

  engine.connect();

  for (const spec of SANDBOX_PLAYERS_SPEC) {
    engine.send(
      buildClientEnvelope('auth.register', {
        username: spec.username,
        password: 'password123',
      }),
    );
    engine.send(
      buildClientEnvelope('auth.login', {
        username: spec.username,
        password: 'password123',
      }),
    );
    if (!latestAuth) {
      throw new Error(`No se pudo autenticar a ${spec.username} en sandbox.`);
    }
    const { sessionToken, userId } = latestAuth;
    sessions.push({
      userId,
      username: spec.username,
      displayName: spec.displayName,
      color: spec.color,
      sessionToken,
    });
    engine.send(buildClientEnvelope('room.join', {}, { sessionToken }));
    engine.send(
      buildClientEnvelope(
        'room.select_color',
        { color: spec.color },
        { sessionToken },
      ),
    );
  }

  engine.send(
    buildClientEnvelope(
      'room.start_match',
      {},
      { sessionToken: sessions[0].sessionToken },
    ),
  );

  if (lastSyncId) {
    for (const s of sessions) {
      engine.send(
        buildClientEnvelope(
          'time.sync_client_time',
          { sync_id: lastSyncId, client_time_ms: Date.now() },
          { sessionToken: s.sessionToken },
        ),
      );
    }
  }

  const preSnapshot = engine.getSnapshot();
  placeTokensForScenario(preSnapshot, mode);
  seedSandboxStats(preSnapshot);
  engine.restoreSnapshot(preSnapshot);

  if (mode !== 'INITIAL_ROLL') {
    captureTurnEvents = true;
    rollQueue.push([6, 6], [2, 1], [3, 1], [4, 1]);
    for (const s of sessions) {
      engine.send(
        buildClientEnvelope(
          'match.roll_initial',
          {},
          { sessionToken: s.sessionToken },
        ),
      );
    }
    applyPostInitialSetup(engine, mode, initialTurnEvents, rollQueue);
  }

  unsubscribe();
  return { engine, sessions, initialTurnEvents };
}

function buildVictorySummary(
  sessions: readonly PlayerSession[],
  winnerId: string,
  finishReason: MatchFinishReason,
  tokens: readonly TokenSnapshot[],
): MatchParticipantSummary[] {
  return sessions.map((s) => {
    const inMeta = tokens.filter(
      (t) => t.participant_id === s.userId && t.node_id === 'META',
    ).length;
    const isWinner = s.userId === winnerId;
    return {
      participant_id: s.userId,
      display_name: s.displayName,
      color: s.color,
      is_bot: false,
      tokens_in_meta: isWinner && finishReason === 'FOUR_TOKENS_META' ? 4 : inMeta,
      captures_made: isWinner ? 2 : 0,
      final_status: isWinner
        ? 'WON'
        : finishReason === 'DEFAULT_DISCONNECT'
          ? 'DISCONNECTED'
          : 'LOST',
    };
  });
}

const SCENARIO_BUTTONS: ReadonlyArray<{ mode: ScenarioMode; label: string }> = [
  { mode: 'JAIL', label: 'Partida desde cárcel' },
  { mode: 'ON_TRACK', label: 'Partida con fichas en pista' },
  { mode: 'MIXED_JAIL', label: 'Salida mixta (1-2 cárcel)' },
  { mode: 'CAPTURE', label: 'Captura en pista' },
  { mode: 'HOME_META', label: 'Pasillo y META' },
  { mode: 'THIRD_JAIL_FAIL', label: '3er intento en cárcel' },
  { mode: 'URGENT_TIMER', label: 'Reloj urgente (12s)' },
  { mode: 'INITIAL_ROLL', label: 'Tirada inicial' },
];

export function BoardSandbox() {
  const [activeScenario, setActiveScenario] = useState<ScenarioMode>('JAIL');
  const [controlAll, setControlAll] = useState(false);
  const [forcePairs, setForcePairs] = useState(false);

  const runtimeRef = useRef<SandboxRuntime>({
    engine: null,
    sessions: [],
    activeSessionUserId: '',
    activeParticipantId: null,
    turnPhase: null,
    pendingInitialIds: [],
    pendingRecommendation: null,
    latestTokens: [],
    controlAll: false,
    forcePairs: false,
    rollQueue: [],
    bootstrapped: false,
    uiMessageListener: null,
    uiStatusListener: null,
    bootstrapTimer: null,
    rivalTimer: null,
    initialTurnWaitMs: null,
    lastInitialWasTie: false,
  });

  const clearRivalTimer = useCallback(() => {
    const rt = runtimeRef.current;
    if (rt.rivalTimer !== null) {
      window.clearTimeout(rt.rivalTimer);
      rt.rivalTimer = null;
    }
  }, []);

  const emitToUi = useCallback((envelope: ServerToClientEnvelope) => {
    runtimeRef.current.uiMessageListener?.(envelope);
  }, []);

  const switchUiSession = useCallback(
    (userId: string) => {
      const rt = runtimeRef.current;
      const target = rt.sessions.find((s) => s.userId === userId);
      if (!target || rt.activeSessionUserId === target.userId) {
        return;
      }
      rt.activeSessionUserId = target.userId;
      emitToUi({
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: Date.now(),
        payload: {
          session_token: target.sessionToken,
          user_id: target.userId,
          username: target.displayName,
        },
      });
    },
    [emitToUi],
  );

  const scheduleRivalStep = useCallback(() => {
    const rt = runtimeRef.current;
    clearRivalTimer();
    if (rt.controlAll || !rt.engine) {
      return;
    }
    const humanId = rt.sessions[0]?.userId;
    if (!humanId) {
      return;
    }

    if (
      rt.turnPhase === 'WAIT_INITIAL_ROLL' &&
      rt.pendingInitialIds.length > 0 &&
      !rt.pendingInitialIds.includes(humanId)
    ) {
      const rivalSession = rt.sessions.find(
        (s) => s.userId === rt.pendingInitialIds[0],
      );
      if (!rivalSession) {
        return;
      }
      const delayMs = rt.lastInitialWasTie ? 1600 : 1150;
      rt.lastInitialWasTie = false;
      rt.rivalTimer = window.setTimeout(() => {
        rt.rivalTimer = null;
        rt.engine?.send(
          buildClientEnvelope(
            'match.roll_initial',
            {},
            { sessionToken: rivalSession.sessionToken },
          ),
        );
      }, delayMs);
      return;
    }

    const activeId = rt.activeParticipantId;
    if (!activeId || activeId === humanId) {
      return;
    }
    const rivalSession = rt.sessions.find((s) => s.userId === activeId);
    if (!rivalSession) {
      return;
    }

    if (rt.turnPhase === 'WAIT_ROLL') {
      const waitMs = rt.initialTurnWaitMs ?? 1700;
      rt.initialTurnWaitMs = null;
      rt.rivalTimer = window.setTimeout(() => {
        rt.rivalTimer = null;
        rt.engine?.send(
          buildClientEnvelope(
            'match.roll_dice',
            {},
            { sessionToken: rivalSession.sessionToken },
          ),
        );
      }, waitMs);
      return;
    }

    if (rt.turnPhase === 'WAIT_ACTION') {
      rt.rivalTimer = window.setTimeout(() => {
        rt.rivalTimer = null;
        const rec = rt.pendingRecommendation;
        if (!rec || !rt.engine) {
          return;
        }
        if (rec.action_kind === 'JAIL_EXIT_ALL') {
          rt.engine.send(
            buildClientEnvelope(
              'match.jail_choice',
              { choice: 'EXIT_ALL' },
              { sessionToken: rivalSession.sessionToken },
            ),
          );
          return;
        }
        if (
          rec.action_kind === 'JAIL_EXIT_ONE_AND_MOVE' &&
          rec.suggested_moves[0]
        ) {
          rt.engine.send(
            buildClientEnvelope(
              'match.jail_choice',
              {
                choice: 'EXIT_ONE_AND_MOVE',
                move: {
                  token_id: rec.suggested_moves[0].token_id,
                  to_node_id: rec.suggested_moves[0].to_node_id,
                },
              },
              { sessionToken: rivalSession.sessionToken },
            ),
          );
          return;
        }
        const moves = rec.suggested_moves.map((step) => ({
          token_id: step.token_id,
          to_node_id: step.to_node_id,
        }));
        if (moves.length === 1) {
          rt.engine.send(
            buildClientEnvelope(
              'match.move_token',
              { moves: [moves[0]] },
              { sessionToken: rivalSession.sessionToken },
            ),
          );
        } else if (moves.length >= 2) {
          rt.engine.send(
            buildClientEnvelope(
              'match.move_token',
              { moves: [moves[0], moves[1]] },
              { sessionToken: rivalSession.sessionToken },
            ),
          );
        }
      }, 850);
      return;
    }

    if (rt.turnPhase === 'WAIT_CROWN_CHOICE') {
      rt.rivalTimer = window.setTimeout(() => {
        rt.rivalTimer = null;
        const candidate = rt.latestTokens.find(
          (t) => t.participant_id === rivalSession.userId && t.node_id !== 'META',
        );
        if (!candidate || !rt.engine) {
          return;
        }
        rt.engine.send(
          buildClientEnvelope(
            'match.crown_token',
            { token_id: candidate.token_id },
            { sessionToken: rivalSession.sessionToken },
          ),
        );
      }, 700);
    }
  }, [clearRivalTimer]);

  const handleEngineEvent = useCallback(
    (rawMsg: ServerToClientEnvelope) => {
      const rt = runtimeRef.current;
      const msg = rewriteDisplayNames(
        rawMsg,
        toParticipantDisplayMap(rt.sessions),
      );

      if (msg.event === 'match.started') {
        rt.turnPhase = 'WAIT_INITIAL_ROLL';
        rt.pendingInitialIds = [...msg.payload.turn_order];
        rt.latestTokens = msg.payload.tokens_snapshot;
      } else if (msg.event === 'match.initial_roll_result') {
        rt.pendingInitialIds = [...msg.payload.pending_participants];
        rt.lastInitialWasTie = msg.payload.pending_participants.includes(
          msg.payload.participant_id,
        );
        if (
          rt.controlAll &&
          rt.pendingInitialIds.length > 0 &&
          !rt.pendingInitialIds.includes(rt.activeSessionUserId)
        ) {
          switchUiSession(rt.pendingInitialIds[0]);
        }
      } else if (msg.event === 'match.turn_changed') {
        rt.activeParticipantId = msg.payload.active_participant_id;
        rt.turnPhase = msg.payload.turn_phase;
        rt.pendingRecommendation = null;
        rt.initialTurnWaitMs =
          msg.payload.reason === 'INITIAL_WINNER' ? 2800 : null;
        if (rt.controlAll) {
          switchUiSession(msg.payload.active_participant_id);
        }
      } else if (msg.event === 'match.dice_rolled') {
        rt.turnPhase = msg.payload.turn_phase;
      } else if (msg.event === 'match.move_recommendation') {
        rt.pendingRecommendation = msg.payload;
      } else if (msg.event === 'match.board_updated') {
        rt.latestTokens = msg.payload.tokens_snapshot;
      } else if (msg.event === 'match.finished') {
        rt.activeParticipantId = null;
        rt.turnPhase = null;
        clearRivalTimer();
      }

      emitToUi(msg);

      if (
        msg.event === 'match.initial_roll_result' ||
        msg.event === 'match.turn_changed' ||
        msg.event === 'match.dice_rolled'
      ) {
        scheduleRivalStep();
      }
    },
    [clearRivalTimer, emitToUi, scheduleRivalStep, switchUiSession],
  );

  const startScenario = useCallback(
    (mode: ScenarioMode) => {
      const rt = runtimeRef.current;
      clearRivalTimer();
      rt.rollQueue = [];

      const rollDice = (): [DieValue, DieValue] => {
        if (rt.rollQueue.length > 0) {
          return rt.rollQueue.shift()!;
        }
        if (rt.forcePairs) {
          const d = randomDie();
          return [d, d];
        }
        return randomDice();
      };

      const { engine, sessions, initialTurnEvents } = setupSandboxEngine(
        rollDice,
        rt.rollQueue,
        mode,
      );
      const snap = extractSnapshotData(engine, sessions);

      rt.engine = engine;
      rt.sessions = sessions;
      rt.bootstrapped = true;
      rt.activeSessionUserId = sessions[0].userId;
      rt.activeParticipantId = null;
      rt.turnPhase = mode === 'INITIAL_ROLL' ? 'WAIT_INITIAL_ROLL' : null;
      rt.pendingInitialIds =
        mode === 'INITIAL_ROLL' ? sessions.map((s) => s.userId) : [];
      rt.pendingRecommendation = null;
      rt.latestTokens = snap.tokens;
      rt.initialTurnWaitMs = null;
      rt.lastInitialWasTie = false;
      setActiveScenario(mode);

      const now = Date.now();
      emitToUi({
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: now,
        payload: {
          session_token: sessions[0].sessionToken,
          user_id: sessions[0].userId,
          username: sessions[0].displayName,
        },
      });
      emitToUi({
        event: 'time.sync_request',
        delivery: 'unicast',
        timestamp_ms: now,
        room_id: 'global',
        payload: { sync_id: 'sandbox-sync', server_t0_ms: now },
      });
      emitToUi({
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: now,
        room_id: 'global',
        payload: {
          status: mode === 'INITIAL_ROLL' ? 'INITIAL_ROLL' : 'IN_PROGRESS',
          locked: true,
          host_user_id: sessions[0].userId,
          participants: snap.participants,
        },
      });
      emitToUi({
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: now,
        room_id: 'global',
        payload: {
          match_id: snap.matchId,
          started_at_ms: now,
          phase: 'INITIAL_ROLL',
          turn_order: snap.turnOrder,
          tokens_snapshot: snap.tokens,
        },
      });

      engine.subscribe(handleEngineEvent);
      for (const ev of initialTurnEvents) {
        if (ev.event === 'match.turn_changed') {
          handleEngineEvent(ev);
        }
      }
    },
    [clearRivalTimer, emitToUi, handleEngineEvent],
  );

  const [transport] = useState<GameTransport>(() => ({
    mode: 'mock',
    connect: () => {
      const rt = runtimeRef.current;
      rt.uiStatusListener?.('connected');
      if (rt.bootstrapTimer !== null) {
        window.clearTimeout(rt.bootstrapTimer);
      }
      rt.bootstrapTimer = window.setTimeout(() => {
        rt.bootstrapTimer = null;
        if (!rt.uiMessageListener || rt.bootstrapped) {
          return;
        }
        startScenario('JAIL');
      }, 0);
    },
    disconnect: () => {
      const rt = runtimeRef.current;
      if (rt.bootstrapTimer !== null) {
        window.clearTimeout(rt.bootstrapTimer);
        rt.bootstrapTimer = null;
      }
      clearRivalTimer();
      rt.uiStatusListener?.('disconnected');
    },
    send: (envelope: ClientToServerEnvelope) => {
      const rt = runtimeRef.current;
      if (envelope.event === 'time.sync_client_time') {
        const now = Date.now();
        emitToUi({
          event: 'time.sync_adjustment',
          delivery: 'unicast',
          timestamp_ms: now,
          room_id: 'global',
          payload: {
            sync_id: envelope.payload.sync_id,
            offset_ms: 0,
            synced_epoch_ms: now,
            rtt_ms: 8,
          },
        });
        return;
      }
      rt.engine?.send(envelope);
    },
    subscribe: (listener) => {
      runtimeRef.current.uiMessageListener = listener;
      return () => {
        if (runtimeRef.current.uiMessageListener === listener) {
          runtimeRef.current.uiMessageListener = null;
        }
      };
    },
    onStatusChange: (listener) => {
      runtimeRef.current.uiStatusListener = listener;
      return () => {
        if (runtimeRef.current.uiStatusListener === listener) {
          runtimeRef.current.uiStatusListener = null;
        }
      };
    },
  }));

  useEffect(() => {
    return () => {
      clearRivalTimer();
      runtimeRef.current.uiMessageListener = null;
      runtimeRef.current.uiStatusListener = null;
    };
  }, [clearRivalTimer]);

  const handleToggleControlAll = () => {
    const rt = runtimeRef.current;
    const next = !rt.controlAll;
    rt.controlAll = next;
    setControlAll(next);
    if (next) {
      clearRivalTimer();
      const targetId =
        rt.turnPhase === 'WAIT_INITIAL_ROLL' && rt.pendingInitialIds.length > 0
          ? rt.pendingInitialIds[0]
          : rt.activeParticipantId;
      if (targetId) {
        switchUiSession(targetId);
      }
    } else if (rt.sessions[0]) {
      switchUiSession(rt.sessions[0].userId);
      scheduleRivalStep();
    }
  };

  const handleToggleForcePairs = () => {
    const next = !runtimeRef.current.forcePairs;
    runtimeRef.current.forcePairs = next;
    setForcePairs(next);
  };

  const handleSimulateVictory = (finishReason: MatchFinishReason) => {
    const rt = runtimeRef.current;
    clearRivalTimer();
    const winner =
      finishReason === 'FOUR_TOKENS_META'
        ? (rt.sessions[1] ?? rt.sessions[0])
        : rt.sessions[0];
    if (!winner) {
      return;
    }
    const now = Date.now();
    emitToUi({
      event: 'match.finished',
      delivery: 'broadcast',
      timestamp_ms: now,
      room_id: 'global',
      payload: {
        match_id: 'sandbox-match',
        winner_participant_id: winner.userId,
        winner_name: winner.displayName,
        winner_color: winner.color,
        finish_reason: finishReason,
        summary: buildVictorySummary(
          rt.sessions,
          winner.userId,
          finishReason,
          rt.latestTokens,
        ),
        room_unlocked: true,
      },
    });
    emitToUi({
      event: 'room.state_updated',
      delivery: 'broadcast',
      timestamp_ms: now + 5,
      room_id: 'global',
      payload: {
        status: 'WAITING',
        locked: false,
        host_user_id: rt.sessions[0]?.userId ?? null,
        participants: rt.sessions.map((s) => ({
          participant_id: s.userId,
          display_name: s.displayName,
          is_bot: false,
          color: s.color,
          connection_status: 'CONNECTED',
        })),
      },
    });
  };

  const handleDisconnectRival = () => {
    const rt = runtimeRef.current;
    if (
      !rt.engine ||
      rt.turnPhase === null ||
      rt.turnPhase === 'WAIT_INITIAL_ROLL'
    ) {
      return;
    }

    const humanId = rt.sessions[0]?.userId;
    const snapshot = rt.engine.getSnapshot();
    const target = [...snapshot.room.participants]
      .reverse()
      .find(
        (p) => p.participantId !== humanId && p.connectionStatus === 'CONNECTED',
      );
    if (!target) {
      return;
    }

    clearRivalTimer();
    const now = Date.now();
    const removedTokens = target.tokens.map((t) => ({
      token_id: t.tokenId,
      from_node_id: t.nodeId,
    }));
    const previousActiveId =
      snapshot.room.turnOrder[snapshot.room.activeTurnIndex] ?? null;

    target.connectionStatus = 'DISCONNECTED';
    target.tokens = [];
    snapshot.room.turnOrder = snapshot.room.turnOrder.filter(
      (id) => id !== target.participantId,
    );

    const nextIndex =
      snapshot.room.turnOrder.length === 0
        ? 0
        : previousActiveId && previousActiveId !== target.participantId
          ? Math.max(0, snapshot.room.turnOrder.indexOf(previousActiveId))
          : snapshot.room.activeTurnIndex % snapshot.room.turnOrder.length;
    snapshot.room.activeTurnIndex = nextIndex;

    const turnWasReset = previousActiveId === target.participantId;
    if (turnWasReset) {
      snapshot.room.turnPhase = 'WAIT_ROLL';
      snapshot.room.pendingDice = null;
      snapshot.room.consecutivePairs = 0;
      snapshot.room.jailAttemptsLeft = 3;
      snapshot.room.turnDeadlineMs = now + 60_000;
    }

    rt.engine.restoreSnapshot(snapshot);
    rt.latestTokens = snapshot.room.participants.flatMap((p) =>
      p.connectionStatus === 'CONNECTED' && p.color
        ? p.tokens.map((t) => ({
            participant_id: p.participantId,
            token_id: t.tokenId,
            color: t.color,
            node_id: t.nodeId,
            steps_from_salida: t.stepsFromSalida,
          }))
        : [],
    );

    const displayName =
      rt.sessions.find((s) => s.userId === target.participantId)?.displayName ??
      target.displayName;
    emitToUi({
      event: 'match.player_disconnected',
      delivery: 'broadcast',
      timestamp_ms: now,
      room_id: 'global',
      payload: {
        disconnected_participant_id: target.participantId,
        display_name: displayName,
        removed_tokens: removedTokens,
        new_host_user_id: snapshot.room.hostUserId ?? humanId ?? null,
        remaining_active_count: snapshot.room.turnOrder.length,
        notice_text: `${displayName} se desconectó; sus fichas fueron retiradas.`,
      },
    });

    if (snapshot.room.turnOrder.length <= 1) {
      handleSimulateVictory('DEFAULT_DISCONNECT');
      return;
    }

    if (turnWasReset) {
      const nextId = snapshot.room.turnOrder[nextIndex];
      const nextParticipant = snapshot.room.participants.find(
        (p) => p.participantId === nextId,
      );
      if (nextParticipant && nextParticipant.color) {
        const nextName =
          rt.sessions.find((s) => s.userId === nextParticipant.participantId)
            ?.displayName ?? nextParticipant.displayName;
        rt.activeParticipantId = nextParticipant.participantId;
        rt.turnPhase = 'WAIT_ROLL';
        rt.pendingRecommendation = null;
        if (rt.controlAll) {
          switchUiSession(nextParticipant.participantId);
        }
        emitToUi({
          event: 'match.turn_changed',
          delivery: 'broadcast',
          timestamp_ms: now + 1,
          room_id: 'global',
          payload: {
            active_participant_id: nextParticipant.participantId,
            active_color: nextParticipant.color,
            turn_phase: 'WAIT_ROLL',
            turn_deadline_ms: snapshot.room.turnDeadlineMs,
            jail_attempts_left: 3,
            consecutive_pairs: 0,
            reason: 'DISCONNECT',
            notice_text: `Turno de ${nextName}.`,
          },
        });
      }
    }

    scheduleRivalStep();
  };

  return (
    <>
      <App transport={transport} />
      <aside className={styles.previewBar} aria-label="Vistas de prueba">
        <div className={`tactile-card ${styles.previewCard}`}>
          <span className={styles.previewLabel}>Probar flujo (?board=1):</span>
          {SCENARIO_BUTTONS.map((scenario) => (
            <button
              key={scenario.mode}
              type="button"
              className={`tactile-btn ${
                activeScenario === scenario.mode
                  ? 'tactile-btn--primary'
                  : 'tactile-btn--secondary'
              } ${styles.previewBtn}`}
              onClick={() => startScenario(scenario.mode)}
            >
              {scenario.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={controlAll}
            className={`tactile-btn ${
              controlAll ? 'tactile-btn--primary' : 'tactile-btn--secondary'
            } ${styles.previewBtn}`}
            onClick={handleToggleControlAll}
          >
            {controlAll ? 'Control: los 4 colores' : 'Control: rivales automáticos'}
          </button>
          <button
            type="button"
            aria-pressed={forcePairs}
            className={`tactile-btn ${
              forcePairs ? 'tactile-btn--primary' : 'tactile-btn--secondary'
            } ${styles.previewBtn}`}
            onClick={handleToggleForcePairs}
          >
            {forcePairs ? 'Forzar pares: ACTIVADO' : 'Forzar pares: desactivado'}
          </button>
          <button
            type="button"
            className={`tactile-btn tactile-btn--secondary ${styles.previewBtn}`}
            onClick={handleDisconnectRival}
          >
            Desconectar rival
          </button>
          <button
            type="button"
            className={`tactile-btn tactile-btn--secondary ${styles.previewBtn}`}
            onClick={() => handleSimulateVictory('FOUR_TOKENS_META')}
          >
            Victoria (META)
          </button>
          <button
            type="button"
            className={`tactile-btn tactile-btn--secondary ${styles.previewBtn}`}
            onClick={() => handleSimulateVictory('DEFAULT_DISCONNECT')}
          >
            Victoria (abandono)
          </button>
        </div>
      </aside>
    </>
  );
}
