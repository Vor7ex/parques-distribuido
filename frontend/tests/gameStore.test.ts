import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type {
  ClientToServerEnvelope,
  ServerToClientEnvelope,
} from '../src/contracts/events';
import { createMockServer } from '../src/services/mockServer';
import type { ConnectionStatus, GameTransport } from '../src/services/wsClient';
import { gameReducer, initialGameState } from '../src/state/gameReducer';
import { GameProvider, useGameStore } from '../src/state/gameStore';

function createFakeTransport() {
  let messageListener: ((msg: ServerToClientEnvelope) => void) | null = null;
  let statusListener: ((status: ConnectionStatus) => void) | null = null;
  const sent: ClientToServerEnvelope[] = [];
  const connect = vi.fn(() => {
    statusListener?.('connected');
  });
  const disconnect = vi.fn(() => {
    statusListener?.('disconnected');
  });

  const transport: GameTransport = {
    mode: 'mock',
    connect,
    disconnect,
    send: (envelope) => {
      sent.push(envelope);
    },
    subscribe: (listener) => {
      messageListener = listener;
      return () => {
        if (messageListener === listener) {
          messageListener = null;
        }
      };
    },
    onStatusChange: (listener) => {
      statusListener = listener;
      return () => {
        if (statusListener === listener) {
          statusListener = null;
        }
      };
    },
  };

  return {
    transport,
    sent,
    connect,
    disconnect,
    emit: (msg: ServerToClientEnvelope) => messageListener?.(msg),
    hasMessageListener: () => messageListener !== null,
  };
}

