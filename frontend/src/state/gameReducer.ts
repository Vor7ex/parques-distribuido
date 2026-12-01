import type {
  DieValue,
  MatchFinishReason,
  MatchParticipantSummary,
  MovedTokenRecord,
  ParticipantInfo,
  PlayerColor,
  RoomStatus,
  ServerToClientEnvelope,
  TokenSnapshot,
  TurnPhase,
  UnicastPayloadByEvent,
} from '../contracts/events';
import type { ConnectionStatus } from '../services/wsClient';

export interface SessionState {
  sessionToken: string;
  userId: string;
  username: string;
}

export interface RoomViewState {
  status: RoomStatus;
  locked: boolean;
  hostUserId: string | null;
  participants: ParticipantInfo[];
}

export interface InitialRollRecord {
  dice: [DieValue, DieValue];
  total: number;
  round: number;
}

export interface InitialRollBannerState {
  seq: number;
  kind: 'TIE' | 'WINNER';
  text: string;
}

export interface LastDiceRollState {
  seq: number;
  participantId: string;
  color: PlayerColor | null;
  dice: [DieValue, DieValue] | [DieValue];
  noticeText: string;
}

export interface MatchFinishedState {
  winnerParticipantId: string;
  winnerName: string;
  winnerColor: PlayerColor;
  finishReason: MatchFinishReason;
  summary: MatchParticipantSummary[];
}

export interface MatchViewState {
  matchId: string | null;
  startedAtMs: number | null;
  turnOrder: string[];
  activeParticipantId: string | null;
  activeColor: PlayerColor | null;
  turnPhase: TurnPhase | null;
  turnDeadlineMs: number | null;
  jailAttemptsLeft: number;
  consecutivePairs: number;
  pendingDice: [DieValue, DieValue] | [DieValue] | null;
  lastDiceRoll: LastDiceRollState | null;
  lastMovedTokens: MovedTokenRecord[];
  initialRolls: Record<string, InitialRollRecord>;
  initialRollBanner: InitialRollBannerState | null;
  pendingInitialIds: string[];
  tokens: TokenSnapshot[];
  finished: MatchFinishedState | null;
}

export interface NoticeEntry {
  id: string;
  timestampMs: number;
  text: string;
}

export interface GameState {
  connectionStatus: ConnectionStatus;
  session: SessionState | null;
  registeredUsername: string | null;
  registrationSeq: number;
  room: RoomViewState;
  match: MatchViewState;
  recommendation: UnicastPayloadByEvent['match.move_recommendation'] | null;
  stats: UnicastPayloadByEvent['stats.response'] | null;
  notices: NoticeEntry[];
  lastError: UnicastPayloadByEvent['server.error'] | null;
  clockOffsetMs: number;
}

export type GameAction =
  | { type: 'CONNECTION_CHANGED'; status: ConnectionStatus }
  | { type: 'CLEAR_ERROR' }
  | { type: 'DISMISS_MATCH' }
  | { type: 'SERVER_EVENT'; envelope: ServerToClientEnvelope };

const MAX_NOTICES = 50;

const INITIAL_ROOM_STATE: RoomViewState = {
  status: 'WAITING',
  locked: false,
  hostUserId: null,
  participants: [],
};

const INITIAL_MATCH_STATE: MatchViewState = {
  matchId: null,
  startedAtMs: null,
  turnOrder: [],
  activeParticipantId: null,
  activeColor: null,
  turnPhase: null,
  turnDeadlineMs: null,
  jailAttemptsLeft: 3,
  consecutivePairs: 0,
  pendingDice: null,
  lastDiceRoll: null,
  lastMovedTokens: [],
  initialRolls: {},
  initialRollBanner: null,
  pendingInitialIds: [],
  tokens: [],
  finished: null,
};

export const initialGameState: GameState = {
  connectionStatus: 'disconnected',
  session: null,
  registeredUsername: null,
  registrationSeq: 0,
  room: INITIAL_ROOM_STATE,
  match: INITIAL_MATCH_STATE,
  recommendation: null,
  stats: null,
  notices: [],
  lastError: null,
  clockOffsetMs: 0,
};

function buildLastDiceRoll(
  state: GameState,
  participantId: string,
  dice: [DieValue, DieValue] | [DieValue],
  noticeText: string,
): LastDiceRollState {
  const roller = state.room.participants.find(
    (p) => p.participant_id === participantId,
  );
  return {
    seq: (state.match.lastDiceRoll?.seq ?? 0) + 1,
    participantId,
    color: roller?.color ?? state.match.activeColor,
    dice,
    noticeText,
  };
}

