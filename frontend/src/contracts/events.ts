export type PlayerColor = 'RED' | 'YELLOW' | 'BLUE' | 'GREEN';

export type DeliveryKind = 'unicast' | 'broadcast';

export type RoomStatus =
  | 'WAITING'
  | 'SYNCING'
  | 'INITIAL_ROLL'
  | 'IN_PROGRESS'
  | 'FINISHED';

export type TurnPhase =
  | 'WAIT_INITIAL_ROLL'
  | 'WAIT_ROLL'
  | 'WAIT_ACTION'
  | 'WAIT_CROWN_CHOICE';

export type ActionKind =
  | 'JAIL_EXIT_ALL'
  | 'JAIL_EXIT_ONE_AND_MOVE'
  | 'MOVE_SUM'
  | 'MOVE_SPLIT'
  | 'MOVE_SINGLE'
  | 'CROWN';

export type TokenId = 0 | 1 | 2 | 3;

export type DieValue = 1 | 2 | 3 | 4 | 5 | 6;

type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type HomeIndex = '0' | '1' | '2' | '3' | '4' | '5' | '6';

export type TrackNodeId =
  | `TRACK_${'0' | '1' | '2' | '3' | '4' | '5'}${Digit}`
  | `TRACK_6${'0' | '1' | '2' | '3' | '4' | '5' | '6' | '7'}`;

export type HomeNodeId = `HOME_${PlayerColor}_${HomeIndex}`;

export type JailNodeId = `JAIL_${PlayerColor}`;

export type NodeId = TrackNodeId | HomeNodeId | JailNodeId | 'META';

export type ErrorCode =
  | 'INVALID_PAYLOAD'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'USERNAME_TAKEN'
  | 'USER_NOT_FOUND'
  | 'ROOM_LOCKED'
  | 'ROOM_FULL'
  | 'ALREADY_IN_ROOM'
  | 'COLOR_TAKEN'
  | 'FORBIDDEN_NOT_HOST'
  | 'NOT_ENOUGH_PLAYERS'
  | 'COLOR_REQUIRED'
  | 'NOT_YOUR_TURN'
  | 'INVALID_PHASE'
  | 'ILLEGAL_MOVE';

export type TurnChangeReason =
  | 'INITIAL_WINNER'
  | 'NORMAL'
  | 'PAIRS_RETAIN'
  | 'NO_LEGAL_MOVES'
  | 'TIMEOUT'
  | 'DISCONNECT';

export type MatchFinishReason = 'FOUR_TOKENS_META' | 'DEFAULT_DISCONNECT';

export type ParticipantOutcome = 'WON' | 'LOST' | 'DISCONNECTED';

export type EmptyPayload = Record<string, never>;

export interface MoveIntent {
  token_id: TokenId;
  to_node_id: NodeId;
}

export interface TokenSnapshot {
  participant_id: string;
  token_id: TokenId;
  color: PlayerColor;
  node_id: NodeId;
  steps_from_salida: number;
}

export interface MovedTokenRecord {
  participant_id: string;
  token_id: TokenId;
  color: PlayerColor;
  from_node_id: NodeId;
  to_node_id: NodeId;
  steps_from_salida: number;
}

export interface CaptureRecord {
  victim_participant_id: string;
  victim_token_id: TokenId;
  victim_color: PlayerColor;
  sent_from_node_id: NodeId;
  sent_to_node_id: NodeId;
}

export interface PlannedStep {
  token_id: TokenId;
  from_node_id: NodeId;
  to_node_id: NodeId;
  steps: number;
}

export interface ParticipantInfo {
  participant_id: string;
  display_name: string;
  is_bot: boolean;
  color: PlayerColor | null;
  connection_status: 'CONNECTED' | 'DISCONNECTED';
}

export interface PersonalMatchHistoryEntry {
  match_id: string;
  ended_at_ms: number;
  color: PlayerColor;
  outcome: ParticipantOutcome;
  winner_name: string;
  tokens_in_meta: number;
}

export interface LeaderboardEntry {
  username: string;
  matches_won: number;
  matches_played: number;
  win_rate_pct: number;
}

export interface TargetProbability {
  username: string;
  matches_played: number;
  matches_won: number;
  win_probability_pct: number;
  has_history: boolean;
}