describe('state/gameStore (T017–T018)', () => {
  it('handles session lifecycle and isolates server errors from room/board state', () => {
    const afterRegister = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'auth.registered',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: { user_id: 'u-1', username: 'ana' },
      },
    });
    expect(afterRegister.registeredUsername).toBe('ana');

    const afterAuth = gameReducer(afterRegister, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 110,
        payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
      },
    });
    expect(afterAuth.session).toEqual({
      sessionToken: 'tok-1',
      userId: 'u-1',
      username: 'ana',
    });

    const withRoom = gameReducer(afterAuth, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 120,
        room_id: 'global',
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
          ],
        },
      },
    });

    const withError = gameReducer(withRoom, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 130,
        payload: {
          code: 'NOT_YOUR_TURN',
          message: 'No es tu turno.',
          related_event: 'match.roll_dice',
        },
      },
    });
    expect(withError.lastError?.code).toBe('NOT_YOUR_TURN');
    expect(withError.room.participants).toHaveLength(1);

    const clearedError = gameReducer(withError, { type: 'CLEAR_ERROR' });
    expect(clearedError.lastError).toBeNull();

    const afterLogout = gameReducer(clearedError, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'auth.logged_out',
        delivery: 'unicast',
        timestamp_ms: 140,
        payload: { username: 'ana' },
      },
    });
    expect(afterLogout.session).toBeNull();
    expect(afterLogout.room.participants).toHaveLength(0);
    expect(afterLogout.match.tokens).toHaveLength(0);
  });

  it('updates room state and Berkeley clockOffsetMs', () => {
    const afterRoom = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 200,
        room_id: 'global',
        payload: {
          status: 'SYNCING',
          locked: true,
          host_user_id: 'u-1',
          participants: [
            {
              participant_id: 'u-1',
              display_name: 'ana',
              is_bot: false,
              color: 'RED',
              connection_status: 'CONNECTED',
            },
          ],
        },
      },
    });
    expect(afterRoom.room.status).toBe('SYNCING');
    expect(afterRoom.room.locked).toBe(true);

    const afterSync = gameReducer(afterRoom, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'time.sync_adjustment',
        delivery: 'unicast',
        timestamp_ms: 220,
        room_id: 'global',
        payload: {
          sync_id: 'sync-1',
          offset_ms: -42,
          synced_epoch_ms: 1795980000220,
          rtt_ms: 12,
        },
      },
    });
    expect(afterSync.clockOffsetMs).toBe(-42);
  });

  it('transitions match state across started, initial roll, turn, dice, recommendation, board, and stats', () => {
    let state = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: 300,
        room_id: 'global',
        payload: {
          match_id: 'm-1',
          started_at_ms: 300,
          phase: 'INITIAL_ROLL',
          turn_order: ['u-1', 'bot-1'],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'bot-1', token_id: 0, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'bot-1', token_id: 1, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'bot-1', token_id: 2, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'bot-1', token_id: 3, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
          ],
        },
      },
    });
    expect(state.match.matchId).toBe('m-1');
    expect(state.match.turnPhase).toBe('WAIT_INITIAL_ROLL');
    expect(state.match.tokens).toHaveLength(8);

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 310,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          display_name: 'ana',
          dice: [6, 4],
          total: 10,
          tie_break_round: 0,
          pending_participants: ['bot-1'],
          winner_participant_id: null,
        },
      },
    });
    expect(state.match.initialRolls['u-1']).toEqual({
      dice: [6, 4],
      total: 10,
      round: 0,
    });
    expect(state.match.pendingInitialIds).toEqual(['bot-1']);

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 320,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60320,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'INITIAL_WINNER',
          notice_text: 'Turno inicial de ana.',
        },
      },
    });
    expect(state.match.activeParticipantId).toBe('u-1');
    expect(state.match.turnPhase).toBe('WAIT_ROLL');

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 330,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          is_bot: false,
          dice: [4, 2],
          is_pair: false,
          consecutive_pairs: 0,
          jail_attempts_left: 3,
          has_legal_moves: true,
          turn_phase: 'WAIT_ACTION',
          notice_text: 'ana sacó 4-2.',
        },
      },
    });
    expect(state.match.pendingDice).toEqual([4, 2]);
    expect(state.match.turnPhase).toBe('WAIT_ACTION');

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.move_recommendation',
        delivery: 'unicast',
        timestamp_ms: 335,
        room_id: 'global',
        payload: {
          recommendation_id: 'rec-1',
          dice: [4, 2],
          action_kind: 'MOVE_SUM',
          suggested_moves: [
            { token_id: 0, from_node_id: 'TRACK_00', to_node_id: 'TRACK_06', steps: 6 },
          ],
          justification: 'Avanza 6 casillas.',
        },
      },
    });
    expect(state.recommendation?.recommendation_id).toBe('rec-1');

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.board_updated',
        delivery: 'broadcast',
        timestamp_ms: 340,
        room_id: 'global',
        payload: {
          actor_participant_id: 'u-1',
          is_bot: false,
          action_kind: 'MOVE_SUM',
          moved_tokens: [
            {
              participant_id: 'u-1',
              token_id: 0,
              color: 'RED',
              from_node_id: 'TRACK_00',
              to_node_id: 'TRACK_06',
              steps_from_salida: 6,
            },
          ],
          captures: [],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'TRACK_06', steps_from_salida: 6 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
          ],
          notice_text: 'ana movió ficha #1.',
        },
      },
    });
    expect(state.match.tokens[0].node_id).toBe('TRACK_06');

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 350,
        room_id: 'global',
        payload: {
          active_participant_id: 'bot-1',
          active_color: 'YELLOW',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: null,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'NORMAL',
          notice_text: 'Turno de Bot Amarillo.',
        },
      },
    });
    expect(state.recommendation).toBeNull();
    expect(state.match.pendingDice).toBeNull();

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'stats.response',
        delivery: 'unicast',
        timestamp_ms: 360,
        payload: {
          personal_history: [],
          leaderboard: [],
          target_probability: {
            username: 'ana',
            matches_played: 0,
            matches_won: 0,
            win_probability_pct: 0,
            has_history: false,
          },
        },
      },
    });
    expect(state.stats?.target_probability.username).toBe('ana');
  });

  it('handles disconnects, match finished, and caps notices history at 50 entries', () => {
    let state = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 400,
        room_id: 'global',
        payload: {
          status: 'IN_PROGRESS',
          locked: true,
          host_user_id: 'u-1',
          participants: [
            { participant_id: 'u-1', display_name: 'ana', is_bot: false, color: 'RED', connection_status: 'CONNECTED' },
            { participant_id: 'u-2', display_name: 'luis', is_bot: false, color: 'YELLOW', connection_status: 'CONNECTED' },
          ],
        },
      },
    });

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: 410,
        room_id: 'global',
        payload: {
          match_id: 'm-2',
          started_at_ms: 410,
          phase: 'INITIAL_ROLL',
          turn_order: ['u-1', 'u-2'],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 0, color: 'YELLOW', node_id: 'TRACK_21', steps_from_salida: 4 },
            { participant_id: 'u-2', token_id: 1, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 2, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 3, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
          ],
        },
      },
    });

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.player_disconnected',
        delivery: 'broadcast',
        timestamp_ms: 420,
        room_id: 'global',
        payload: {
          disconnected_participant_id: 'u-1',
          display_name: 'ana',
          removed_tokens: [{ token_id: 0, from_node_id: 'JAIL_RED' }],
          new_host_user_id: 'u-2',
          remaining_active_count: 1,
          notice_text: 'ana se desconectó.',
        },
      },
    });
    expect(state.room.hostUserId).toBe('u-2');
    expect(state.match.tokens.every((t) => t.participant_id === 'u-2')).toBe(true);
    expect(
      state.room.participants.find((p) => p.participant_id === 'u-1')?.connection_status,
    ).toBe('DISCONNECTED');

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.finished',
        delivery: 'broadcast',
        timestamp_ms: 430,
        room_id: 'global',
        payload: {
          match_id: 'm-2',
          winner_participant_id: 'u-2',
          winner_name: 'luis',
          winner_color: 'YELLOW',
          finish_reason: 'DEFAULT_DISCONNECT',
          summary: [
            { participant_id: 'u-2', display_name: 'luis', color: 'YELLOW', is_bot: false, tokens_in_meta: 0, captures_made: 0, final_status: 'WON' },
            { participant_id: 'u-1', display_name: 'ana', color: 'RED', is_bot: false, tokens_in_meta: 0, captures_made: 0, final_status: 'DISCONNECTED' },
          ],
          room_unlocked: true,
        },
      },
    });
    expect(state.match.finished?.finishReason).toBe('DEFAULT_DISCONNECT');
    expect(state.room.locked).toBe(false);

    for (let i = 0; i < 60; i += 1) {
      state = gameReducer(state, {
        type: 'SERVER_EVENT',
        envelope: {
          event: 'match.turn_changed',
          delivery: 'broadcast',
          timestamp_ms: 500 + i,
          room_id: 'global',
          payload: {
            active_participant_id: 'u-2',
            active_color: 'YELLOW',
            turn_phase: 'WAIT_ROLL',
            turn_deadline_ms: null,
            jail_attempts_left: 3,
            consecutive_pairs: 0,
            reason: 'NORMAL',
            notice_text: `Aviso ${i}`,
          },
        },
      });
    }
    expect(state.notices).toHaveLength(50);
    expect(state.notices[state.notices.length - 1].text).toBe('Aviso 59');
  });

  it('auto-responds to time.sync_request, cleans up on unmount, and guards useGameStore outside provider', () => {
    expect(() => renderHook(() => useGameStore())).toThrow(/GameProvider/);

    const fake = createFakeTransport();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(GameProvider, { transport: fake.transport, children });

    const { result, unmount } = renderHook(() => useGameStore(), { wrapper });
    expect(fake.connect).toHaveBeenCalledTimes(1);
    expect(fake.hasMessageListener()).toBe(true);
    expect(result.current.state.connectionStatus).toBe('connected');

    act(() => {
      fake.emit({
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 1000,
        payload: { session_token: 'tok-9', user_id: 'u-9', username: 'ana' },
      });
      fake.emit({
        event: 'time.sync_request',
        delivery: 'unicast',
        timestamp_ms: 1010,
        room_id: 'global',
        payload: { sync_id: 'sync-9', server_t0_ms: 1010 },
      });
    });

    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({
      event: 'time.sync_client_time',
      session_token: 'tok-9',
      room_id: 'global',
      payload: { sync_id: 'sync-9' },
    });

    unmount();
    expect(fake.disconnect).toHaveBeenCalledTimes(1);
    expect(fake.hasMessageListener()).toBe(false);
  });

  it('integrates GameProvider end-to-end with createMockServer through Berkeley sync and INITIAL_ROLL', () => {
    let clock = 1795980000000;
    const mock = createMockServer({
      now: () => {
        clock += 15;
        return clock;
      },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(GameProvider, { transport: mock, children });

    const { result } = renderHook(() => useGameStore(), { wrapper });

    act(() => {
      result.current.sendEvent('auth.register', {
        username: 'ana',
        password: 'secret-password',
      });
      result.current.sendEvent('auth.login', {
        username: 'ana',
        password: 'secret-password',
      });
    });

    expect(result.current.state.session?.username).toBe('ana');

    act(() => {
      result.current.sendEvent('room.join', {});
      result.current.sendEvent('room.select_color', { color: 'RED' });
      result.current.sendEvent('room.add_bot', { color: 'YELLOW' });
      result.current.sendEvent('room.start_match', {});
    });

    expect(result.current.state.room.status).toBe('INITIAL_ROLL');
    expect(result.current.state.match.tokens).toHaveLength(8);
    expect(typeof result.current.state.clockOffsetMs).toBe('number');
    expect(result.current.state.lastError).toBeNull();
  });

  it('resets initialRolls cleanly when a tie-break round starts', () => {
    let state = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: 100,
        room_id: 'global',
        payload: {
          match_id: 'm-tie',
          started_at_ms: 100,
          phase: 'INITIAL_ROLL',
          turn_order: ['u-1', 'u-2'],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 0, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 1, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 2, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 3, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
          ],
        },
      },
    });

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 110,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          display_name: 'ana',
          dice: [3, 3],
          total: 6,
          tie_break_round: 0,
          pending_participants: ['u-2'],
          winner_participant_id: null,
        },
      },
    });

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 120,
        room_id: 'global',
        payload: {
          participant_id: 'u-2',
          display_name: 'luis',
          dice: [3, 3],
          total: 6,
          tie_break_round: 1,
          pending_participants: ['u-1', 'u-2'],
          winner_participant_id: null,
        },
      },
    });

    expect(state.match.initialRolls).toEqual({});
    expect(state.match.pendingInitialIds).toEqual(['u-1', 'u-2']);

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 130,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          display_name: 'ana',
          dice: [6, 5],
          total: 11,
          tie_break_round: 1,
          pending_participants: ['u-2'],
          winner_participant_id: null,
        },
      },
    });

    expect(Object.keys(state.match.initialRolls)).toEqual(['u-1']);
    expect(state.match.initialRolls['u-1']).toEqual({
      dice: [6, 5],
      total: 11,
      round: 1,
    });
  });

  it('resets finished summary, dice, recommendation, and initial rolls when a second match starts', () => {
    let state = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.finished',
        delivery: 'broadcast',
        timestamp_ms: 200,
        room_id: 'global',
        payload: {
          match_id: 'm-1',
          winner_participant_id: 'u-1',
          winner_name: 'ana',
          winner_color: 'RED',
          finish_reason: 'FOUR_TOKENS_META',
          summary: [
            { participant_id: 'u-1', display_name: 'ana', color: 'RED', is_bot: false, tokens_in_meta: 4, captures_made: 1, final_status: 'WON' },
            { participant_id: 'u-2', display_name: 'luis', color: 'YELLOW', is_bot: false, tokens_in_meta: 2, captures_made: 0, final_status: 'LOST' },
          ],
          room_unlocked: true,
        },
      },
    });

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: 300,
        room_id: 'global',
        payload: {
          match_id: 'm-2',
          started_at_ms: 300,
          phase: 'INITIAL_ROLL',
          turn_order: ['u-1', 'u-2'],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 0, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 1, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 2, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 3, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
          ],
        },
      },
    });

    expect(state.match.matchId).toBe('m-2');
    expect(state.match.finished).toBeNull();
    expect(state.match.activeParticipantId).toBeNull();
    expect(state.match.pendingDice).toBeNull();
    expect(state.match.initialRolls).toEqual({});
    expect(state.recommendation).toBeNull();
    expect(state.notices).toEqual([]);
  });

  it('preserves lastError across unrelated broadcasts and clears it on room update or new sendEvent', () => {
    const withError = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: {
          code: 'NOT_YOUR_TURN',
          message: 'No es tu turno.',
          related_event: 'match.roll_dice',
        },
      },
    });

    const afterTurnBroadcast = gameReducer(withError, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 110,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-2',
          active_color: 'YELLOW',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: null,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'NORMAL',
          notice_text: 'Turno de luis.',
        },
      },
    });
    expect(afterTurnBroadcast.lastError?.code).toBe('NOT_YOUR_TURN');

    const afterRoomUpdate = gameReducer(afterTurnBroadcast, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 120,
        room_id: 'global',
        payload: {
          status: 'WAITING',
          locked: false,
          host_user_id: 'u-1',
          participants: [],
        },
      },
    });
    expect(afterRoomUpdate.lastError).toBeNull();
  });

  it('throws on protected sendEvent without active session and sends nothing', () => {
    const fake = createFakeTransport();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(GameProvider, { transport: fake.transport, children });

    const { result } = renderHook(() => useGameStore(), { wrapper });

    expect(() =>
      act(() => {
        result.current.sendEvent('room.join', {});
      }),
    ).toThrow(/sesión activa/i);
    expect(fake.sent).toHaveLength(0);
  });

  it('ignores time.sync_request without session and resets clockOffsetMs on auth.logged_out', () => {
    const fake = createFakeTransport();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(GameProvider, { transport: fake.transport, children });

    const { result } = renderHook(() => useGameStore(), { wrapper });

    act(() => {
      fake.emit({
        event: 'time.sync_request',
        delivery: 'unicast',
        timestamp_ms: 100,
        room_id: 'global',
        payload: { sync_id: 's-anon', server_t0_ms: 100 },
      });
    });
    expect(fake.sent).toHaveLength(0);

    act(() => {
      fake.emit({
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 110,
        payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
      });
      fake.emit({
        event: 'time.sync_adjustment',
        delivery: 'unicast',
        timestamp_ms: 120,
        room_id: 'global',
        payload: {
          sync_id: 's-1',
          offset_ms: 75,
          synced_epoch_ms: 195,
          rtt_ms: 10,
        },
      });
    });
    expect(result.current.state.clockOffsetMs).toBe(75);

    act(() => {
      fake.emit({
        event: 'auth.logged_out',
        delivery: 'unicast',
        timestamp_ms: 130,
        payload: { username: 'ana' },
      });
    });
    expect(result.current.state.clockOffsetMs).toBe(0);
    expect(result.current.state.session).toBeNull();
  });

  it('preserves session, room, and tokens across connection status transitions', () => {
    let state = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
      },
    });
    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: 110,
        room_id: 'global',
        payload: {
          match_id: 'm-1',
          started_at_ms: 110,
          phase: 'INITIAL_ROLL',
          turn_order: ['u-1', 'u-2'],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 0, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 1, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 2, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
            { participant_id: 'u-2', token_id: 3, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
          ],
        },
      },
    });

    state = gameReducer(state, { type: 'CONNECTION_CHANGED', status: 'error' });
    expect(state.connectionStatus).toBe('error');
    expect(state.session?.username).toBe('ana');
    expect(state.match.tokens).toHaveLength(8);

    state = gameReducer(state, { type: 'CONNECTION_CHANGED', status: 'connected' });
    expect(state.connectionStatus).toBe('connected');
    expect(state.match.tokens).toHaveLength(8);
  });

  it('automatically sends auth.login after auth.registered succeeds and cancels auto-login on error', () => {
    const fake = createFakeTransport();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(GameProvider, { transport: fake.transport, children });

    const { result } = renderHook(() => useGameStore(), { wrapper });

    act(() => {
      result.current.sendEvent('auth.register', {
        username: 'lucia',
        password: 'clave_segura',
      });
    });

    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0].event).toBe('auth.register');

    act(() => {
      fake.emit({
        event: 'auth.registered',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: { user_id: 'u-1', username: 'lucia' },
      });
    });

    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]).toMatchObject({
      event: 'auth.login',
      payload: {
        username: 'lucia',
        password: 'clave_segura',
      },
    });

    act(() => {
      result.current.sendEvent('auth.register', {
        username: 'lucia',
        password: 'otra_clave',
      });
    });

    act(() => {
      fake.emit({
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 200,
        payload: {
          code: 'USERNAME_TAKEN',
          message: 'Ese nombre de usuario ya está en uso.',
          related_event: 'auth.register',
        },
      });
      fake.emit({
        event: 'auth.registered',
        delivery: 'unicast',
        timestamp_ms: 210,
        payload: { user_id: 'u-2', username: 'lucia' },
      });
    });

    expect(fake.sent).toHaveLength(3);
  });

  it('clears active session and room state on UNAUTHENTICATED server error', () => {
    let state = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
      },
    });
    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 110,
        room_id: 'global',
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
          ],
        },
      },
    });

    const expired = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 120,
        payload: {
          code: 'UNAUTHENTICATED',
          message: 'Sesión inválida o expirada.',
          related_event: 'room.select_color',
        },
      },
    });

    expect(expired.session).toBeNull();
    expect(expired.room.participants).toHaveLength(0);
    expect(expired.room.hostUserId).toBeNull();
    expect(expired.lastError?.code).toBe('UNAUTHENTICATED');
  });

  it('clears lastError on stats.response and resets stats on auth.logged_out', () => {
    let state = gameReducer(initialGameState, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: {
          code: 'USER_NOT_FOUND',
          message: 'El jugador consultado no existe.',
          related_event: 'stats.query',
        },
      },
    });
    expect(state.lastError?.code).toBe('USER_NOT_FOUND');

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'stats.response',
        delivery: 'unicast',
        timestamp_ms: 110,
        payload: {
          personal_history: [],
          leaderboard: [],
          target_probability: {
            username: 'ana',
            matches_played: 2,
            matches_won: 1,
            win_probability_pct: 50,
            has_history: true,
          },
        },
      },
    });
    expect(state.lastError).toBeNull();
    expect(state.stats?.target_probability.win_probability_pct).toBe(50);

    state = gameReducer(state, {
      type: 'SERVER_EVENT',
      envelope: {
        event: 'auth.logged_out',
        delivery: 'unicast',
        timestamp_ms: 120,
        payload: { username: 'ana' },
      },
    });
    expect(state.stats).toBeNull();
  });
});
