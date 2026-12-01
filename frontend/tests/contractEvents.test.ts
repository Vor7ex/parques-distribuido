import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import eventsSchema from '../../specs/001-parques-distribuido/contracts/events.schema.json';
import {
  buildClientEnvelope,
  type ClientToServerEnvelope,
  type ServerToClientEnvelope,
} from '../src/contracts/events';

const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(eventsSchema);

const validateClientEnvelope = ajv.compile({
  $ref: `${eventsSchema.$id}#/$defs/ClientToServerEnvelope`,
});
const validateServerEnvelope = ajv.compile({
  $ref: `${eventsSchema.$id}#/$defs/ServerToClientEnvelope`,
});

describe('contracts/events (T014)', () => {
  it('builds valid minimal envelopes for all 16 client-to-server events', () => {
    const envelopes: ClientToServerEnvelope[] = [
      buildClientEnvelope(
        'auth.register',
        { username: 'ana', password: 'secret-password' },
        { requestId: 'req-1' },
      ),
      buildClientEnvelope(
        'auth.login',
        { username: 'ana', password: 'secret-password' },
        { requestId: 'req-2' },
      ),
      buildClientEnvelope('auth.logout', {}, { sessionToken: 'tok-1', requestId: 'req-3' }),
      buildClientEnvelope('room.join', {}, { sessionToken: 'tok-1', requestId: 'req-4' }),
      buildClientEnvelope('room.leave', {}, { sessionToken: 'tok-1', requestId: 'req-5' }),
      buildClientEnvelope(
        'room.select_color',
        { color: 'RED' },
        { sessionToken: 'tok-1', requestId: 'req-6' },
      ),
      buildClientEnvelope(
        'room.add_bot',
        { color: 'YELLOW' },
        { sessionToken: 'tok-1', requestId: 'req-7' },
      ),
      buildClientEnvelope(
        'room.remove_bot',
        { participant_id: 'bot_1' },
        { sessionToken: 'tok-1', requestId: 'req-8' },
      ),
      buildClientEnvelope('room.start_match', {}, { sessionToken: 'tok-1', requestId: 'req-9' }),
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: 's1', client_time_ms: 1795980000050 },
        { sessionToken: 'tok-1', requestId: 'req-10' },
      ),
      buildClientEnvelope('match.roll_initial', {}, { sessionToken: 'tok-1', requestId: 'req-11' }),
      buildClientEnvelope('match.roll_dice', {}, { sessionToken: 'tok-1', requestId: 'req-12' }),
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_09' }] },
        { sessionToken: 'tok-1', requestId: 'req-13' },
      ),
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: 'tok-1', requestId: 'req-14' },
      ),
      buildClientEnvelope(
        'match.jail_choice',
        {
          choice: 'EXIT_ONE_AND_MOVE',
          move: { token_id: 2, to_node_id: 'TRACK_19' },
        },
        { sessionToken: 'tok-1', requestId: 'req-15' },
      ),
      buildClientEnvelope(
        'match.crown_token',
        { token_id: 1 },
        { sessionToken: 'tok-1', requestId: 'req-16' },
      ),
      buildClientEnvelope(
        'stats.query',
        { target_username: 'ana' },
        { sessionToken: 'tok-1', requestId: 'req-17' },
      ),
    ];

    expect(new Set(envelopes.map((env) => env.event)).size).toBe(16);

    for (const envelope of envelopes) {
      const valid = validateClientEnvelope(envelope);
      expect(valid, JSON.stringify(validateClientEnvelope.errors)).toBe(true);
    }

    expect(envelopes[0]).not.toHaveProperty('session_token');
    expect(envelopes[0]).not.toHaveProperty('room_id');
    expect(envelopes[2]).not.toHaveProperty('room_id');
    expect(envelopes[16]).not.toHaveProperty('room_id');
  });

  it('validates all 8 unicast server-to-client event contracts', () => {
    const unicastEvents: ServerToClientEnvelope[] = [
      {
        event: 'auth.registered',
        delivery: 'unicast',
        timestamp_ms: 1795980000001,
        request_id: 'req-1',
        payload: { user_id: 'u-1', username: 'ana' },
      },
      {
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 1795980000002,
        request_id: 'req-2',
        payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
      },
      {
        event: 'auth.logged_out',
        delivery: 'unicast',
        timestamp_ms: 1795980000003,
        request_id: 'req-3',
        payload: { username: 'ana' },
      },
      {
        event: 'time.sync_request',
        delivery: 'unicast',
        timestamp_ms: 1795980000004,
        room_id: 'global',
        request_id: null,
        payload: { sync_id: 's1', server_t0_ms: 1795980000000 },
      },
      {
        event: 'time.sync_adjustment',
        delivery: 'unicast',
        timestamp_ms: 1795980000020,
        room_id: 'global',
        request_id: 'req-10',
        payload: {
          sync_id: 's1',
          offset_ms: -12,
          synced_epoch_ms: 1795980000040,
          rtt_ms: 18,
        },
      },
      {
        event: 'match.move_recommendation',
        delivery: 'unicast',
        timestamp_ms: 1795980000500,
        room_id: 'global',
        request_id: null,
        payload: {
          recommendation_id: 'rec-1',
          dice: [4, 2],
          action_kind: 'MOVE_SUM',
          suggested_moves: [
            {
              token_id: 0,
              from_node_id: 'TRACK_03',
              to_node_id: 'TRACK_09',
              steps: 6,
            },
          ],
          justification: 'Captura la ficha rival en TRACK_09 y avanza 6 casillas.',
        },
      },
      {
        event: 'stats.response',
        delivery: 'unicast',
        timestamp_ms: 1795980000600,
        request_id: 'req-17',
        payload: {
          personal_history: [
            {
              match_id: 'm1',
              ended_at_ms: 1795979000000,
              color: 'RED',
              outcome: 'WON',
              winner_name: 'ana',
              tokens_in_meta: 4,
            },
          ],
          leaderboard: [
            {
              username: 'ana',
              matches_won: 5,
              matches_played: 7,
              win_rate_pct: 71.43,
            },
          ],
          target_probability: {
            username: 'ana',
            matches_played: 7,
            matches_won: 5,
            win_probability_pct: 71.43,
            has_history: true,
          },
        },
      },
      {
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 1795980000700,
        request_id: 'req-12',
        payload: {
          code: 'NOT_YOUR_TURN',
          message: 'No es tu turno en este momento.',
          related_event: 'match.roll_dice',
        },
      },
    ];

    for (const envelope of unicastEvents) {
      const valid = validateServerEnvelope(envelope);
      expect(valid, JSON.stringify(validateServerEnvelope.errors)).toBe(true);
    }
  });

  it('validates all 8 broadcast server-to-client event contracts', () => {
    const broadcastEvents: ServerToClientEnvelope[] = [
      {
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 1795980000010,
        room_id: 'global',
        request_id: 'req-4',
        payload: {
          status: 'WAITING',
          locked: false,
          host_user_id: 'u-1',
          participants: [
            {
              participant_id: 'u-1',
              display_name: 'ana',
              is_bot: false,
              color: 'RED',
              connection_status: 'CONNECTED',
            },
            {
              participant_id: 'bot_1',
              display_name: 'Bot Amarillo',
              is_bot: true,
              color: 'YELLOW',
              connection_status: 'CONNECTED',
            },
          ],
        },
      },
      {
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: 1795980000100,
        room_id: 'global',
        request_id: 'req-9',
        payload: {
          match_id: 'm2',
          started_at_ms: 1795980000100,
          phase: 'INITIAL_ROLL',
          turn_order: ['u-1', 'bot_1'],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'bot_1', token_id: 0, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'bot_1', token_id: 1, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'bot_1', token_id: 2, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'bot_1', token_id: 3, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
          ],
        },
      },
      {
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 1795980000200,
        room_id: 'global',
        request_id: 'req-11',
        payload: {
          participant_id: 'u-1',
          display_name: 'ana',
          dice: [5, 4],
          total: 9,
          tie_break_round: 0,
          pending_participants: ['bot_1'],
          winner_participant_id: null,
        },
      },
      {
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 1795980000300,
        room_id: 'global',
        request_id: null,
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 1795980060300,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'INITIAL_WINNER',
          notice_text: 'Turno de ana (Rojo).',
        },
      },
      {
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 1795980000400,
        room_id: 'global',
        request_id: 'req-12',
        payload: {
          participant_id: 'u-1',
          is_bot: false,
          dice: [3, 3],
          is_pair: true,
          consecutive_pairs: 1,
          jail_attempts_left: 2,
          has_legal_moves: true,
          turn_phase: 'WAIT_ACTION',
          notice_text: 'ana sacó pares (3-3).',
        },
      },
      {
        event: 'match.board_updated',
        delivery: 'broadcast',
        timestamp_ms: 1795980000500,
        room_id: 'global',
        request_id: 'req-13',
        payload: {
          actor_participant_id: 'u-1',
          is_bot: false,
          action_kind: 'MOVE_SUM',
          moved_tokens: [
            {
              participant_id: 'u-1',
              token_id: 0,
              color: 'RED',
              from_node_id: 'TRACK_03',
              to_node_id: 'TRACK_09',
              steps_from_salida: 9,
            },
          ],
          captures: [
            {
              victim_participant_id: 'bot_1',
              victim_token_id: 1,
              victim_color: 'YELLOW',
              sent_from_node_id: 'TRACK_09',
              sent_to_node_id: 'JAIL_YELLOW',
            },
          ],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'TRACK_09', steps_from_salida: 9 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
          ],
          notice_text: 'ana movió ficha #1 a TRACK_09.',
        },
      },
      {
        event: 'match.player_disconnected',
        delivery: 'broadcast',
        timestamp_ms: 1795980000800,
        room_id: 'global',
        request_id: null,
        payload: {
          disconnected_participant_id: 'u-2',
          display_name: 'carlos',
          removed_tokens: [{ token_id: 0, from_node_id: 'TRACK_21' }],
          new_host_user_id: 'u-1',
          remaining_active_count: 2,
          notice_text: 'carlos se desconectó; sus fichas fueron retiradas.',
        },
      },
      {
        event: 'match.finished',
        delivery: 'broadcast',
        timestamp_ms: 1795980000900,
        room_id: 'global',
        request_id: null,
        payload: {
          match_id: 'm2',
          winner_participant_id: 'u-1',
          winner_name: 'ana',
          winner_color: 'RED',
          finish_reason: 'FOUR_TOKENS_META',
          summary: [
            {
              participant_id: 'u-1',
              display_name: 'ana',
              color: 'RED',
              is_bot: false,
              tokens_in_meta: 4,
              captures_made: 2,
              final_status: 'WON',
            },
            {
              participant_id: 'bot_1',
              display_name: 'Bot Amarillo',
              color: 'YELLOW',
              is_bot: true,
              tokens_in_meta: 1,
              captures_made: 0,
              final_status: 'LOST',
            },
          ],
          room_unlocked: true,
        },
      },
    ];

    for (const envelope of broadcastEvents) {
      const valid = validateServerEnvelope(envelope);
      expect(valid, JSON.stringify(validateServerEnvelope.errors)).toBe(true);
    }
  });

  it('rejects invalid node ids, extra fields, wrong jail_choice payloads, and mismatched delivery', () => {
    const invalidNodeMove = {
      event: 'match.move_token',
      session_token: 'tok-1',
      room_id: 'global',
      payload: { moves: [{ token_id: 0, to_node_id: 'TRACK_68' }] },
    };
    const missingMoveOnExitOne = {
      event: 'match.jail_choice',
      session_token: 'tok-1',
      room_id: 'global',
      payload: { choice: 'EXIT_ONE_AND_MOVE' },
    };
    const extraMoveOnExitAll = {
      event: 'match.jail_choice',
      session_token: 'tok-1',
      room_id: 'global',
      payload: {
        choice: 'EXIT_ALL',
        move: { token_id: 0, to_node_id: 'TRACK_01' },
      },
    };
    const wrongDeliveryBroadcast = {
      event: 'room.state_updated',
      delivery: 'unicast',
      timestamp_ms: 1795980000010,
      room_id: 'global',
      payload: {
        status: 'WAITING',
        locked: false,
        host_user_id: null,
        participants: [],
      },
    };

    expect(validateClientEnvelope(invalidNodeMove)).toBe(false);
    expect(validateClientEnvelope(missingMoveOnExitOne)).toBe(false);
    expect(validateClientEnvelope(extraMoveOnExitAll)).toBe(false);
    expect(validateServerEnvelope(wrongDeliveryBroadcast)).toBe(false);
  });

  it('throws when building protected client events without a session token', () => {
    expect(() =>
      buildClientEnvelope('room.join', {}, { sessionToken: '' }),
    ).toThrow(/session_token/i);
    expect(() =>
      buildClientEnvelope('auth.logout', {}, { sessionToken: '' }),
    ).toThrow(/session_token/i);
    expect(() =>
      buildClientEnvelope('stats.query', {}, { sessionToken: '' }),
    ).toThrow(/session_token/i);
  });

  it('accepts optional empty payloads for room.add_bot and stats.query', () => {
    const addBotAuto = buildClientEnvelope('room.add_bot', {}, { sessionToken: 'tok-1' });
    const ownStats = buildClientEnvelope('stats.query', {}, { sessionToken: 'tok-1' });

    expect(validateClientEnvelope(addBotAuto)).toBe(true);
    expect(validateClientEnvelope(ownStats)).toBe(true);
  });

  it('enforces cardinality bounds on moves, recommendations, board snapshots, and stats lists', () => {
    const splitMove = buildClientEnvelope(
      'match.move_token',
      {
        moves: [
          { token_id: 0, to_node_id: 'TRACK_04' },
          { token_id: 1, to_node_id: 'TRACK_02' },
        ],
      },
      { sessionToken: 'tok-1' },
    );
    const threeMovesInvalid = {
      event: 'match.move_token',
      session_token: 'tok-1',
      room_id: 'global',
      payload: {
        moves: [
          { token_id: 0, to_node_id: 'TRACK_04' },
          { token_id: 1, to_node_id: 'TRACK_02' },
          { token_id: 2, to_node_id: 'TRACK_03' },
        ],
      },
    };
    const maxRecommendation: ServerToClientEnvelope = {
      event: 'match.move_recommendation',
      delivery: 'unicast',
      timestamp_ms: 1795980001000,
      room_id: 'global',
      request_id: null,
      payload: {
        recommendation_id: 'rec-2',
        dice: [6, 6],
        action_kind: 'JAIL_EXIT_ALL',
        suggested_moves: [
          { token_id: 0, from_node_id: 'JAIL_RED', to_node_id: 'TRACK_00', steps: 0 },
          { token_id: 1, from_node_id: 'JAIL_RED', to_node_id: 'TRACK_00', steps: 0 },
          { token_id: 2, from_node_id: 'JAIL_RED', to_node_id: 'TRACK_00', steps: 0 },
        ],
        justification: 'Saca las 3 fichas de la cárcel y repite turno.',
      },
    };
    const overStepsRecommendation = {
      ...maxRecommendation,
      payload: {
        ...maxRecommendation.payload,
        suggested_moves: [
          { token_id: 0, from_node_id: 'TRACK_00', to_node_id: 'TRACK_13', steps: 13 },
        ],
      },
    };
    const zeroHistoryStats: ServerToClientEnvelope = {
      event: 'stats.response',
      delivery: 'unicast',
      timestamp_ms: 1795980001100,
      request_id: 'req-20',
      payload: {
        personal_history: [],
        leaderboard: [],
        target_probability: {
          username: 'nuevo',
          matches_played: 0,
          matches_won: 0,
          win_probability_pct: 0,
          has_history: false,
        },
      },
    };
    const oversizedLeaderboardStats = {
      ...zeroHistoryStats,
      payload: {
        ...zeroHistoryStats.payload,
        leaderboard: Array.from({ length: 11 }, (_, index) => ({
          username: `player_${index}`,
          matches_won: 1,
          matches_played: 2,
          win_rate_pct: 50,
        })),
      },
    };
    const tooFewTokensSnapshot = {
      event: 'match.board_updated',
      delivery: 'broadcast',
      timestamp_ms: 1795980001200,
      room_id: 'global',
      request_id: null,
      payload: {
        actor_participant_id: 'u-1',
        is_bot: false,
        action_kind: 'MOVE_SINGLE',
        moved_tokens: [],
        captures: [],
        tokens_snapshot: [
          { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'TRACK_01', steps_from_salida: 1 },
          { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
          { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
        ],
        notice_text: 'Snapshot incompleto.',
      },
    };

    expect(validateClientEnvelope(splitMove)).toBe(true);
    expect(validateClientEnvelope(threeMovesInvalid)).toBe(false);
    expect(validateServerEnvelope(maxRecommendation)).toBe(true);
    expect(validateServerEnvelope(overStepsRecommendation)).toBe(false);
    expect(validateServerEnvelope(zeroHistoryStats)).toBe(true);
    expect(validateServerEnvelope(oversizedLeaderboardStats)).toBe(false);
    expect(validateServerEnvelope(tooFewTokensSnapshot)).toBe(false);
  });

  it('rejects invalid username format and short passwords in auth payloads', () => {
    const shortUsername = buildClientEnvelope('auth.register', {
      username: 'ab',
      password: 'secret-password',
    });
    const spaceInUsername = buildClientEnvelope('auth.login', {
      username: 'ana maria',
      password: 'secret-password',
    });
    const shortPassword = buildClientEnvelope('auth.register', {
      username: 'ana',
      password: '123',
    });

    expect(validateClientEnvelope(shortUsername)).toBe(false);
    expect(validateClientEnvelope(spaceInUsername)).toBe(false);
    expect(validateClientEnvelope(shortPassword)).toBe(false);
  });
});