export interface MatchParticipantSummary {
  participant_id: string;
  display_name: string;
  color: PlayerColor;
  is_bot: boolean;
  tokens_in_meta: number;
  captures_made: number;
  final_status: ParticipantOutcome;
}

export interface RemovedTokenRecord {
  token_id: TokenId;
  from_node_id: NodeId;
}

export type JailChoicePayload =
  | { choice: 'EXIT_ALL' }
  | { choice: 'EXIT_ONE_AND_MOVE'; move: MoveIntent };

export interface ClientPayloadByEvent {
  'auth.register': { username: string; password: string };
  'auth.login': { username: string; password: string };
  'auth.logout': EmptyPayload;
  'room.join': EmptyPayload;
  'room.leave': EmptyPayload;
  'room.select_color': { color: PlayerColor };
  'room.add_bot': { color?: PlayerColor };
  'room.remove_bot': { participant_id: string };
  'room.start_match': EmptyPayload;
  'time.sync_client_time': { sync_id: string; client_time_ms: number };
  'match.roll_initial': EmptyPayload;
  'match.roll_dice': EmptyPayload;
  'match.move_token': { moves: [MoveIntent] | [MoveIntent, MoveIntent] };
  'match.jail_choice': JailChoicePayload;
  'match.crown_token': { token_id: TokenId };
  'stats.query': { target_username?: string };
}

export type ClientEventName = keyof ClientPayloadByEvent;
export type PublicAuthEventName = 'auth.register' | 'auth.login';
export type SessionOnlyEventName = 'auth.logout' | 'stats.query';
export type RoomEventName = Exclude<
  ClientEventName,
  PublicAuthEventName | SessionOnlyEventName
>;

export type ClientToServerEnvelope =
  | {
      [K in PublicAuthEventName]: {
        event: K;
        request_id?: string | null;
        payload: ClientPayloadByEvent[K];
      };
    }[PublicAuthEventName]
  | {
      [K in SessionOnlyEventName]: {
        event: K;
        request_id?: string | null;
        session_token: string;
        payload: ClientPayloadByEvent[K];
      };
    }[SessionOnlyEventName]
  | {
      [K in RoomEventName]: {
        event: K;
        request_id?: string | null;
        session_token: string;
        room_id: 'global';
        payload: ClientPayloadByEvent[K];
      };
    }[RoomEventName];

export interface UnicastPayloadByEvent {
  'auth.registered': { user_id: string; username: string };
  'auth.authenticated': {
    session_token: string;
    user_id: string;
    username: string;
  };
  'auth.logged_out': { username: string };
  'time.sync_request': { sync_id: string; server_t0_ms: number };
  'time.sync_adjustment': {
    sync_id: string;
    offset_ms: number;
    synced_epoch_ms: number;
    rtt_ms: number;
  };
  'match.move_recommendation': {
    recommendation_id: string;
    dice: [DieValue, DieValue];
    action_kind: ActionKind;
    suggested_moves: PlannedStep[];
    justification: string;
  };
  'stats.response': {
    personal_history: PersonalMatchHistoryEntry[];
    leaderboard: LeaderboardEntry[];
    target_probability: TargetProbability;
  };
  'server.error': {
    code: ErrorCode;
    message: string;
    related_event?: string | null;
  };
}