function appendNotice(
  notices: NoticeEntry[],
  timestampMs: number,
  text: string,
): NoticeEntry[] {
  const next: NoticeEntry = {
    id: `${timestampMs}-${notices.length}-${text}`,
    timestampMs,
    text,
  };
  const combined = [...notices, next];
  return combined.length > MAX_NOTICES
    ? combined.slice(combined.length - MAX_NOTICES)
    : combined;
}

export function gameReducer(state: GameState, action: GameAction): GameState {
  if (action.type === 'CONNECTION_CHANGED') {
    return {
      ...state,
      connectionStatus: action.status,
    };
  }

  if (action.type === 'CLEAR_ERROR') {
    return {
      ...state,
      lastError: null,
    };
  }

  if (action.type === 'DISMISS_MATCH') {
    return {
      ...state,
      recommendation: null,
      notices: [],
      match: INITIAL_MATCH_STATE,
    };
  }

  const { envelope } = action;
  switch (envelope.event) {
    case 'auth.registered':
      return {
        ...state,
        registeredUsername: envelope.payload.username,
        registrationSeq: (state.registrationSeq ?? 0) + 1,
        lastError: null,
      };

    case 'auth.authenticated':
      return {
        ...state,
        session: {
          sessionToken: envelope.payload.session_token,
          userId: envelope.payload.user_id,
          username: envelope.payload.username,
        },
        lastError: null,
      };

    case 'auth.logged_out':
      return {
        ...initialGameState,
        connectionStatus: state.connectionStatus,
      };

    case 'time.sync_request':
      return state;

    case 'time.sync_adjustment':
      return {
        ...state,
        clockOffsetMs: envelope.payload.offset_ms,
      };

    case 'server.error':
      if (envelope.payload.code === 'UNAUTHENTICATED') {
        return {
          ...initialGameState,
          connectionStatus: state.connectionStatus,
          registeredUsername: state.registeredUsername,
          registrationSeq: state.registrationSeq,
          lastError: envelope.payload,
        };
      }
      return {
        ...state,
        lastError: envelope.payload,
      };

    case 'room.state_updated':
      return {
        ...state,
        room: {
          status: envelope.payload.status,
          locked: envelope.payload.locked,
          hostUserId: envelope.payload.host_user_id,
          participants: envelope.payload.participants,
        },
        lastError: null,
      };

    case 'match.started':
      return {
        ...state,
        recommendation: null,
        notices: [],
        match: {
          ...INITIAL_MATCH_STATE,
          matchId: envelope.payload.match_id,
          startedAtMs: envelope.payload.started_at_ms,
          turnOrder: envelope.payload.turn_order,
          turnPhase: 'WAIT_INITIAL_ROLL',
          pendingInitialIds: envelope.payload.turn_order,
          tokens: envelope.payload.tokens_snapshot,
        },
      };

    case 'match.initial_roll_result': {
      const lastDiceRoll = buildLastDiceRoll(
        state,
        envelope.payload.participant_id,
        envelope.payload.dice,
        '',
      );
      const nextBannerSeq = (state.match.initialRollBanner?.seq ?? 0) + 1;
      const roundResetForTie =
        envelope.payload.pending_participants.includes(
          envelope.payload.participant_id,
        );
      if (roundResetForTie) {
        return {
          ...state,
          match: {
            ...state.match,
            lastDiceRoll,
            initialRolls: {},
            pendingInitialIds: envelope.payload.pending_participants,
            initialRollBanner: {
              seq: nextBannerSeq,
              kind: 'TIE',
              text: `¡Empate con ${envelope.payload.total}! Se repite la tirada inicial para desempatar.`,
            },
          },
        };
      }
      const baseRolls =
        envelope.payload.tie_break_round > 0 &&
        Object.values(state.match.initialRolls).some(
          (entry) => entry.round < envelope.payload.tie_break_round,
        )
          ? {}
          : state.match.initialRolls;
      const winnerId = envelope.payload.winner_participant_id;
      const winnerParticipant = winnerId
        ? state.room.participants.find((p) => p.participant_id === winnerId)
        : undefined;
      const winnerName =
        winnerParticipant?.display_name ?? envelope.payload.display_name;
      const initialRollBanner: InitialRollBannerState | null = winnerId
        ? {
            seq: nextBannerSeq,
            kind: 'WINNER',
            text: `¡${winnerName} sacó el mayor puntaje y empieza la partida!`,
          }
        : envelope.payload.tie_break_round > 0
          ? state.match.initialRollBanner
          : null;
      return {
        ...state,
        match: {
          ...state.match,
          lastDiceRoll,
          initialRolls: {
            ...baseRolls,
            [envelope.payload.participant_id]: {
              dice: envelope.payload.dice,
              total: envelope.payload.total,
              round: envelope.payload.tie_break_round,
            },
          },
          pendingInitialIds: envelope.payload.pending_participants,
          initialRollBanner,
        },
      };
    }

    case 'match.turn_changed':
      return {
        ...state,
        recommendation: null,
        match: {
          ...state.match,
          activeParticipantId: envelope.payload.active_participant_id,
          activeColor: envelope.payload.active_color,
          turnPhase: envelope.payload.turn_phase,
          turnDeadlineMs: envelope.payload.turn_deadline_ms,
          jailAttemptsLeft: envelope.payload.jail_attempts_left,
          consecutivePairs: envelope.payload.consecutive_pairs,
          pendingDice: null,
          lastMovedTokens:
            envelope.payload.reason === 'NORMAL' ||
            envelope.payload.reason === 'PAIRS_RETAIN'
              ? state.match.lastMovedTokens
              : [],
        },
        notices: appendNotice(
          state.notices,
          envelope.timestamp_ms,
          envelope.payload.notice_text,
        ),
      };

    case 'match.dice_rolled':
      return {
        ...state,
        match: {
          ...state.match,
          pendingDice: envelope.payload.dice,
          lastMovedTokens: [],
          initialRollBanner: null,
          lastDiceRoll: buildLastDiceRoll(
            state,
            envelope.payload.participant_id,
            envelope.payload.dice,
            envelope.payload.notice_text,
          ),
          consecutivePairs: envelope.payload.consecutive_pairs,
          jailAttemptsLeft: envelope.payload.jail_attempts_left,
          turnPhase: envelope.payload.turn_phase,
        },
        notices: appendNotice(
          state.notices,
          envelope.timestamp_ms,
          envelope.payload.notice_text,
        ),
      };

    case 'match.move_recommendation':
      return {
        ...state,
        recommendation: envelope.payload,
      };

    case 'match.board_updated':
      return {
        ...state,
        match: {
          ...state.match,
          tokens: envelope.payload.tokens_snapshot,
          lastMovedTokens: envelope.payload.moved_tokens,
          lastDiceRoll:
            envelope.payload.action_kind === 'JAIL_EXIT_ALL'
              ? state.match.lastDiceRoll
              : null,
        },
        notices: appendNotice(
          state.notices,
          envelope.timestamp_ms,
          envelope.payload.notice_text,
        ),
      };

    case 'match.player_disconnected':
      return {
        ...state,
        room: {
          ...state.room,
          hostUserId: envelope.payload.new_host_user_id,
          participants: state.room.participants.map((p) =>
            p.participant_id === envelope.payload.disconnected_participant_id
              ? { ...p, connection_status: 'DISCONNECTED' }
              : p,
          ),
        },
        match: {
          ...state.match,
          tokens: state.match.tokens.filter(
            (token) =>
              token.participant_id !==
              envelope.payload.disconnected_participant_id,
          ),
        },
        notices: appendNotice(
          state.notices,
          envelope.timestamp_ms,
          envelope.payload.notice_text,
        ),
      };

    case 'match.finished':
      return {
        ...state,
        recommendation: null,
        room: {
          ...state.room,
          locked: !envelope.payload.room_unlocked,
        },
        match: {
          ...state.match,
          pendingDice: null,
          lastDiceRoll: null,
          lastMovedTokens: [],
          initialRollBanner: null,
          finished: {
            winnerParticipantId: envelope.payload.winner_participant_id,
            winnerName: envelope.payload.winner_name,
            winnerColor: envelope.payload.winner_color,
            finishReason: envelope.payload.finish_reason,
            summary: envelope.payload.summary,
          },
        },
        notices: appendNotice(
          state.notices,
          envelope.timestamp_ms,
          `${envelope.payload.winner_name} ganó la partida.`,
        ),
      };

    case 'stats.response':
      return {
        ...state,
        stats: envelope.payload,
        lastError: null,
      };
  }
}
