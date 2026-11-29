import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import eventsSchema from '../../specs/001-parques-distribuido/contracts/events.schema.json';
import {
  buildClientEnvelope,
  type DieValue,
  type ServerToClientEnvelope,
} from '../src/contracts/events';
import { createMockServer } from '../src/services/mockServer';

const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(eventsSchema);

const validateServerEnvelope = ajv.compile({
  $ref: `${eventsSchema.$id}#/$defs/ServerToClientEnvelope`,
});

function createTestHarness(diceSequence: Array<[DieValue, DieValue]> = []) {
  let timeMs = 1795980000000;
  let rollIndex = 0;

  const server = createMockServer({
    now: () => {
      timeMs += 25;
      return timeMs;
    },
    rollDice: () => {
      const next = diceSequence[rollIndex];
      rollIndex += 1;
      return next ?? [4, 2];
    },
  });

  const messages: ServerToClientEnvelope[] = [];
  server.subscribe((msg) => {
    const valid = validateServerEnvelope(msg);
    expect(
      valid,
      `Invalid mockServer envelope for ${msg.event}: ${JSON.stringify(validateServerEnvelope.errors)}`,
    ).toBe(true);
    messages.push(msg);
  });

  server.connect();

  return { server, messages };
}

describe('services/mockServer (T016)', () => {
  it('handles auth register, login, logout and rejects duplicate or invalid credentials', () => {
    const { server, messages } = createTestHarness();

    server.send(
      buildClientEnvelope('auth.register', {
        username: 'Ana',
        password: 'secret-password',
      }, { requestId: 'r-1' }),
    );
    server.send(
      buildClientEnvelope('auth.register', {
        username: 'ana',
        password: 'secret-password',
      }, { requestId: 'r-2' }),
    );
    server.send(
      buildClientEnvelope('auth.login', {
        username: 'ana',
        password: 'wrong-password',
      }, { requestId: 'r-3' }),
    );
    server.send(
      buildClientEnvelope('auth.login', {
        username: 'ana',
        password: 'secret-password',
      }, { requestId: 'r-4' }),
    );

    const authSuccess = messages.find((m) => m.event === 'auth.authenticated');
    expect(authSuccess?.delivery).toBe('unicast');
    if (authSuccess?.event !== 'auth.authenticated') {
      throw new Error('Expected auth.authenticated');
    }

    const token = authSuccess.payload.session_token;

    server.send(
      buildClientEnvelope('room.join', {}, { sessionToken: 'bad-token', requestId: 'r-5' }),
    );
    server.send(
      buildClientEnvelope('auth.logout', {}, { sessionToken: token, requestId: 'r-6' }),
    );

    const errorCodes = messages
      .filter((m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
        m.event === 'server.error',
      )
      .map((m) => m.payload.code);

    expect(errorCodes).toEqual([
      'USERNAME_TAKEN',
      'INVALID_CREDENTIALS',
      'UNAUTHENTICATED',
    ]);
    expect(messages.some((m) => m.event === 'auth.logged_out')).toBe(true);
  });

  it('manages global room, unique colors, host permissions, and bots', () => {
    const { server, messages } = createTestHarness();

    server.send(
      buildClientEnvelope('auth.register', { username: 'ana', password: 'secret-password' }),
    );
    server.send(
      buildClientEnvelope('auth.login', { username: 'ana', password: 'secret-password' }),
    );
    server.send(
      buildClientEnvelope('auth.register', { username: 'luis', password: 'secret-password' }),
    );
    server.send(
      buildClientEnvelope('auth.login', { username: 'luis', password: 'secret-password' }),
    );

    const auths = messages.filter(
      (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
        m.event === 'auth.authenticated',
    );
    const tokenAna = auths[0].payload.session_token;
    const tokenLuis = auths[1].payload.session_token;

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.add_bot', { color: 'YELLOW' }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.add_bot', { color: 'YELLOW' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.add_bot', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.add_bot', {}, { sessionToken: tokenAna }));

    const errors = messages
      .filter((m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
        m.event === 'server.error',
      )
      .map((m) => m.payload.code);

    expect(errors).toEqual([
      'COLOR_TAKEN',
      'FORBIDDEN_NOT_HOST',
      'ROOM_FULL',
    ]);

    const lastRoom = [...messages]
      .reverse()
      .find((m): m is Extract<ServerToClientEnvelope, { event: 'room.state_updated' }> =>
        m.event === 'room.state_updated',
      );
    expect(lastRoom?.delivery).toBe('broadcast');
    expect(lastRoom?.payload.participants).toHaveLength(4);

    const bot = lastRoom?.payload.participants.find((p) => p.is_bot);
    expect(bot).toBeDefined();
    if (!bot) {
      throw new Error('Expected bot participant');
    }

    server.send(
      buildClientEnvelope(
        'room.remove_bot',
        { participant_id: bot.participant_id },
        { sessionToken: tokenAna },
      ),
    );
    server.send(buildClientEnvelope('room.leave', {}, { sessionToken: tokenLuis }));

    const afterLeave = [...messages]
      .reverse()
      .find((m): m is Extract<ServerToClientEnvelope, { event: 'room.state_updated' }> =>
        m.event === 'room.state_updated',
      );
    expect(afterLeave?.payload.participants).toHaveLength(2);
  });

  it('validates start preconditions and runs Berkeley sync before match.started', () => {
    const { server, messages } = createTestHarness();

    server.send(
      buildClientEnvelope('auth.register', { username: 'ana', password: 'secret-password' }),
    );
    server.send(
      buildClientEnvelope('auth.login', { username: 'ana', password: 'secret-password' }),
    );

    const auth = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
        m.event === 'auth.authenticated',
    );
    if (!auth) {
      throw new Error('Expected auth');
    }
    const token = auth.payload.session_token;

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('room.add_bot', { color: 'YELLOW' }, { sessionToken: token }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: token }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: token }));

    const errors = messages
      .filter((m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
        m.event === 'server.error',
      )
      .map((m) => m.payload.code);
    expect(errors).toEqual(['NOT_ENOUGH_PLAYERS', 'COLOR_REQUIRED']);

    const syncRequest = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    );
    expect(syncRequest?.delivery).toBe('unicast');
    if (!syncRequest) {
      throw new Error('Expected time.sync_request');
    }

    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncRequest.payload.sync_id, client_time_ms: syncRequest.payload.server_t0_ms + 12 },
        { sessionToken: token },
      ),
    );

    expect(messages.some((m) => m.event === 'time.sync_adjustment')).toBe(true);
    const started = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.started' }> =>
        m.event === 'match.started',
    );
    expect(started?.delivery).toBe('broadcast');
    expect(started?.payload.phase).toBe('INITIAL_ROLL');
    expect(started?.payload.tokens_snapshot).toHaveLength(8);
  });

  it('handles initial roll tie-break, turn assignment, jail exit, dice roll, and private recommendation', () => {
    const { server, messages } = createTestHarness([
      [3, 3],
      [3, 3],
      [6, 5],
      [2, 1],
      [5, 5],
      [4, 2],
    ]);

    server.send(
      buildClientEnvelope('auth.register', { username: 'ana', password: 'secret-password' }),
    );
    server.send(
      buildClientEnvelope('auth.login', { username: 'ana', password: 'secret-password' }),
    );
    const auth = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
        m.event === 'auth.authenticated',
    );
    if (!auth) {
      throw new Error('Expected auth');
    }
    const token = auth.payload.session_token;

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: token }));
    server.send(buildClientEnvelope('room.add_bot', { color: 'YELLOW' }, { sessionToken: token }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: token }));

    const syncRequest = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    );
    if (!syncRequest) {
      throw new Error('Expected syncRequest');
    }
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncRequest.payload.sync_id, client_time_ms: syncRequest.payload.server_t0_ms },
        { sessionToken: token },
      ),
    );

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: token }));

    const invalidPhase = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
        m.event === 'server.error',
    );
    expect(invalidPhase?.payload.code).toBe('INVALID_PHASE');

    const initialRolls = messages.filter((m) => m.event === 'match.initial_roll_result');
    expect(initialRolls.length).toBeGreaterThanOrEqual(4);

    const turnChanged = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.turn_changed' }> =>
        m.event === 'match.turn_changed',
    );
    expect(turnChanged?.payload.active_color).toBe('RED');
    expect(turnChanged?.payload.reason).toBe('INITIAL_WINNER');

    const diceRolls = messages.filter(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(diceRolls).toHaveLength(2);
    expect(diceRolls[0].payload.dice).toEqual([5, 5]);
    expect(diceRolls[0].payload.is_pair).toBe(true);
    expect(diceRolls[1].payload.dice).toEqual([4, 2]);
    expect(diceRolls[1].payload.turn_phase).toBe('WAIT_ACTION');

    const jailExitUpdate = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
        m.event === 'match.board_updated',
    );
    expect(jailExitUpdate?.payload.action_kind).toBe('JAIL_EXIT_ALL');
    expect(jailExitUpdate?.payload.moved_tokens).toHaveLength(4);

    const recommendation = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.move_recommendation' }> =>
        m.event === 'match.move_recommendation',
    );
    expect(recommendation?.delivery).toBe('unicast');
    expect(recommendation?.payload.action_kind).toBe('MOVE_SUM');
    expect(recommendation?.payload.justification.length).toBeGreaterThan(0);
  });

  it('returns unicast stats with zero-history safe defaults and USER_NOT_FOUND error', () => {
    const { server, messages } = createTestHarness();

    server.send(
      buildClientEnvelope('auth.register', { username: 'ana', password: 'secret-password' }),
    );
    server.send(
      buildClientEnvelope('auth.login', { username: 'ana', password: 'secret-password' }),
    );
    const auth = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
        m.event === 'auth.authenticated',
    );
    if (!auth) {
      throw new Error('Expected auth');
    }
    const token = auth.payload.session_token;

    server.send(buildClientEnvelope('stats.query', {}, { sessionToken: token }));
    server.send(
      buildClientEnvelope('stats.query', { target_username: 'inexistente' }, { sessionToken: token }),
    );

    const stats = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'stats.response' }> =>
        m.event === 'stats.response',
    );
    expect(stats?.delivery).toBe('unicast');
    expect(stats?.payload.target_probability).toEqual({
      username: 'ana',
      matches_played: 0,
      matches_won: 0,
      win_probability_pct: 0,
      has_history: false,
    });

    const notFound = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
        m.event === 'server.error',
    );
    expect(notFound?.payload.code).toBe('USER_NOT_FOUND');
  });
});
