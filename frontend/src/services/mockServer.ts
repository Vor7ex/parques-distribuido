import type {
  ActionKind,
  CaptureRecord,
  ClientToServerEnvelope,
  DieValue,
  ErrorCode,
  LeaderboardEntry,
  MovedTokenRecord,
  NodeId,
  ParticipantInfo,
  PersonalMatchHistoryEntry,
  PlannedStep,
  PlayerColor,
  RoomStatus,
  ServerToClientEnvelope,
  TokenId,
  TokenSnapshot,
  TurnPhase,
} from '../contracts/events';
import {
  advanceNode,
  COLOR_ORDER,
  isSafeNode,
  SALIDA_NODE,
} from '../contracts/boardRules';
import type { ConnectionStatus, GameTransport } from './wsClient';

export interface MockServerOptions {
  now?: () => number;
  rollDice?: () => [DieValue, DieValue];
}

export interface MockServerSnapshot {
  idCounter: number;
  users: [string, StoredUser][];
  sessions: [string, StoredSession][];
  room: Omit<RoomState, 'syncPendingUserIds'> & {
    syncPendingUserIds: string[];
  };
}

export interface MockServerEngine extends GameTransport {
  getSnapshot(): MockServerSnapshot;
  restoreSnapshot(snapshot: MockServerSnapshot): void;
  resetRoom(): void;
  getRoomStateEnvelope(requestId?: string | null): ServerToClientEnvelope;
}

function createEmptyRoomState(): RoomState {
  return {
    status: 'WAITING',
    hostUserId: null,
    participants: [],
    turnOrder: [],
    activeTurnIndex: 0,
    turnPhase: 'WAIT_INITIAL_ROLL',
    turnDeadlineMs: null,
    pendingDice: null,
    consecutivePairs: 0,
    jailAttemptsLeft: 3,
    matchId: null,
    startedAtMs: null,
    syncId: null,
    syncPendingUserIds: new Set<string>(),
    initialRolls: {},
    tieBreakRound: 0,
    pendingInitialIds: [],
  };
}

interface StoredUser {
  userId: string;
  username: string;
  password: string;
  matchesPlayed: number;
  matchesWon: number;
  history: PersonalMatchHistoryEntry[];
}

interface StoredSession {
  sessionToken: string;
  userId: string;
  username: string;
}

interface MockToken {
  tokenId: TokenId;
  color: PlayerColor;
  nodeId: NodeId;
  stepsFromSalida: number;
}

interface MockParticipant {
  participantId: string;
  displayName: string;
  isBot: boolean;
  color: PlayerColor | null;
  connectionStatus: 'CONNECTED' | 'DISCONNECTED';
  tokens: MockToken[];
  capturesMade: number;
  hasExitedJailFirstTime?: boolean;
}

interface RoomState {
  status: RoomStatus;
  hostUserId: string | null;
  participants: MockParticipant[];
  turnOrder: string[];
  activeTurnIndex: number;
  turnPhase: TurnPhase;
  turnDeadlineMs: number | null;
  pendingDice: readonly DieValue[] | null;
  consecutivePairs: number;
  jailAttemptsLeft: number;
  matchId: string | null;
  startedAtMs: number | null;
  syncId: string | null;
  syncPendingUserIds: Set<string>;
  initialRolls: Record<string, number>;
  tieBreakRound: number;
  pendingInitialIds: string[];
}

const BOT_LABELS: Record<PlayerColor, string> = {
  RED: 'Bot Rojo',
  YELLOW: 'Bot Amarillo',
  BLUE: 'Bot Azul',
  GREEN: 'Bot Verde',
};

function defaultRollDice(): [DieValue, DieValue] {
  const roll = (): DieValue =>
    (Math.floor(Math.random() * 6) + 1) as DieValue;
  return [roll(), roll()];
}

function createInitialTokens(color: PlayerColor): MockToken[] {
  const jailNode = `JAIL_${color}` as NodeId;
  return ([0, 1, 2, 3] as const).map((tokenId) => ({
    tokenId,
    color,
    nodeId: jailNode,
    stepsFromSalida: -1,
  }));
}