export interface BroadcastPayloadByEvent {
  'room.state_updated': {
    status: RoomStatus;
    locked: boolean;
    host_user_id: string | null;
    participants: ParticipantInfo[];
  };
  'match.started': {
    match_id: string;
    started_at_ms: number;
    phase: 'INITIAL_ROLL';
    turn_order: string[];
    tokens_snapshot: TokenSnapshot[];
  };
  'match.initial_roll_result': {
    participant_id: string;
    display_name: string;
    dice: [DieValue, DieValue];
    total: number;
    tie_break_round: number;
    pending_participants: string[];
    winner_participant_id: string | null;
  };
  'match.turn_changed': {
    active_participant_id: string;
    active_color: PlayerColor;
    turn_phase: TurnPhase;
    turn_deadline_ms: number | null;
    jail_attempts_left: number;
    consecutive_pairs: number;
    reason: TurnChangeReason;
    notice_text: string;
  };
  'match.dice_rolled': {
    participant_id: string;
    is_bot: boolean;
    dice: [DieValue, DieValue];
    is_pair: boolean;
    consecutive_pairs: number;
    jail_attempts_left: number;
    has_legal_moves: boolean;
    turn_phase: TurnPhase;
    notice_text: string;
  };
  'match.board_updated': {
    actor_participant_id: string;
    is_bot: boolean;
    action_kind: ActionKind;
    moved_tokens: MovedTokenRecord[];
    captures: CaptureRecord[];
    tokens_snapshot: TokenSnapshot[];
    notice_text: string;
  };
  'match.player_disconnected': {
    disconnected_participant_id: string;
    display_name: string;
    removed_tokens: RemovedTokenRecord[];
    new_host_user_id: string | null;
    remaining_active_count: number;
    notice_text: string;
  };
  'match.finished': {
    match_id: string;
    winner_participant_id: string;
    winner_name: string;
    winner_color: PlayerColor;
    finish_reason: MatchFinishReason;
    summary: MatchParticipantSummary[];
    room_unlocked: true;
  };
}

export type UnicastEventName = keyof UnicastPayloadByEvent;
export type BroadcastEventName = keyof BroadcastPayloadByEvent;
export type ServerEventName = UnicastEventName | BroadcastEventName;

export type UnicastEnvelope = {
  [K in UnicastEventName]: {
    event: K;
    delivery: 'unicast';
    timestamp_ms: number;
    room_id?: 'global' | null;
    request_id?: string | null;
    payload: UnicastPayloadByEvent[K];
  };
}[UnicastEventName];

export type BroadcastEnvelope = {
  [K in BroadcastEventName]: {
    event: K;
    delivery: 'broadcast';
    timestamp_ms: number;
    room_id: 'global';
    request_id?: string | null;
    payload: BroadcastPayloadByEvent[K];
  };
}[BroadcastEventName];

export type ServerToClientEnvelope = UnicastEnvelope | BroadcastEnvelope;

export interface EnvelopeAuthOptions {
  sessionToken?: string;
  requestId?: string | null;
}

const PUBLIC_EVENTS: ReadonlySet<ClientEventName> = new Set<PublicAuthEventName>([
  'auth.register',
  'auth.login',
]);

const SESSION_ONLY_EVENTS: ReadonlySet<ClientEventName> =
  new Set<SessionOnlyEventName>(['auth.logout', 'stats.query']);

/**
 * Construye un sobre cliente-servidor con la carga mínima exigida por el contrato.
 */
export function buildClientEnvelope<K extends PublicAuthEventName>(
  event: K,
  payload: ClientPayloadByEvent[K],
  options?: { requestId?: string | null },
): Extract<ClientToServerEnvelope, { event: K }>;
export function buildClientEnvelope<K extends SessionOnlyEventName>(
  event: K,
  payload: ClientPayloadByEvent[K],
  options: { sessionToken: string; requestId?: string | null },
): Extract<ClientToServerEnvelope, { event: K }>;
export function buildClientEnvelope<K extends RoomEventName>(
  event: K,
  payload: ClientPayloadByEvent[K],
  options: { sessionToken: string; requestId?: string | null },
): Extract<ClientToServerEnvelope, { event: K }>;
export function buildClientEnvelope<K extends ClientEventName>(
  event: K,
  payload: ClientPayloadByEvent[K],
  options: EnvelopeAuthOptions = {},
): ClientToServerEnvelope {
  const base: {
    event: K;
    payload: ClientPayloadByEvent[K];
    request_id?: string | null;
    session_token?: string;
    room_id?: 'global';
  } = {
    event,
    payload,
  };

  if (options.requestId !== undefined) {
    base.request_id = options.requestId;
  }

  if (!PUBLIC_EVENTS.has(event)) {
    if (!options.sessionToken) {
      throw new Error(`El evento ${event} requiere session_token.`);
    }
    base.session_token = options.sessionToken;

    if (!SESSION_ONLY_EVENTS.has(event)) {
      base.room_id = 'global';
    }
  }

  return base as ClientToServerEnvelope;
}
