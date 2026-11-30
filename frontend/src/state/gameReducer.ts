import type {
  DieValue,
  MatchFinishReason,
  MatchParticipantSummary,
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
  pendingDice: [DieValue, DieValue] | null;
  initialRolls: Record<string, InitialRollRecord>;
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
  initialRolls: {},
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
      const roundResetForTie =
        envelope.payload.pending_participants.includes(
          envelope.payload.participant_id,
        );
      if (roundResetForTie) {
        return {
          ...state,
          match: {
            ...state.match,
            initialRolls: {},
            pendingInitialIds: envelope.payload.pending_participants,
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
      return {
        ...state,
        match: {
          ...state.match,
          initialRolls: {
            ...baseRolls,
            [envelope.payload.participant_id]: {
              dice: envelope.payload.dice,
              total: envelope.payload.total,
              round: envelope.payload.tie_break_round,
            },
          },
          pendingInitialIds: envelope.payload.pending_participants,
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
      };
  }
}