export function createMockEngine(
  options: MockServerOptions = {},
): MockServerEngine {
  const now = options.now ?? (() => Date.now());
  const rollDice = options.rollDice ?? defaultRollDice;

  let connected = false;
  let idCounter = 1;
  const users = new Map<string, StoredUser>();
  const sessions = new Map<string, StoredSession>();
  const messageListeners = new Set<(message: ServerToClientEnvelope) => void>();
  const statusListeners = new Set<(status: ConnectionStatus) => void>();

  const room: RoomState = createEmptyRoomState();

  const nextId = (prefix: string): string => {
    const id = `${prefix}-${idCounter}`;
    idCounter += 1;
    return id;
  };

  const emitStatus = (status: ConnectionStatus): void => {
    for (const listener of statusListeners) {
      listener(status);
    }
  };

  const emit = (message: ServerToClientEnvelope): void => {
    for (const listener of messageListeners) {
      listener(message);
    }
  };

  const emitError = (
    code: ErrorCode,
    message: string,
    relatedEvent: string,
    requestId?: string | null,
  ): void => {
    emit({
      event: 'server.error',
      delivery: 'unicast',
      timestamp_ms: now(),
      request_id: requestId ?? null,
      payload: {
        code,
        message,
        related_event: relatedEvent,
      },
    });
  };

  const toParticipantInfo = (p: MockParticipant): ParticipantInfo => ({
    participant_id: p.participantId,
    display_name: p.displayName,
    is_bot: p.isBot,
    color: p.color,
    connection_status: p.connectionStatus,
  });

  const buildTokensSnapshot = (): TokenSnapshot[] =>
    room.participants
      .filter((p) => p.connectionStatus === 'CONNECTED' && p.color !== null)
      .flatMap((p) =>
        p.tokens.map((t) => ({
          participant_id: p.participantId,
          token_id: t.tokenId,
          color: t.color,
          node_id: t.nodeId,
          steps_from_salida: t.stepsFromSalida,
        })),
      );

  const getRoomStateEnvelope = (
    requestId?: string | null,
  ): ServerToClientEnvelope => ({
    event: 'room.state_updated',
    delivery: 'broadcast',
    timestamp_ms: now(),
    room_id: 'global',
    request_id: requestId ?? null,
    payload: {
      status: room.status,
      locked: room.status !== 'WAITING',
      host_user_id: room.hostUserId,
      participants: room.participants.map(toParticipantInfo),
    },
  });

  const emitRoomState = (requestId?: string | null): void => {
    emit(getRoomStateEnvelope(requestId));
  };

  const resolveSession = (
    envelope: ClientToServerEnvelope,
  ): StoredSession | null => {
    if (!('session_token' in envelope)) {
      return null;
    }
    const session = sessions.get(envelope.session_token);
    if (!session) {
      emitError(
        'UNAUTHENTICATED',
        'Sesión inválida o expirada.',
        envelope.event,
        envelope.request_id,
      );
      return null;
    }
    return session;
  };

  const applyCaptures = (
    actorId: string,
    targetNodeId: NodeId,
  ): CaptureRecord[] => {
    if (isSafeNode(targetNodeId)) {
      return [];
    }
    const captures: CaptureRecord[] = [];
    for (const participant of room.participants) {
      if (
        participant.participantId === actorId ||
        participant.connectionStatus !== 'CONNECTED'
      ) {
        continue;
      }
      for (const token of participant.tokens) {
        if (token.nodeId === targetNodeId) {
          const jailNode = `JAIL_${token.color}` as NodeId;
          captures.push({
            victim_participant_id: participant.participantId,
            victim_token_id: token.tokenId,
            victim_color: token.color,
            sent_from_node_id: token.nodeId,
            sent_to_node_id: jailNode,
          });
          token.nodeId = jailNode;
          token.stepsFromSalida = -1;
        }
      }
    }
    const actor = room.participants.find((p) => p.participantId === actorId);
    if (actor) {
      actor.capturesMade += captures.length;
    }
    return captures;
  };

  const applyJailExitCaptures = (
    actorId: string,
    salidaNodeId: NodeId,
  ): CaptureRecord[] => {
    const captures: CaptureRecord[] = [];
    for (const participant of room.participants) {
      if (
        participant.participantId === actorId ||
        participant.connectionStatus !== 'CONNECTED'
      ) {
        continue;
      }
      for (const token of participant.tokens) {
        if (token.nodeId === salidaNodeId) {
          const jailNode = `JAIL_${token.color}` as NodeId;
          captures.push({
            victim_participant_id: participant.participantId,
            victim_token_id: token.tokenId,
            victim_color: token.color,
            sent_from_node_id: token.nodeId,
            sent_to_node_id: jailNode,
          });
          token.nodeId = jailNode;
          token.stepsFromSalida = -1;
        }
      }
    }
    const actor = room.participants.find((p) => p.participantId === actorId);
    if (actor) {
      actor.capturesMade += captures.length;
    }
    return captures;
  };

  let turnTimeout: ReturnType<typeof setTimeout> | null = null;

  const clearTurnTimer = () => {
    if (turnTimeout !== null) {
      clearTimeout(turnTimeout);
      turnTimeout = null;
    }
  };

  const scheduleTurnTimer = (delayMs: number) => {
    clearTurnTimer();
    turnTimeout = setTimeout(() => {
      handleTurnTimeout();
    }, delayMs);
  };

  const handleTurnTimeout = () => {
    if (room.status !== 'IN_PROGRESS' || !room.matchId) {
      return;
    }
    const currentActiveId = room.turnOrder[room.activeTurnIndex];
    const currentActive = room.participants.find(
      (p) => p.participantId === currentActiveId,
    );
    room.pendingDice = null;
    advanceTurn(
      'TIMEOUT',
      null,
      currentActive
        ? `${currentActive.displayName} agotó el tiempo de turno (60s); pasa el turno.`
        : undefined,
    );
  };

  const advanceTurn = (
    reason: 'NORMAL' | 'PAIRS_RETAIN' | 'NO_LEGAL_MOVES' | 'TIMEOUT',
    requestId?: string | null,
    customNoticeText?: string,
  ): void => {
    clearTurnTimer();
    if (reason !== 'PAIRS_RETAIN') {
      room.activeTurnIndex =
        (room.activeTurnIndex + 1) % room.turnOrder.length;
      room.consecutivePairs = 0;
      room.jailAttemptsLeft = 3;
    }
    room.turnPhase = 'WAIT_ROLL';
    room.pendingDice = null;

    const activeId = room.turnOrder[room.activeTurnIndex];
    const active = room.participants.find((p) => p.participantId === activeId);
    if (!active || !active.color) {
      return;
    }

    if (!active.isBot) {
      room.turnDeadlineMs = now() + 60_000;
      scheduleTurnTimer(60_000);
    } else {
      room.turnDeadlineMs = null;
    }

    emit({
      event: 'match.turn_changed',
      delivery: 'broadcast',
      timestamp_ms: now(),
      room_id: 'global',
      request_id: requestId ?? null,
      payload: {
        active_participant_id: active.participantId,
        active_color: active.color,
        turn_phase: 'WAIT_ROLL',
        turn_deadline_ms: active.isBot ? null : room.turnDeadlineMs,
        jail_attempts_left: room.jailAttemptsLeft,
        consecutive_pairs: room.consecutivePairs,
        reason,
        notice_text: customNoticeText ?? `Turno de ${active.displayName}.`,
      },
    });
  };

  const finishMatch = (
    winner: MockParticipant,
    reason: 'FOUR_TOKENS_META' | 'DEFAULT_DISCONNECT',
    requestId?: string | null,
  ): void => {
    clearTurnTimer();
    if (!winner.color || !room.matchId) {
      return;
    }
    const endedAt = now();
    const summary = room.participants
      .filter((p) => p.color !== null)
      .map((p) => ({
        participant_id: p.participantId,
        display_name: p.displayName,
        color: p.color as PlayerColor,
        is_bot: p.isBot,
        tokens_in_meta: p.tokens.filter((t) => t.nodeId === 'META').length,
        captures_made: p.capturesMade,
        final_status:
          p.participantId === winner.participantId
            ? ('WON' as const)
            : p.connectionStatus === 'DISCONNECTED'
              ? ('DISCONNECTED' as const)
              : ('LOST' as const),
      }));

    const userById = new Map(
      Array.from(users.values()).map((u) => [u.userId, u]),
    );
    for (const p of room.participants) {
      if (p.isBot || !p.color) {
        continue;
      }
      const user = userById.get(p.participantId);
      if (!user) {
        continue;
      }
      user.matchesPlayed += 1;
      if (p.participantId === winner.participantId) {
        user.matchesWon += 1;
      }
      user.history.unshift({
        match_id: room.matchId,
        ended_at_ms: endedAt,
        color: p.color,
        outcome:
          p.participantId === winner.participantId
            ? 'WON'
            : p.connectionStatus === 'DISCONNECTED'
              ? 'DISCONNECTED'
              : 'LOST',
        winner_name: winner.displayName,
        tokens_in_meta: p.tokens.filter((t) => t.nodeId === 'META').length,
      });
      user.history = user.history.slice(0, 10);
    }

    emit({
      event: 'match.finished',
      delivery: 'broadcast',
      timestamp_ms: endedAt,
      room_id: 'global',
      request_id: requestId ?? null,
      payload: {
        match_id: room.matchId,
        winner_participant_id: winner.participantId,
        winner_name: winner.displayName,
        winner_color: winner.color,
        finish_reason: reason,
        summary,
        room_unlocked: true,
      },
    });

    room.status = 'WAITING';
    room.participants = [];
    room.hostUserId = null;
    room.turnOrder = [];
    room.matchId = null;
    room.pendingDice = null;
    emitRoomState(null);
  };

  const hasRivalOnNode = (actorId: string, nodeId: NodeId): boolean =>
    room.participants.some(
      (p) =>
        p.participantId !== actorId &&
        p.connectionStatus === 'CONNECTED' &&
        p.tokens.some((t) => t.nodeId === nodeId),
    );

  const scoreSingleMove = (
    actorId: string,
    token: MockToken,
    target: NodeId,
    steps: number,
  ): number => {
    let score = steps * 0.5;
    if (target === 'META') {
      score += 120;
    } else if (!isSafeNode(target) && hasRivalOnNode(actorId, target)) {
      score += 100;
    }
    if (isSafeNode(target)) {
      score += 40;
    } else if (isSafeNode(token.nodeId)) {
      score -= 20;
    }
    if (target.startsWith('HOME_') && !token.nodeId.startsWith('HOME_')) {
      score += 30;
    }
    return score;
  };

  const findBestRecommendation = (
    participant: MockParticipant,
    dice: readonly DieValue[],
  ): {
    actionKind: ActionKind;
    moves: PlannedStep[];
    justification: string;
  } | null => {
    const color = participant.color;
    if (!color) {
      return null;
    }
    const onBoard = participant.tokens.filter(
      (t) => t.stepsFromSalida >= 0 && t.stepsFromSalida < 71,
    );

    if (dice.length === 1) {
      const d = dice[0];
      const token = onBoard[0];
      if (!token) {
        return null;
      }
      const target = advanceNode(token.nodeId, color, d);
      if (!target) {
        return null;
      }
      return {
        actionKind: 'MOVE_SINGLE',
        moves: [
          {
            token_id: token.tokenId,
            from_node_id: token.nodeId,
            to_node_id: target,
            steps: d,
          },
        ],
        justification:
          target === 'META'
            ? 'Lleva tu última ficha directamente a la meta para ganar la partida.'
            : `Avanza ${d} casilla(s) hacia la meta.`,
      };
    }

    const [d1, d2] = dice;
    const isPair = d1 === d2;
    const inJail = participant.tokens.filter((t) => t.stepsFromSalida === -1);

    let best: {
      score: number;
      actionKind: ActionKind;
      moves: PlannedStep[];
      justification: string;
    } | null = null;

    const consider = (
      score: number,
      actionKind: ActionKind,
      moves: PlannedStep[],
      justification: string,
    ) => {
      if (!best || score > best.score) {
        best = { score, actionKind, moves, justification };
      }
    };

    if (isPair && inJail.length >= 1 && inJail.length <= 4) {
      const salida = SALIDA_NODE[color];
      const rivalCountOnSalida = room.participants
        .filter(
          (p) =>
            p.participantId !== participant.participantId &&
            p.connectionStatus === 'CONNECTED',
        )
        .flatMap((p) => p.tokens)
        .filter((t) => t.nodeId === salida).length;
      const salidaCaptureBonus = rivalCountOnSalida > 0 ? 100 * rivalCountOnSalida : 0;

      consider(
        (inJail.length >= 2 ? 110 : 80) + salidaCaptureBonus,
        'JAIL_EXIT_ALL',
        inJail.slice(0, 3).map((t) => ({
          token_id: t.tokenId,
          from_node_id: t.nodeId,
          to_node_id: salida,
          steps: 0,
        })),
        salidaCaptureBonus > 0
          ? `¡Saca tus fichas de la cárcel y captura ${rivalCountOnSalida} ficha(s) rival(es) en tu salida!`
          : inJail.length === 4
            ? 'Saca tus fichas de la cárcel para empezar y conserva el turno.'
            : 'Saca tus fichas de la cárcel y conserva el turno.',
      );

      if (inJail.length <= 2) {
        for (const token of onBoard) {
          const target = advanceNode(token.nodeId, color, d1);
          if (!target) {
            continue;
          }
          consider(
            70 + scoreSingleMove(participant.participantId, token, target, d1) + salidaCaptureBonus,
            'JAIL_EXIT_ONE_AND_MOVE',
            [
              {
                token_id: token.tokenId,
                from_node_id: token.nodeId,
                to_node_id: target,
                steps: d1,
              },
            ],
            salidaCaptureBonus > 0
              ? `Saca una ficha capturando rival en tu salida y avanza ${d1} casillas con otra ficha.`
              : `Saca una ficha de la cárcel y mueve la ficha marcada ${d1} casillas hacia adelante.`,
          );
        }
      }
    }

    const total = d1 + d2;
    for (const token of onBoard) {
      const target = advanceNode(token.nodeId, color, total);
      if (target) {
        consider(
          scoreSingleMove(participant.participantId, token, target, total) + 5,
          'MOVE_SUM',
          [
            {
              token_id: token.tokenId,
              from_node_id: token.nodeId,
              to_node_id: target,
              steps: total,
            },
          ],
          target === 'META'
            ? 'Lleva la ficha marcada hasta la meta.'
            : `Mueve la ficha marcada ${total} casillas hacia adelante.`,
        );
      }
    }

    if (onBoard.length >= 2) {
      const dieOrders: Array<[DieValue, DieValue]> =
        d1 === d2 ? [[d1, d2]] : [[d1, d2], [d2, d1]];
      for (let i = 0; i < onBoard.length; i += 1) {
        for (let j = i + 1; j < onBoard.length; j += 1) {
          const tA = onBoard[i];
          const tB = onBoard[j];
          for (const [sA, sB] of dieOrders) {
            const destA = advanceNode(tA.nodeId, color, sA);
            const destB = advanceNode(tB.nodeId, color, sB);
            if (!destA || !destB) {
              continue;
            }
            const splitScore =
              scoreSingleMove(participant.participantId, tA, destA, sA) +
              scoreSingleMove(participant.participantId, tB, destB, sB);
            consider(
              splitScore,
              'MOVE_SPLIT',
              [
                {
                  token_id: tA.tokenId,
                  from_node_id: tA.nodeId,
                  to_node_id: destA,
                  steps: sA,
                },
                {
                  token_id: tB.tokenId,
                  from_node_id: tB.nodeId,
                  to_node_id: destB,
                  steps: sB,
                },
              ],
              sA === sB
                ? `Mueve cada ficha marcada ${sA} casillas hacia adelante.`
                : `Mueve una ficha marcada ${sA} casillas y la otra ${sB} casillas hacia adelante.`,
            );
          }
        }
      }
    }

    if (best) {
      const chosen = best as {
        actionKind: ActionKind;
        moves: PlannedStep[];
        justification: string;
      };
      return {
        actionKind: chosen.actionKind,
        moves: chosen.moves,
        justification: chosen.justification,
      };
    }

    let bestSingle: {
      score: number;
      moves: PlannedStep[];
      justification: string;
    } | null = null;
    for (const die of [d1, d2]) {
      for (const token of onBoard) {
        const target = advanceNode(token.nodeId, color, die);
        if (!target) {
          continue;
        }
        const score = scoreSingleMove(
          participant.participantId,
          token,
          target,
          die,
        );
        if (!bestSingle || score > bestSingle.score) {
          bestSingle = {
            score,
            moves: [
              {
                token_id: token.tokenId,
                from_node_id: token.nodeId,
                to_node_id: target,
                steps: die,
              },
            ],
            justification:
              target === 'META'
                ? 'Lleva la ficha marcada hasta la meta.'
                : `Mueve la ficha marcada ${die} casillas hacia adelante.`,
          };
        }
      }
    }

    if (bestSingle) {
      return {
        actionKind: 'MOVE_SINGLE',
        moves: bestSingle.moves,
        justification: bestSingle.justification,
      };
    }

    return null;
  };

  const recordInitialRoll = (
    participant: MockParticipant,
    requestId?: string | null,
  ): void => {
    const dice = rollDice();
    const total = dice[0] + dice[1];
    room.initialRolls[participant.participantId] = total;
    room.pendingInitialIds = room.pendingInitialIds.filter(
      (id) => id !== participant.participantId,
    );

    if (room.pendingInitialIds.length > 0) {
      emit({
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: now(),
        room_id: 'global',
        request_id: requestId ?? null,
        payload: {
          participant_id: participant.participantId,
          display_name: participant.displayName,
          dice,
          total,
          tie_break_round: room.tieBreakRound,
          pending_participants: [...room.pendingInitialIds],
          winner_participant_id: null,
        },
      });
      return;
    }

    const maxTotal = Math.max(...Object.values(room.initialRolls));
    const tied = Object.entries(room.initialRolls)
      .filter(([, score]) => score === maxTotal)
      .map(([id]) => id);

    if (tied.length === 1) {
      const winnerId = tied[0];
      emit({
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: now(),
        room_id: 'global',
        request_id: requestId ?? null,
        payload: {
          participant_id: participant.participantId,
          display_name: participant.displayName,
          dice,
          total,
          tie_break_round: room.tieBreakRound,
          pending_participants: [],
          winner_participant_id: winnerId,
        },
      });
      room.status = 'IN_PROGRESS';
      room.activeTurnIndex = room.turnOrder.indexOf(winnerId);
      room.turnPhase = 'WAIT_ROLL';
      room.jailAttemptsLeft = 3;
      room.consecutivePairs = 0;
      room.turnDeadlineMs = now() + 60_000;
      const winner = room.participants.find(
        (p) => p.participantId === winnerId,
      );
      if (winner?.color) {
        if (!winner.isBot) {
          scheduleTurnTimer(60_000);
        }
        emit({
          event: 'match.turn_changed',
          delivery: 'broadcast',
          timestamp_ms: now(),
          room_id: 'global',
          request_id: null,
          payload: {
            active_participant_id: winner.participantId,
            active_color: winner.color,
            turn_phase: 'WAIT_ROLL',
            turn_deadline_ms: winner.isBot ? null : room.turnDeadlineMs,
            jail_attempts_left: 3,
            consecutive_pairs: 0,
            reason: 'INITIAL_WINNER',
            notice_text: `Turno inicial para ${winner.displayName}.`,
          },
        });
      }
      return;
    }

    room.tieBreakRound += 1;
    room.pendingInitialIds = tied;
    room.initialRolls = {};
    emit({
      event: 'match.initial_roll_result',
      delivery: 'broadcast',
      timestamp_ms: now(),
      room_id: 'global',
      request_id: requestId ?? null,
      payload: {
        participant_id: participant.participantId,
        display_name: participant.displayName,
        dice,
        total,
        tie_break_round: room.tieBreakRound,
        pending_participants: [...room.pendingInitialIds],
        winner_participant_id: null,
      },
    });
  };

  const resolveInitialRound = (): void => {
    const participantById = new Map(
      room.participants.map((p) => [p.participantId, p]),
    );
    while (room.status === 'INITIAL_ROLL' && room.pendingInitialIds.length > 0) {
      const hasPendingHuman = room.pendingInitialIds.some((id) => {
        const candidate = participantById.get(id);
        return candidate !== undefined && !candidate.isBot;
      });
      if (hasPendingHuman) {
        return;
      }
      const nextBotId = room.pendingInitialIds.find((id) => {
        const candidate = participantById.get(id);
        return candidate !== undefined && candidate.isBot;
      });
      if (!nextBotId) {
        return;
      }
      const bot = participantById.get(nextBotId);
      if (!bot) {
        return;
      }
      recordInitialRoll(bot, null);
    }
  };

  const handleAuth = (envelope: ClientToServerEnvelope): void => {
    if (envelope.event === 'auth.register') {
      const normalized = envelope.payload.username.trim().toLowerCase();
      if (users.has(normalized)) {
        emitError(
          'USERNAME_TAKEN',
          'Ese nombre de usuario ya está en uso.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const userId = nextId('u');
      users.set(normalized, {
        userId,
        username: envelope.payload.username.trim(),
        password: envelope.payload.password,
        matchesPlayed: 0,
        matchesWon: 0,
        history: [],
      });
      emit({
        event: 'auth.registered',
        delivery: 'unicast',
        timestamp_ms: now(),
        request_id: envelope.request_id ?? null,
        payload: {
          user_id: userId,
          username: envelope.payload.username.trim(),
        },
      });
      return;
    }

    if (envelope.event === 'auth.login') {
      const normalized = envelope.payload.username.trim().toLowerCase();
      const user = users.get(normalized);
      if (!user || user.password !== envelope.payload.password) {
        emitError(
          'INVALID_CREDENTIALS',
          'Usuario o contraseña incorrectos.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const sessionToken = nextId('tok');
      sessions.set(sessionToken, {
        sessionToken,
        userId: user.userId,
        username: user.username,
      });
      emit({
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: now(),
        request_id: envelope.request_id ?? null,
        payload: {
          session_token: sessionToken,
          user_id: user.userId,
          username: user.username,
        },
      });
      return;
    }

    const session = resolveSession(envelope);
    if (!session) {
      return;
    }
    sessions.delete(session.sessionToken);
    if (room.status === 'WAITING') {
      room.participants = room.participants.filter(
        (p) => p.participantId !== session.userId,
      );
      if (room.hostUserId === session.userId) {
        const nextHost = room.participants.find((p) => !p.isBot);
        room.hostUserId = nextHost ? nextHost.participantId : null;
      }
      emitRoomState(null);
    }
    emit({
      event: 'auth.logged_out',
      delivery: 'unicast',
      timestamp_ms: now(),
      request_id: envelope.request_id ?? null,
      payload: { username: session.username },
    });
  };

  const handleRoom = (
    envelope: ClientToServerEnvelope,
    session: StoredSession,
  ): void => {
    if (envelope.event === 'room.join') {
      if (room.status !== 'WAITING') {
        emitError(
          'ROOM_LOCKED',
          'La partida ya inició; la sala está bloqueada.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      if (
        room.participants.some((p) => p.participantId === session.userId)
      ) {
        emitError(
          'ALREADY_IN_ROOM',
          'Ya estás dentro de la sala.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      if (room.participants.length >= 4) {
        emitError(
          'ROOM_FULL',
          'La sala alcanzó el máximo de 4 participantes.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      room.participants.push({
        participantId: session.userId,
        displayName: session.username,
        isBot: false,
        color: null,
        connectionStatus: 'CONNECTED',
        tokens: [],
        capturesMade: 0,
      });
      if (!room.hostUserId) {
        room.hostUserId = session.userId;
      }
      emitRoomState(envelope.request_id);
      return;
    }

    if (envelope.event === 'room.leave') {
      if (room.status !== 'WAITING') {
        emitError(
          'INVALID_PHASE',
          'No puedes abandonar la sala durante una partida.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      room.participants = room.participants.filter(
        (p) => p.participantId !== session.userId,
      );
      if (room.hostUserId === session.userId) {
        const nextHost = room.participants.find((p) => !p.isBot);
        room.hostUserId = nextHost ? nextHost.participantId : null;
      }
      emitRoomState(envelope.request_id);
      return;
    }

    if (envelope.event === 'room.select_color') {
      if (room.status !== 'WAITING') {
        emitError(
          'INVALID_PHASE',
          'Solo puedes cambiar de color en la sala de espera.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const participant = room.participants.find(
        (p) => p.participantId === session.userId,
      );
      if (!participant) {
        emitError(
          'INVALID_PHASE',
          'Debes unirte a la sala antes de elegir color.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const taken = room.participants.some(
        (p) =>
          p.participantId !== session.userId &&
          p.color === envelope.payload.color,
      );
      if (taken) {
        emitError(
          'COLOR_TAKEN',
          'Ese color ya fue seleccionado por otro jugador.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      participant.color = envelope.payload.color;
      participant.tokens = createInitialTokens(envelope.payload.color);
      emitRoomState(envelope.request_id);
      return;
    }

    if (room.hostUserId !== session.userId) {
      emitError(
        'FORBIDDEN_NOT_HOST',
        'Solo el anfitrión puede realizar esta acción.',
        envelope.event,
        envelope.request_id,
      );
      return;
    }

    if (envelope.event === 'room.add_bot') {
      if (room.status !== 'WAITING') {
        emitError(
          'INVALID_PHASE',
          'No puedes agregar Bots con la partida iniciada.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      if (room.participants.length >= 4) {
        emitError(
          'ROOM_FULL',
          'La sala alcanzó el máximo de 4 participantes.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const used = new Set(
        room.participants
          .map((p) => p.color)
          .filter((c): c is PlayerColor => c !== null),
      );
      const chosenColor =
        envelope.payload.color ??
        COLOR_ORDER.find((color) => !used.has(color));
      if (!chosenColor || used.has(chosenColor)) {
        emitError(
          'COLOR_TAKEN',
          'Ese color ya está ocupado.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      room.participants.push({
        participantId: nextId('bot'),
        displayName: BOT_LABELS[chosenColor],
        isBot: true,
        color: chosenColor,
        connectionStatus: 'CONNECTED',
        tokens: createInitialTokens(chosenColor),
        capturesMade: 0,
      });
      emitRoomState(envelope.request_id);
      return;
    }

    if (envelope.event === 'room.remove_bot') {
      room.participants = room.participants.filter(
        (p) =>
          !(
            p.isBot && p.participantId === envelope.payload.participant_id
          ),
      );
      emitRoomState(envelope.request_id);
      return;
    }

    if (envelope.event === 'room.start_match') {
      if (room.participants.length < 2) {
        emitError(
          'NOT_ENOUGH_PLAYERS',
          'Se requieren entre 2 y 4 participantes para iniciar.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      if (room.participants.some((p) => p.color === null)) {
        emitError(
          'COLOR_REQUIRED',
          'Todos los participantes deben elegir un color antes de iniciar.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }

      room.status = 'SYNCING';
      room.matchId = nextId('match');
      room.syncId = nextId('sync');
      room.syncPendingUserIds = new Set(
        room.participants
          .filter((p) => !p.isBot)
          .map((p) => p.participantId),
      );
      emitRoomState(envelope.request_id);
      emit({
        event: 'time.sync_request',
        delivery: 'unicast',
        timestamp_ms: now(),
        room_id: 'global',
        request_id: null,
        payload: {
          sync_id: room.syncId,
          server_t0_ms: now(),
        },
      });
    }
  };

  const handleTimeSync = (
    envelope: Extract<ClientToServerEnvelope, { event: 'time.sync_client_time' }>,
    session: StoredSession,
  ): void => {
    if (
      room.status !== 'SYNCING' ||
      room.syncId !== envelope.payload.sync_id
    ) {
      return;
    }
    const serverTime = now();
    const offsetMs = Math.round(serverTime - envelope.payload.client_time_ms);
    emit({
      event: 'time.sync_adjustment',
      delivery: 'unicast',
      timestamp_ms: serverTime,
      room_id: 'global',
      request_id: envelope.request_id ?? null,
      payload: {
        sync_id: envelope.payload.sync_id,
        offset_ms: offsetMs,
        synced_epoch_ms: serverTime,
        rtt_ms: 10,
      },
    });

    room.syncPendingUserIds.delete(session.userId);
    if (room.syncPendingUserIds.size > 0) {
      return;
    }

    room.turnOrder = [...room.participants]
      .sort(
        (a, b) =>
          COLOR_ORDER.indexOf(a.color as PlayerColor) -
          COLOR_ORDER.indexOf(b.color as PlayerColor),
      )
      .map((p) => p.participantId);

    for (const participant of room.participants) {
      if (participant.color) {
        participant.tokens = createInitialTokens(participant.color);
        participant.capturesMade = 0;
        participant.hasExitedJailFirstTime = false;
      }
    }

    room.status = 'INITIAL_ROLL';
    room.turnPhase = 'WAIT_INITIAL_ROLL';
    room.startedAtMs = now();
    room.initialRolls = {};
    room.tieBreakRound = 0;
    room.pendingInitialIds = [...room.turnOrder];

    emitRoomState(null);
    emit({
      event: 'match.started',
      delivery: 'broadcast',
      timestamp_ms: room.startedAtMs,
      room_id: 'global',
      request_id: null,
      payload: {
        match_id: room.matchId as string,
        started_at_ms: room.startedAtMs,
        phase: 'INITIAL_ROLL',
        turn_order: [...room.turnOrder],
        tokens_snapshot: buildTokensSnapshot(),
      },
    });
  };

  const handleMatch = (
    envelope: ClientToServerEnvelope,
    session: StoredSession,
  ): void => {
    if (envelope.event === 'match.roll_initial') {
      if (
        room.status !== 'INITIAL_ROLL' ||
        !room.pendingInitialIds.includes(session.userId)
      ) {
        emitError(
          'INVALID_PHASE',
          'No corresponde tirada inicial en este momento.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const participant = room.participants.find(
        (p) => p.participantId === session.userId,
      );
      if (!participant) {
        return;
      }
      recordInitialRoll(participant, envelope.request_id);
      resolveInitialRound();
      return;
    }

    if (room.status !== 'IN_PROGRESS') {
      emitError(
        'INVALID_PHASE',
        'La partida aún no está en curso.',
        envelope.event,
        envelope.request_id,
      );
      return;
    }

    const activeId = room.turnOrder[room.activeTurnIndex];
    if (session.userId !== activeId) {
      emitError(
        'NOT_YOUR_TURN',
        'No es tu turno en este momento.',
        envelope.event,
        envelope.request_id,
      );
      return;
    }

    const participant = room.participants.find((p) => p.participantId === activeId);
    if (!participant || !participant.color) {
      return;
    }

    if (envelope.event === 'match.roll_dice') {
      if (room.turnPhase !== 'WAIT_ROLL') {
        emitError(
          'INVALID_PHASE',
          'Ya lanzaste los dados en este turno.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }

      const inJail = participant.tokens.filter((t) => t.stepsFromSalida === -1);
      const onBoard = participant.tokens.filter(
        (t) => t.stepsFromSalida >= 0 && t.nodeId !== 'META',
      );
      const inMeta = participant.tokens.filter((t) => t.nodeId === 'META');
      const allInJail = inJail.length > 0 && onBoard.length === 0;

      // REGLA: Lanzar un solo dado cuando la última ficha está en la recta final (<= 6 de META)
      const isSingleDieRoll =
        inMeta.length === 3 &&
        onBoard.length === 1 &&
        71 - onBoard[0].stepsFromSalida <= 6;

      if (isSingleDieRoll) {
        const rolled = rollDice();
        const d = rolled[0];
        const dice: [DieValue] = [d];
        const lastToken = onBoard[0];
        const target = advanceNode(lastToken.nodeId, participant.color, d);
        const hasLegalMoves = target !== null;

        room.pendingDice = dice;
        room.consecutivePairs = 0;
        room.turnPhase = hasLegalMoves ? 'WAIT_ACTION' : 'WAIT_ROLL';

        emit({
          event: 'match.dice_rolled',
          delivery: 'broadcast',
          timestamp_ms: now(),
          room_id: 'global',
          request_id: envelope.request_id ?? null,
          payload: {
            participant_id: participant.participantId,
            is_bot: participant.isBot,
            dice,
            is_pair: false,
            consecutive_pairs: 0,
            jail_attempts_left: 3,
            has_legal_moves: hasLegalMoves,
            turn_phase: room.turnPhase,
            notice_text: hasLegalMoves
              ? target === 'META'
                ? '¡Sacaste el número exacto para coronar en la meta!'
                : `${participant.displayName} sacó un ${d}.`
              : `${participant.displayName} sacó un ${d} y se pasa de la meta.`,
          },
        });

        if (!hasLegalMoves) {
          advanceTurn('NO_LEGAL_MOVES', null);
          return;
        }

        emit({
          event: 'match.move_recommendation',
          delivery: 'unicast',
          timestamp_ms: now(),
          room_id: 'global',
          request_id: null,
          payload: {
            recommendation_id: nextId('rec'),
            dice,
            action_kind: 'MOVE_SINGLE',
            suggested_moves: [
              {
                token_id: lastToken.tokenId,
                from_node_id: lastToken.nodeId,
                to_node_id: target,
                steps: d,
              },
            ],
            justification:
              target === 'META'
                ? 'Lleva tu última ficha directamente a la meta para ganar la partida.'
                : `Avanza ${d} casilla(s) hacia la meta.`,
          },
        });
        return;
      }

      const dice = rollDice();
      const isPair = dice[0] === dice[1];

      if (allInJail) {
        if (isPair) {
          const isFirstJailExit =
            !participant.hasExitedJailFirstTime && inJail.length === 4;
          if (isFirstJailExit) {
            participant.hasExitedJailFirstTime = true;
            room.consecutivePairs = 0;
          } else {
            room.consecutivePairs += 1;
          }

          if (room.consecutivePairs >= 3) {
            room.turnPhase = 'WAIT_CROWN_CHOICE';
            emit({
              event: 'match.dice_rolled',
              delivery: 'broadcast',
              timestamp_ms: now(),
              room_id: 'global',
              request_id: envelope.request_id ?? null,
              payload: {
                participant_id: participant.participantId,
                is_bot: participant.isBot,
                dice,
                is_pair: true,
                consecutive_pairs: 3,
                jail_attempts_left: room.jailAttemptsLeft,
                has_legal_moves: true,
                turn_phase: 'WAIT_CROWN_CHOICE',
                notice_text: `${participant.displayName} logró 3 pares seguidos y puede coronar una ficha.`,
              },
            });
            return;
          }
          room.pendingDice = dice;
          room.turnPhase = 'WAIT_ACTION';
          const salida = SALIDA_NODE[participant.color];
          emit({
            event: 'match.dice_rolled',
            delivery: 'broadcast',
            timestamp_ms: now(),
            room_id: 'global',
            request_id: envelope.request_id ?? null,
            payload: {
              participant_id: participant.participantId,
              is_bot: participant.isBot,
              dice,
              is_pair: true,
              consecutive_pairs: room.consecutivePairs,
              jail_attempts_left: room.jailAttemptsLeft,
              has_legal_moves: true,
              turn_phase: 'WAIT_ACTION',
              notice_text: '¡Sacaste par! Saca tus fichas de la cárcel para empezar.',
            },
          });
          emit({
            event: 'match.move_recommendation',
            delivery: 'unicast',
            timestamp_ms: now(),
            room_id: 'global',
            request_id: null,
            payload: {
              recommendation_id: nextId('rec'),
              dice,
              action_kind: 'JAIL_EXIT_ALL',
              suggested_moves: inJail.slice(0, 3).map((t) => ({
                token_id: t.tokenId,
                from_node_id: t.nodeId,
                to_node_id: salida,
                steps: 0,
              })),
              justification:
                inJail.length > 1
                  ? 'Saca tus fichas de la cárcel para empezar y conserva el turno.'
                  : 'Saca tu ficha de la cárcel y conserva el turno.',
            },
          });
          return;
        }

        room.jailAttemptsLeft = Math.max(0, room.jailAttemptsLeft - 1);
        emit({
          event: 'match.dice_rolled',
          delivery: 'broadcast',
          timestamp_ms: now(),
          room_id: 'global',
          request_id: envelope.request_id ?? null,
          payload: {
            participant_id: participant.participantId,
            is_bot: participant.isBot,
            dice,
            is_pair: false,
            consecutive_pairs: 0,
            jail_attempts_left: room.jailAttemptsLeft,
            has_legal_moves: false,
            turn_phase: 'WAIT_ROLL',
            notice_text: `${participant.displayName} sacó ${dice[0]}-${dice[1]} sin pares.`,
          },
        });
        if (room.jailAttemptsLeft === 0) {
          advanceTurn('NO_LEGAL_MOVES', null);
        }
        return;
      }

      if (isPair) {
        room.consecutivePairs += 1;
      }
      if (room.consecutivePairs >= 3) {
        room.turnPhase = 'WAIT_CROWN_CHOICE';
        emit({
          event: 'match.dice_rolled',
          delivery: 'broadcast',
          timestamp_ms: now(),
          room_id: 'global',
          request_id: envelope.request_id ?? null,
          payload: {
            participant_id: participant.participantId,
            is_bot: participant.isBot,
            dice,
            is_pair: isPair,
            consecutive_pairs: 3,
            jail_attempts_left: room.jailAttemptsLeft,
            has_legal_moves: true,
            turn_phase: 'WAIT_CROWN_CHOICE',
            notice_text: `${participant.displayName} logró 3 pares seguidos y puede coronar una ficha.`,
          },
        });
        return;
      }

      const recommendation = findBestRecommendation(participant, dice);
      if (!recommendation) {
        emit({
          event: 'match.dice_rolled',
          delivery: 'broadcast',
          timestamp_ms: now(),
          room_id: 'global',
          request_id: envelope.request_id ?? null,
          payload: {
            participant_id: participant.participantId,
            is_bot: participant.isBot,
            dice,
            is_pair: isPair,
            consecutive_pairs: room.consecutivePairs,
            jail_attempts_left: room.jailAttemptsLeft,
            has_legal_moves: false,
            turn_phase: 'WAIT_ROLL',
            notice_text: `${participant.displayName} no tiene movimientos legales.`,
          },
        });
        advanceTurn(isPair ? 'PAIRS_RETAIN' : 'NO_LEGAL_MOVES', null);
        return;
      }

      room.pendingDice = dice;
      room.turnPhase = 'WAIT_ACTION';
      emit({
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: now(),
        room_id: 'global',
        request_id: envelope.request_id ?? null,
        payload: {
          participant_id: participant.participantId,
          is_bot: participant.isBot,
          dice,
          is_pair: isPair,
          consecutive_pairs: room.consecutivePairs,
          jail_attempts_left: room.jailAttemptsLeft,
          has_legal_moves: true,
          turn_phase: 'WAIT_ACTION',
          notice_text: `${participant.displayName} sacó ${dice[0]}-${dice[1]}.`,
        },
      });
      emit({
        event: 'match.move_recommendation',
        delivery: 'unicast',
        timestamp_ms: now(),
        room_id: 'global',
        request_id: null,
        payload: {
          recommendation_id: nextId('rec'),
          dice,
          action_kind: recommendation.actionKind,
          suggested_moves: recommendation.moves,
          justification: recommendation.justification,
        },
      });
      return;
    }

    if (envelope.event === 'match.move_token') {
      if (room.turnPhase !== 'WAIT_ACTION' || !room.pendingDice) {
        emitError(
          'INVALID_PHASE',
          'Debes lanzar los dados antes de mover.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const tokenById = new Map(
        participant.tokens.map((t) => [t.tokenId, t]),
      );
      const [d1, d2] = room.pendingDice;
      const plannedMoves: Array<{
        token: MockToken;
        from: NodeId;
        to: NodeId;
        steps: number;
      }> = [];

      if (envelope.payload.moves.length === 2) {
        if (room.pendingDice.length !== 2) {
          emitError(
            'ILLEGAL_MOVE',
            'Solo puedes mover una ficha con un dado.',
            envelope.event,
            envelope.request_id,
          );
          return;
        }
        const [d1, d2] = room.pendingDice;
        const [firstIntent, secondIntent] = envelope.payload.moves;
        if (firstIntent.token_id === secondIntent.token_id) {
          emitError(
            'ILLEGAL_MOVE',
            'Debes elegir dos fichas distintas para dividir los dados.',
            envelope.event,
            envelope.request_id,
          );
          return;
        }
        const firstToken = tokenById.get(firstIntent.token_id);
        const secondToken = tokenById.get(secondIntent.token_id);
        if (
          !firstToken ||
          !secondToken ||
          firstToken.stepsFromSalida < 0 ||
          secondToken.stepsFromSalida < 0
        ) {
          emitError(
            'ILLEGAL_MOVE',
            'Las fichas seleccionadas deben estar en juego.',
            envelope.event,
            envelope.request_id,
          );
          return;
        }
        const directOrder =
          advanceNode(firstToken.nodeId, participant.color, d1) ===
            firstIntent.to_node_id &&
          advanceNode(secondToken.nodeId, participant.color, d2) ===
            secondIntent.to_node_id;
        const swappedOrder =
          advanceNode(firstToken.nodeId, participant.color, d2) ===
            firstIntent.to_node_id &&
          advanceNode(secondToken.nodeId, participant.color, d1) ===
            secondIntent.to_node_id;
        if (!directOrder && !swappedOrder) {
          emitError(
            'ILLEGAL_MOVE',
            'La casilla destino no coincide con el conteo de dados.',
            envelope.event,
            envelope.request_id,
          );
          return;
        }
        plannedMoves.push(
          {
            token: firstToken,
            from: firstToken.nodeId,
            to: firstIntent.to_node_id,
            steps: directOrder ? d1 : d2,
          },
          {
            token: secondToken,
            from: secondToken.nodeId,
            to: secondIntent.to_node_id,
            steps: directOrder ? d2 : d1,
          },
        );
      } else {
        const intent = envelope.payload.moves[0];
        const token = tokenById.get(intent.token_id);
        if (!token || token.stepsFromSalida < 0) {
          emitError(
            'ILLEGAL_MOVE',
            'La ficha seleccionada no puede moverse así.',
            envelope.event,
            envelope.request_id,
          );
          return;
        }

        if (room.pendingDice.length === 1) {
          const d = room.pendingDice[0];
          if (
            advanceNode(token.nodeId, participant.color as PlayerColor, d) !==
            intent.to_node_id
          ) {
            emitError(
              'ILLEGAL_MOVE',
              'La casilla destino no coincide con el dado lanzado.',
              envelope.event,
              envelope.request_id,
            );
            return;
          }
          plannedMoves.push({
            token,
            from: token.nodeId,
            to: intent.to_node_id,
            steps: d,
          });
        } else {
          const [d1, d2] = room.pendingDice;
          const onBoardTokens = participant.tokens.filter(
            (t) => t.stepsFromSalida >= 0 && t.nodeId !== 'META',
          );
          const destSum = advanceNode(
            token.nodeId,
            participant.color as PlayerColor,
            d1 + d2,
          );
          const canMoveSum = destSum !== null;
          const otherTokens = onBoardTokens.filter(
            (o) => o.tokenId !== token.tokenId,
          );
          const canOtherMove = otherTokens.some(
            (o) =>
              advanceNode(o.nodeId, participant.color as PlayerColor, d1) !==
                null ||
              advanceNode(o.nodeId, participant.color as PlayerColor, d2) !==
                null,
          );

          if (canMoveSum && intent.to_node_id === destSum) {
            plannedMoves.push({
              token,
              from: token.nodeId,
              to: intent.to_node_id,
              steps: d1 + d2,
            });
          } else if (!canMoveSum && !canOtherMove) {
            const candidateSteps = [d1, d2].find(
              (steps) =>
                advanceNode(
                  token.nodeId,
                  participant.color as PlayerColor,
                  steps,
                ) === intent.to_node_id,
            );
            if (candidateSteps === undefined) {
              emitError(
                'ILLEGAL_MOVE',
                'La casilla destino no coincide con el conteo de dados.',
                envelope.event,
                envelope.request_id,
              );
              return;
            }
            plannedMoves.push({
              token,
              from: token.nodeId,
              to: intent.to_node_id,
              steps: candidateSteps,
            });
          } else {
            emitError(
              'ILLEGAL_MOVE',
              'Estás forzado a mover ambos dados siempre que sea posible.',
              envelope.event,
              envelope.request_id,
            );
            return;
          }
        }
      }

      const movedTokens: MovedTokenRecord[] = [];
      const captures: CaptureRecord[] = [];
      for (const plan of plannedMoves) {
        plan.token.nodeId = plan.to;
        plan.token.stepsFromSalida += plan.steps;
        movedTokens.push({
          participant_id: participant.participantId,
          token_id: plan.token.tokenId,
          color: participant.color,
          from_node_id: plan.from,
          to_node_id: plan.to,
          steps_from_salida: plan.token.stepsFromSalida,
        });
        captures.push(...applyCaptures(participant.participantId, plan.to));
      }

      const wasPair = d1 === d2;
      const actionKind: ActionKind =
        plannedMoves.length === 2
          ? 'MOVE_SPLIT'
          : plannedMoves[0].steps === d1 + d2
            ? 'MOVE_SUM'
            : 'MOVE_SINGLE';
      emit({
        event: 'match.board_updated',
        delivery: 'broadcast',
        timestamp_ms: now(),
        room_id: 'global',
        request_id: envelope.request_id ?? null,
        payload: {
          actor_participant_id: participant.participantId,
          is_bot: participant.isBot,
          action_kind: actionKind,
          moved_tokens: movedTokens,
          captures,
          tokens_snapshot: buildTokensSnapshot(),
          notice_text:
            captures.length > 0
              ? `¡${participant.displayName} capturó ${captures.length} ficha(s) rival(es)!`
              : `${participant.displayName} movió su ficha.`,
        },
      });

      if (participant.tokens.every((t) => t.nodeId === 'META')) {
        finishMatch(participant, 'FOUR_TOKENS_META', null);
        return;
      }
      advanceTurn(wasPair ? 'PAIRS_RETAIN' : 'NORMAL', null);
      return;
    }

    if (envelope.event === 'match.jail_choice') {
      if (
        room.turnPhase !== 'WAIT_ACTION' ||
        !room.pendingDice ||
        room.pendingDice[0] !== room.pendingDice[1]
      ) {
        emitError(
          'INVALID_PHASE',
          'No corresponde elegir salida de cárcel en este momento.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const inJail = participant.tokens.filter((t) => t.stepsFromSalida === -1);
      if (inJail.length === 0 || inJail.length > 4) {
        emitError(
          'ILLEGAL_MOVE',
          'No hay fichas disponibles en la cárcel.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }

      const salida = SALIDA_NODE[participant.color];
      if (envelope.payload.choice === 'EXIT_ALL') {
        const movedTokens: MovedTokenRecord[] = inJail.map((t) => {
          const from = t.nodeId;
          t.nodeId = salida;
          t.stepsFromSalida = 0;
          return {
            participant_id: participant.participantId,
            token_id: t.tokenId,
            color: participant.color as PlayerColor,
            from_node_id: from,
            to_node_id: salida,
            steps_from_salida: 0,
          };
        });
        const captures = applyJailExitCaptures(
          participant.participantId,
          salida,
        );
        emit({
          event: 'match.board_updated',
          delivery: 'broadcast',
          timestamp_ms: now(),
          room_id: 'global',
          request_id: envelope.request_id ?? null,
          payload: {
            actor_participant_id: participant.participantId,
            is_bot: participant.isBot,
            action_kind: 'JAIL_EXIT_ALL',
            moved_tokens: movedTokens,
            captures,
            tokens_snapshot: buildTokensSnapshot(),
            notice_text:
              captures.length > 0
                ? `¡${participant.displayName} salió de la cárcel y capturó ${captures.length} ficha(s) rival(es) en su salida!`
                : `${participant.displayName} sacó ${movedTokens.length} ficha(s) a salida.`,
          },
        });
        advanceTurn('PAIRS_RETAIN', null);
        return;
      }

      if (inJail.length > 2) {
        emitError(
          'ILLEGAL_MOVE',
          'Con 3 fichas en cárcel solo puedes sacar las 3.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const moveIntent = envelope.payload.move;
      const moveToken = participant.tokens.find(
        (t) => t.tokenId === moveIntent.token_id && t.stepsFromSalida >= 0,
      );
      const dieValue = room.pendingDice[0];
      if (
        !moveToken ||
        advanceNode(moveToken.nodeId, participant.color, dieValue) !==
          moveIntent.to_node_id
      ) {
        emitError(
          'ILLEGAL_MOVE',
          'Movimiento inválido al salir de cárcel.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }

      const exited = inJail[0];
      const exitedFrom = exited.nodeId;
      exited.nodeId = salida;
      exited.stepsFromSalida = 0;

      const movedFrom = moveToken.nodeId;
      moveToken.nodeId = moveIntent.to_node_id;
      moveToken.stepsFromSalida += dieValue;
      const jailCaptures = applyJailExitCaptures(
        participant.participantId,
        salida,
      );
      const moveCaptures = applyCaptures(
        participant.participantId,
        moveIntent.to_node_id,
      );
      const captures = [...jailCaptures, ...moveCaptures];

      emit({
        event: 'match.board_updated',
        delivery: 'broadcast',
        timestamp_ms: now(),
        room_id: 'global',
        request_id: envelope.request_id ?? null,
        payload: {
          actor_participant_id: participant.participantId,
          is_bot: participant.isBot,
          action_kind: 'JAIL_EXIT_ONE_AND_MOVE',
          moved_tokens: [
            {
              participant_id: participant.participantId,
              token_id: exited.tokenId,
              color: participant.color,
              from_node_id: exitedFrom,
              to_node_id: salida,
              steps_from_salida: 0,
            },
            {
              participant_id: participant.participantId,
              token_id: moveToken.tokenId,
              color: participant.color,
              from_node_id: movedFrom,
              to_node_id: moveIntent.to_node_id,
              steps_from_salida: moveToken.stepsFromSalida,
            },
          ],
          captures,
          tokens_snapshot: buildTokensSnapshot(),
          notice_text:
            captures.length > 0
              ? `¡${participant.displayName} capturó ${captures.length} ficha(s) rival(es)!`
              : `${participant.displayName} sacó una ficha y avanzó otra.`,
        },
      });
      if (participant.tokens.every((t) => t.nodeId === 'META')) {
        finishMatch(participant, 'FOUR_TOKENS_META', null);
        return;
      }
      advanceTurn('PAIRS_RETAIN', null);
      return;
    }

    if (envelope.event === 'match.crown_token') {
      if (room.turnPhase !== 'WAIT_CROWN_CHOICE') {
        emitError(
          'INVALID_PHASE',
          'Solo puedes coronar tras tres pares seguidos.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const token = participant.tokens.find(
        (t) => t.tokenId === envelope.payload.token_id && t.nodeId !== 'META',
      );
      if (!token) {
        emitError(
          'ILLEGAL_MOVE',
          'Ficha inválida para coronar.',
          envelope.event,
          envelope.request_id,
        );
        return;
      }
      const from = token.nodeId;
      token.nodeId = 'META';
      token.stepsFromSalida = 71;
      emit({
        event: 'match.board_updated',
        delivery: 'broadcast',
        timestamp_ms: now(),
        room_id: 'global',
        request_id: envelope.request_id ?? null,
        payload: {
          actor_participant_id: participant.participantId,
          is_bot: participant.isBot,
          action_kind: 'CROWN',
          moved_tokens: [
            {
              participant_id: participant.participantId,
              token_id: token.tokenId,
              color: participant.color,
              from_node_id: from,
              to_node_id: 'META',
              steps_from_salida: 71,
            },
          ],
          captures: [],
          tokens_snapshot: buildTokensSnapshot(),
          notice_text: `${participant.displayName} coronó una ficha por 3 pares.`,
        },
      });
      if (participant.tokens.every((t) => t.nodeId === 'META')) {
        finishMatch(participant, 'FOUR_TOKENS_META', null);
        return;
      }
      room.consecutivePairs = 0;
      advanceTurn('PAIRS_RETAIN', null);
    }
  };

  const handleStats = (
    envelope: Extract<ClientToServerEnvelope, { event: 'stats.query' }>,
    session: StoredSession,
  ): void => {
    const requestedName =
      envelope.payload.target_username?.trim() ?? session.username;
    const targetUser = users.get(requestedName.toLowerCase());
    if (!targetUser) {
      emitError(
        'USER_NOT_FOUND',
        'El jugador consultado no existe.',
        envelope.event,
        envelope.request_id,
      );
      return;
    }

    const callerUser = Array.from(users.values()).find(
      (u) => u.userId === session.userId,
    );

    const leaderboard: LeaderboardEntry[] = Array.from(users.values())
      .map((u) => ({
        username: u.username,
        matches_won: u.matchesWon,
        matches_played: u.matchesPlayed,
        win_rate_pct:
          u.matchesPlayed > 0
            ? Number(((u.matchesWon / u.matchesPlayed) * 100).toFixed(2))
            : 0,
      }))
      .sort(
        (a, b) =>
          b.matches_won - a.matches_won ||
          b.win_rate_pct - a.win_rate_pct ||
          b.matches_played - a.matches_played,
      )
      .slice(0, 10);

    const winProbabilityPct =
      targetUser.matchesPlayed > 0
        ? Number(
            ((targetUser.matchesWon / targetUser.matchesPlayed) * 100).toFixed(
              2,
            ),
          )
        : 0;

    emit({
      event: 'stats.response',
      delivery: 'unicast',
      timestamp_ms: now(),
      request_id: envelope.request_id ?? null,
      payload: {
        personal_history: callerUser ? [...callerUser.history] : [],
        leaderboard,
        target_probability: {
          username: targetUser.username,
          matches_played: targetUser.matchesPlayed,
          matches_won: targetUser.matchesWon,
          win_probability_pct: winProbabilityPct,
          has_history: targetUser.matchesPlayed > 0,
        },
      },
    });
  };

  const send = (envelope: ClientToServerEnvelope): void => {
    if (!connected) {
      emitStatus('error');
      return;
    }

    if (
      envelope.event === 'auth.register' ||
      envelope.event === 'auth.login' ||
      envelope.event === 'auth.logout'
    ) {
      handleAuth(envelope);
      return;
    }

    const session = resolveSession(envelope);
    if (!session) {
      return;
    }

    if (
      envelope.event === 'room.join' ||
      envelope.event === 'room.leave' ||
      envelope.event === 'room.select_color' ||
      envelope.event === 'room.add_bot' ||
      envelope.event === 'room.remove_bot' ||
      envelope.event === 'room.start_match'
    ) {
      handleRoom(envelope, session);
      return;
    }

    if (envelope.event === 'time.sync_client_time') {
      handleTimeSync(envelope, session);
      return;
    }

    if (envelope.event === 'stats.query') {
      handleStats(envelope, session);
      return;
    }

    handleMatch(envelope, session);
  };

  const getSnapshot = (): MockServerSnapshot => {
    const { syncPendingUserIds, ...restRoom } = room;
    return JSON.parse(
      JSON.stringify({
        idCounter,
        users: Array.from(users.entries()),
        sessions: Array.from(sessions.entries()),
        room: {
          ...restRoom,
          syncPendingUserIds: Array.from(syncPendingUserIds),
        },
      }),
    ) as MockServerSnapshot;
  };

  const restoreSnapshot = (snapshot: MockServerSnapshot): void => {
    const cloned = JSON.parse(JSON.stringify(snapshot)) as MockServerSnapshot;
    idCounter = cloned.idCounter;
    users.clear();
    for (const [key, value] of cloned.users) {
      users.set(key, value);
    }
    sessions.clear();
    for (const [key, value] of cloned.sessions) {
      sessions.set(key, value);
    }
    const { syncPendingUserIds, ...restRoom } = cloned.room;
    Object.assign(room, restRoom);
    room.syncPendingUserIds = new Set(syncPendingUserIds);
    clearTurnTimer();
    if (room.status === 'IN_PROGRESS' && room.turnDeadlineMs !== null) {
      const remainingMs = Math.max(0, room.turnDeadlineMs - now());
      scheduleTurnTimer(remainingMs);
    }
  };

  const resetRoom = (): void => {
    clearTurnTimer();
    Object.assign(room, createEmptyRoomState());
  };

  return {
    mode: 'mock',
    connect: () => {
      connected = true;
      emitStatus('connected');
    },
    disconnect: () => {
      connected = false;
      clearTurnTimer();
      emitStatus('disconnected');
    },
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
    getSnapshot,
    restoreSnapshot,
    resetRoom,
    getRoomStateEnvelope,
  };
}

export function createMockServer(
  options: MockServerOptions = {},
): GameTransport {
  return createMockEngine(options);
}
