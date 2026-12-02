import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import eventsSchema from '../../specs/001-parques-distribuido/contracts/events.schema.json';
import {
  buildClientEnvelope,
  type DieValue,
  type ServerToClientEnvelope,
} from '../src/contracts/events';
import { createMockEngine } from '../src/services/mockServer';

const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(eventsSchema);

const validateServerEnvelope = ajv.compile({
  $ref: `${eventsSchema.$id}#/$defs/ServerToClientEnvelope`,
});

function createTestHarness(diceSequence: Array<[DieValue, DieValue]> = []) {
  let timeMs = 1795980000000;
  let rollIndex = 0;

  const server = createMockEngine({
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
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: token },
      ),
    );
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

    const recommendations = messages.filter(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.move_recommendation' }> =>
        m.event === 'match.move_recommendation',
    );
    expect(recommendations.length).toBeGreaterThanOrEqual(2);
    expect(recommendations[0]?.payload.action_kind).toBe('JAIL_EXIT_ALL');
    const lastRecommendation = recommendations[recommendations.length - 1];
    expect(lastRecommendation?.delivery).toBe('unicast');
    expect(lastRecommendation?.payload.action_kind).toBe('MOVE_SUM');
    expect(lastRecommendation?.payload.justification.length).toBeGreaterThan(0);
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

  it('reassigns host on room.leave and blocks late joins with ROOM_LOCKED', () => {
    const { server, messages } = createTestHarness();

    const registerLogin = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated' && m.payload.username === username,
        );
      if (!auth) {
        throw new Error(`Expected auth for ${username}`);
      }
      return auth.payload;
    };

    const ana = registerLogin('ana');
    const luis = registerLogin('luis');
    const sofia = registerLogin('sofia');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: ana.session_token }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: luis.session_token }));
    server.send(buildClientEnvelope('room.leave', {}, { sessionToken: ana.session_token }));

    const afterHostLeave = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'room.state_updated' }> =>
          m.event === 'room.state_updated',
      );
    expect(afterHostLeave?.payload.host_user_id).toBe(luis.user_id);

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: ana.session_token }));
    server.send(
      buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: ana.session_token }),
    );
    server.send(
      buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: luis.session_token }),
    );
    server.send(
      buildClientEnvelope('room.start_match', {}, { sessionToken: luis.session_token }),
    );
    server.send(
      buildClientEnvelope('room.join', {}, { sessionToken: sofia.session_token }),
    );

    const lastError = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
          m.event === 'server.error',
      );
    expect(lastError?.payload.code).toBe('ROOM_LOCKED');
  });

  it('passes turn after 3 failed jail exit attempts', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [1, 2],
      [3, 4],
      [5, 6],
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

    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    );
    if (!syncReq) {
      throw new Error('Expected syncReq');
    }
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms },
        { sessionToken: token },
      ),
    );
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: token }));
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: token }));

    const rolls = messages.filter(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(rolls.map((r) => r.payload.jail_attempts_left)).toEqual([2, 1, 0]);

    const lastTurn = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'match.turn_changed' }> =>
          m.event === 'match.turn_changed',
      );
    expect(lastTurn?.payload.reason).toBe('NO_LEGAL_MOVES');
    expect(lastTurn?.payload.active_color).toBe('YELLOW');
  });

  it('rejects out-of-turn actions with NOT_YOUR_TURN and duplicate roll with INVALID_PHASE', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [5, 5],
      [4, 2],
    ]);

    const loginUser = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated' && m.payload.username === username,
        );
      if (!auth) {
        throw new Error(`Expected auth for ${username}`);
      }
      return auth.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));

    const syncRequests = messages.filter(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    );
    const syncId = syncRequests[0].payload.sync_id;
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncId, client_time_ms: syncRequests[0].payload.server_t0_ms },
        { sessionToken: tokenAna },
      ),
    );
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncId, client_time_ms: syncRequests[0].payload.server_t0_ms },
        { sessionToken: tokenLuis },
      ),
    );

    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: tokenAna },
      ),
    );
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));

    const errors = messages
      .filter(
        (m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
          m.event === 'server.error',
      )
      .map((m) => m.payload.code);
    expect(errors).toEqual(['NOT_YOUR_TURN', 'INVALID_PHASE']);
  });

  it('keeps board state atomic when a split move contains a duplicate token or illegal second step', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [5, 5],
      [4, 2],
    ]);

    const loginUser = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated' && m.payload.username === username,
        );
      if (!auth) {
        throw new Error(`Expected auth for ${username}`);
      }
      return auth.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));

    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    );
    if (!syncReq) {
      throw new Error('Expected syncReq');
    }
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms },
        { sessionToken: tokenAna },
      ),
    );
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms },
        { sessionToken: tokenLuis },
      ),
    );
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: tokenAna },
      ),
    );
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));

    server.send(
      buildClientEnvelope(
        'match.move_token',
        {
          moves: [
            { token_id: 0, to_node_id: 'TRACK_04' },
            { token_id: 0, to_node_id: 'TRACK_06' },
          ],
        },
        { sessionToken: tokenAna },
      ),
    );
    server.send(
      buildClientEnvelope(
        'match.move_token',
        {
          moves: [
            { token_id: 0, to_node_id: 'TRACK_04' },
            { token_id: 1, to_node_id: 'TRACK_10' },
          ],
        },
        { sessionToken: tokenAna },
      ),
    );
    server.send(
      buildClientEnvelope(
        'match.move_token',
        {
          moves: [
            { token_id: 0, to_node_id: 'TRACK_04' },
            { token_id: 1, to_node_id: 'TRACK_02' },
          ],
        },
        { sessionToken: tokenAna },
      ),
    );

    const errors = messages
      .filter(
        (m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
          m.event === 'server.error',
      )
      .map((m) => m.payload.code);
    expect(errors).toEqual(['ILLEGAL_MOVE', 'ILLEGAL_MOVE']);

    const lastBoard = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
          m.event === 'match.board_updated',
      );
    expect(lastBoard?.payload.action_kind).toBe('MOVE_SPLIT');
    expect(lastBoard?.payload.moved_tokens.map((t) => [t.token_id, t.to_node_id])).toEqual([
      [0, 'TRACK_04'],
      [1, 'TRACK_02'],
    ]);
  });

  it('handles match.jail_choice EXIT_ONE_AND_MOVE when 1 token is in jail', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [5, 5],
      [6, 6],
      [6, 5],
      [5, 5],
      [4, 2],
      [3, 3],
    ]);

    const loginUser = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated' && m.payload.username === username,
        );
      if (!auth) {
        throw new Error(`Expected auth for ${username}`);
      }
      return auth.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));

    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    );
    if (!syncReq) {
      throw new Error('Expected syncReq');
    }
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms },
        { sessionToken: tokenAna },
      ),
    );
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms },
        { sessionToken: tokenLuis },
      ),
    );
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: tokenAna },
      ),
    );
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_12' }] },
        { sessionToken: tokenAna },
      ),
    );
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_23' }] },
        { sessionToken: tokenAna },
      ),
    );

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenLuis }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: tokenLuis },
      ),
    );
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenLuis }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_23' }] },
        { sessionToken: tokenLuis },
      ),
    );

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        {
          choice: 'EXIT_ONE_AND_MOVE',
          move: { token_id: 1, to_node_id: 'TRACK_03' },
        },
        { sessionToken: tokenAna },
      ),
    );

    const lastBoard = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
          m.event === 'match.board_updated',
      );
    expect(lastBoard?.payload.action_kind).toBe('JAIL_EXIT_ONE_AND_MOVE');
    expect(lastBoard?.payload.moved_tokens.map((m) => [m.token_id, m.to_node_id])).toEqual([
      [0, 'TRACK_00'],
      [1, 'TRACK_03'],
    ]);
  });

  it('captures rival tokens only on ordinary cells and keeps SALIDA immune for regular moves', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [5, 5],
      [6, 6],
      [3, 1],
      [5, 5],
      [4, 2],
      [5, 2],
    ]);

    const loginUser = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated' && m.payload.username === username,
        );
      if (!auth) {
        throw new Error(`Expected auth for ${username}`);
      }
      return auth.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));

    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    );
    if (!syncReq) {
      throw new Error('Expected syncReq');
    }
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms },
        { sessionToken: tokenAna },
      ),
    );
    server.send(
      buildClientEnvelope(
        'time.sync_client_time',
        { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms },
        { sessionToken: tokenLuis },
      ),
    );
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: tokenAna },
      ),
    );
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_12' }] },
        { sessionToken: tokenAna },
      ),
    );
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_16' }] },
        { sessionToken: tokenAna },
      ),
    );

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenLuis }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: tokenLuis },
      ),
    );
    const luisJailExit = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
          m.event === 'match.board_updated',
      );
    expect(luisJailExit?.payload.captures).toEqual([]);

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenLuis }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_23' }] },
        { sessionToken: tokenLuis },
      ),
    );

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_23' }] },
        { sessionToken: tokenAna },
      ),
    );

    const captureBoard = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
          m.event === 'match.board_updated',
      );
    expect(captureBoard?.payload.captures).toHaveLength(1);
    expect(captureBoard?.payload.captures[0]).toMatchObject({
      victim_token_id: 0,
      victim_color: 'YELLOW',
      sent_from_node_id: 'TRACK_23',
      sent_to_node_id: 'JAIL_YELLOW',
    });
  });

  it('recommends MOVE_SPLIT on [5, 2] when splitting reaches safe cells across two tokens', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [5, 2],
    ]);

    const loginUser = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated' && m.payload.username === username,
        );
      return auth!.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    )!;
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    const snap = server.getSnapshot();
    snap.room.participants[0].tokens[0] = { tokenId: 0, color: 'RED', nodeId: 'TRACK_02', stepsFromSalida: 2 };
    snap.room.participants[0].tokens[1] = { tokenId: 1, color: 'RED', nodeId: 'TRACK_10', stepsFromSalida: 10 };
    server.restoreSnapshot(snap);

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    const rec = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'match.move_recommendation' }> =>
          m.event === 'match.move_recommendation',
      );
    expect(rec?.payload.action_kind).toBe('MOVE_SPLIT');
    expect(rec?.payload.suggested_moves.map((s) => [s.token_id, s.steps, s.to_node_id])).toEqual([
      [0, 5, 'TRACK_07'],
      [1, 2, 'TRACK_12'],
    ]);
  });

  it('gives 3 jail attempts when 3 tokens are in META and 1 in JAIL', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [3, 2],
      [4, 1],
      [5, 2],
    ]);

    const loginUser = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated',
        );
      return auth!.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    )!;
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    // 3 tokens in META, 1 token in JAIL
    const snap = server.getSnapshot();
    snap.room.participants[0].tokens[0] = { tokenId: 0, color: 'RED', nodeId: 'META', stepsFromSalida: 71 };
    snap.room.participants[0].tokens[1] = { tokenId: 1, color: 'RED', nodeId: 'META', stepsFromSalida: 71 };
    snap.room.participants[0].tokens[2] = { tokenId: 2, color: 'RED', nodeId: 'META', stepsFromSalida: 71 };
    snap.room.participants[0].tokens[3] = { tokenId: 3, color: 'RED', nodeId: 'JAIL_RED', stepsFromSalida: -1 };
    server.restoreSnapshot(snap);

    // Roll 1: [3, 2] -> 2 attempts left
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    // Roll 2: [4, 1] -> 1 attempt left
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    // Roll 3: [5, 2] -> 0 attempts left, turn advances
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));

    const rolls = messages.filter(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled' && m.payload.participant_id === snap.room.participants[0].participantId,
    );
    expect(rolls.map((r) => r.payload.jail_attempts_left)).toEqual([2, 1, 0]);

    const lastTurn = [...messages]
      .reverse()
      .find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'match.turn_changed' }> =>
          m.event === 'match.turn_changed',
      );
    expect(lastTurn?.payload.reason).toBe('NO_LEGAL_MOVES');
    expect(lastTurn?.payload.active_color).toBe('YELLOW');
  });

  it('resets consecutive pairs to 0 and retains turn after crowning on 3 pairs, allowing another crown on next 3 pairs', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      // Ana 3 pairs
      [4, 4],
      [5, 5],
      [6, 6],
      // Ana next 3 pairs
      [2, 2],
      [3, 3],
      [1, 1],
    ]);

    const loginUser = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated',
        );
      return auth!.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    )!;
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    // Put tokens on board
    const snap = server.getSnapshot();
    snap.room.participants[0].tokens[0] = { tokenId: 0, color: 'RED', nodeId: 'TRACK_00', stepsFromSalida: 0 };
    snap.room.participants[0].tokens[1] = { tokenId: 1, color: 'RED', nodeId: 'TRACK_01', stepsFromSalida: 1 };
    snap.room.participants[0].tokens[2] = { tokenId: 2, color: 'RED', nodeId: 'TRACK_02', stepsFromSalida: 2 };
    snap.room.participants[0].tokens[3] = { tokenId: 3, color: 'RED', nodeId: 'TRACK_03', stepsFromSalida: 3 };
    server.restoreSnapshot(snap);

    // Pair 1
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.move_token', { moves: [{ token_id: 0, to_node_id: 'TRACK_08' }] }, { sessionToken: tokenAna }));

    // Pair 2
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.move_token', { moves: [{ token_id: 1, to_node_id: 'TRACK_11' }] }, { sessionToken: tokenAna }));

    // Pair 3 -> WAIT_CROWN_CHOICE
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    const crownPrompt = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(crownPrompt?.payload.turn_phase).toBe('WAIT_CROWN_CHOICE');

    // Crown token 0
    server.send(buildClientEnvelope('match.crown_token', { token_id: 0 }, { sessionToken: tokenAna }));

    // Verify Ana retains turn with 0 consecutive pairs
    const turnAfterCrown = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.turn_changed' }> =>
        m.event === 'match.turn_changed',
    );
    expect(turnAfterCrown?.payload.active_participant_id).toBe(snap.room.participants[0].participantId);
    expect(turnAfterCrown?.payload.consecutive_pairs).toBe(0);
    expect(turnAfterCrown?.payload.reason).toBe('PAIRS_RETAIN');

    // Ana rolls pair 4 (1st pair of new cycle)
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.move_token', { moves: [{ token_id: 1, to_node_id: 'TRACK_15' }] }, { sessionToken: tokenAna }));

    // Ana rolls pair 5 (2nd pair of new cycle)
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.move_token', { moves: [{ token_id: 2, to_node_id: 'TRACK_08' }] }, { sessionToken: tokenAna }));

    // Ana rolls pair 6 (3rd pair of new cycle -> 6 pairs total) -> triggers WAIT_CROWN_CHOICE again!
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    const crownPrompt2 = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(crownPrompt2?.payload.turn_phase).toBe('WAIT_CROWN_CHOICE');

    // Ana crowns token 1 as well!
    server.send(buildClientEnvelope('match.crown_token', { token_id: 1 }, { sessionToken: tokenAna }));
    const finalTokens = server.getSnapshot().room.participants[0].tokens;
    expect(finalTokens[0].nodeId).toBe('META');
    expect(finalTokens[1].nodeId).toBe('META');
  });

  it('captures single and multiple rival tokens on owner salida upon exiting jail, but normal moves cannot capture on salida', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [5, 5],
      [4, 4],
      [3, 2],
    ]);

    const loginUser = (username: string) => {
      server.send(
        buildClientEnvelope('auth.register', { username, password: 'secret-password' }),
      );
      server.send(
        buildClientEnvelope('auth.login', { username, password: 'secret-password' }),
      );
      const auth = [...messages]
        .reverse()
        .find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated' && m.payload.username === username,
        );
      return auth!.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    )!;
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    // 1) Test MULTIPLE rival tokens on owner's salida:
    // Luis puts 2 tokens on TRACK_00 (Ana's Salida). Ana has all 4 in JAIL_RED.
    const snap = server.getSnapshot();
    snap.room.participants[1].tokens[0] = { tokenId: 0, color: 'YELLOW', nodeId: 'TRACK_00', stepsFromSalida: 51 };
    snap.room.participants[1].tokens[1] = { tokenId: 1, color: 'YELLOW', nodeId: 'TRACK_00', stepsFromSalida: 51 };
    server.restoreSnapshot(snap);

    // Ana rolls [5, 5] and exits jail with EXIT_ALL
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: tokenAna },
      ),
    );

    const jailCaptureEvent = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
        m.event === 'match.board_updated',
    );
    expect(jailCaptureEvent?.payload.action_kind).toBe('JAIL_EXIT_ALL');
    expect(jailCaptureEvent?.payload.captures).toHaveLength(2);
    expect(jailCaptureEvent?.payload.captures.every((c) => c.sent_to_node_id === 'JAIL_YELLOW')).toBe(true);

    const snapAfterJail = server.getSnapshot();
    expect(snapAfterJail.room.participants[1].tokens[0].nodeId).toBe('JAIL_YELLOW');
    expect(snapAfterJail.room.participants[1].tokens[1].nodeId).toBe('JAIL_YELLOW');
    expect(snapAfterJail.room.participants[0].capturesMade).toBe(2);

    // 2) Test EXIT_ONE_AND_MOVE capturing rival token on salida:
    // Place 1 Luis token at TRACK_00 again.
    // Ana has 1 token in jail (token 3) and 1 token at TRACK_01 (token 1).
    const snap2 = server.getSnapshot();
    snap2.room.participants[1].tokens[0] = { tokenId: 0, color: 'YELLOW', nodeId: 'TRACK_00', stepsFromSalida: 51 };
    snap2.room.participants[0].tokens[1] = { tokenId: 1, color: 'RED', nodeId: 'TRACK_01', stepsFromSalida: 1 };
    snap2.room.participants[0].tokens[3] = { tokenId: 3, color: 'RED', nodeId: 'JAIL_RED', stepsFromSalida: -1 };
    server.restoreSnapshot(snap2);

    // Ana rolls [4, 4] and uses EXIT_ONE_AND_MOVE
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        {
          choice: 'EXIT_ONE_AND_MOVE',
          move: { token_id: 1, to_node_id: 'TRACK_05' },
        },
        { sessionToken: tokenAna },
      ),
    );

    const exitOneEvent = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
        m.event === 'match.board_updated',
    );
    expect(exitOneEvent?.payload.action_kind).toBe('JAIL_EXIT_ONE_AND_MOVE');
    expect(exitOneEvent?.payload.captures).toHaveLength(1);
    expect(exitOneEvent?.payload.captures[0]).toMatchObject({
      victim_color: 'YELLOW',
      victim_token_id: 0,
      sent_from_node_id: 'TRACK_00',
      sent_to_node_id: 'JAIL_YELLOW',
    });

    // 3) Test that NORMAL track advance landing on SALIDA does NOT capture:
    // Luis places a token on TRACK_07 (Safe cell) and Ana on TRACK_05.
    // Ana rolls [3, 2] = 5 steps and moves from TRACK_05 to TRACK_10.
    // Now let's test landing on TRACK_17 (Luis's Salida) via normal advance:
    const snap3 = server.getSnapshot();
    snap3.room.participants[1].tokens[2] = { tokenId: 2, color: 'YELLOW', nodeId: 'TRACK_17', stepsFromSalida: 0 };
    snap3.room.participants[0].tokens[1] = { tokenId: 1, color: 'RED', nodeId: 'TRACK_12', stepsFromSalida: 12 };
    server.restoreSnapshot(snap3);

    // Ana rolls [3, 2] = 5 steps, lands on TRACK_17 where Luis already is
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 1, to_node_id: 'TRACK_17' }] },
        { sessionToken: tokenAna },
      ),
    );

    const normalMoveEvent = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
        m.event === 'match.board_updated',
    );
    expect(normalMoveEvent?.payload.captures).toEqual([]);
    const snapFinal = server.getSnapshot();
    expect(snapFinal.room.participants[1].tokens[2].nodeId).toBe('TRACK_17');
    expect(snapFinal.room.participants[0].tokens[1].nodeId).toBe('TRACK_17');
  });

  it('rolls single die in final stretch when 3 tokens are in META and last token is <= 6 steps away, winning on exact count', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [4, 1], // Single die roll takes 4!
    ]);

    const loginUser = (username: string) => {
      server.send(buildClientEnvelope('auth.register', { username, password: 'secret-password' }));
      server.send(buildClientEnvelope('auth.login', { username, password: 'secret-password' }));
      const auth = [...messages].reverse().find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
          m.event === 'auth.authenticated' && m.payload.username === username,
      );
      return auth!.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    )!;
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    // Setup: 3 tokens in META, token 3 at HOME_RED_3 (67, 4 casillas to META)
    const snap = server.getSnapshot();
    snap.room.participants[0].tokens[0] = { tokenId: 0, color: 'RED', nodeId: 'META', stepsFromSalida: 71 };
    snap.room.participants[0].tokens[1] = { tokenId: 1, color: 'RED', nodeId: 'META', stepsFromSalida: 71 };
    snap.room.participants[0].tokens[2] = { tokenId: 2, color: 'RED', nodeId: 'META', stepsFromSalida: 71 };
    snap.room.participants[0].tokens[3] = { tokenId: 3, color: 'RED', nodeId: 'HOME_RED_3', stepsFromSalida: 67 };
    server.restoreSnapshot(snap);

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));

    const diceEvent = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(diceEvent?.payload.dice).toEqual([4]); // Exactly 1 die!
    expect(diceEvent?.payload.is_pair).toBe(false);

    // Moving 4 steps reaches META and wins the match
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 3, to_node_id: 'META' }] },
        { sessionToken: tokenAna },
      ),
    );

    const finishEvent = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.finished' }> =>
        m.event === 'match.finished',
    );
    expect(finishEvent).not.toBeUndefined();
    expect(finishEvent?.payload.winner_name).toBe('ana');
    expect(finishEvent?.payload.finish_reason).toBe('FOUR_TOKENS_META');
  });

  it('enforces moving both dice when legal and only allows single die when sum overshoots META', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [3, 5],
      [2, 5],
    ]);

    const loginUser = (username: string) => {
      server.send(buildClientEnvelope('auth.register', { username, password: 'secret-password' }));
      server.send(buildClientEnvelope('auth.login', { username, password: 'secret-password' }));
      const auth = [...messages].reverse().find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
          m.event === 'auth.authenticated' && m.payload.username === username,
      );
      return auth!.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    )!;
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    // Setup: exactly 1 token on board at TRACK_00, other 3 in jail
    const snap = server.getSnapshot();
    snap.room.participants[0].tokens[0] = { tokenId: 0, color: 'RED', nodeId: 'TRACK_00', stepsFromSalida: 0 };
    server.restoreSnapshot(snap);

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));

    // 1) Attempt to move only 1 die (+3) when sum (+8) is legal: rejected!
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_03' }] },
        { sessionToken: tokenAna },
      ),
    );
    const errorEvent = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
        m.event === 'server.error',
    );
    expect(errorEvent?.payload.code).toBe('ILLEGAL_MOVE');
    expect(errorEvent?.payload.message).toContain('forzado a mover ambos dados');

    // 2) Moving sum (+8) is accepted
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'TRACK_08' }] },
        { sessionToken: tokenAna },
      ),
    );
    const boardEvent = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
        m.event === 'match.board_updated',
    );
    expect(boardEvent?.payload.moved_tokens[0].to_node_id).toBe('TRACK_08');

    // 3) Setup: Token at HOME_RED_5 (69 steps), roll is [2, 5] = 7 (overshoots META at 71).
    // Single die 2 reaches META (69+2 = 71).
    const snap2 = server.getSnapshot();
    snap2.room.participants[0].tokens[0] = { tokenId: 0, color: 'RED', nodeId: 'HOME_RED_5', stepsFromSalida: 69 };
    snap2.room.activeTurnIndex = 0;
    snap2.room.turnPhase = 'WAIT_ROLL';
    server.restoreSnapshot(snap2);

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    // Moving single die 2 to META succeeds by the Exceso a META exception
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'META' }] },
        { sessionToken: tokenAna },
      ),
    );
    const overshootMove = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
        m.event === 'match.board_updated',
    );
    expect(overshootMove?.payload.moved_tokens[0].to_node_id).toBe('META');
  });

  it('accepts MOVE_SINGLE near META with two onboard tokens only when no MOVE_SPLIT is possible', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [3, 5],
      [3, 5],
    ]);

    const loginUser = (username: string) => {
      server.send(buildClientEnvelope('auth.register', { username, password: 'secret-password' }));
      server.send(buildClientEnvelope('auth.login', { username, password: 'secret-password' }));
      const auth = [...messages].reverse().find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
          m.event === 'auth.authenticated' && m.payload.username === username,
      );
      return auth!.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    )!;
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    // 1) Token 0 at HOME_RED_4 (3 to META) and Token 1 at HOME_RED_3 (4 to META); roll [3, 5]
    // Neither MOVE_SUM nor MOVE_SPLIT fits, so single die (+3) must succeed
    const snap = server.getSnapshot();
    snap.room.participants[0].tokens = [
      { tokenId: 0, color: 'RED', nodeId: 'HOME_RED_4', stepsFromSalida: 68 },
      { tokenId: 1, color: 'RED', nodeId: 'HOME_RED_3', stepsFromSalida: 67 },
      { tokenId: 2, color: 'RED', nodeId: 'META', stepsFromSalida: 71 },
      { tokenId: 3, color: 'RED', nodeId: 'META', stepsFromSalida: 71 },
    ];
    server.restoreSnapshot(snap);

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'META' }] },
        { sessionToken: tokenAna },
      ),
    );
    const singleMove = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.board_updated' }> =>
        m.event === 'match.board_updated',
    );
    expect(singleMove?.payload.action_kind).toBe('MOVE_SINGLE');
    expect(singleMove?.payload.moved_tokens[0].to_node_id).toBe('META');

    // 2) Token 0 at HOME_RED_4 (3 to META) and Token 1 at HOME_RED_1 (6 to META); roll [3, 5]
    // MOVE_SPLIT (token 0 +3, token 1 +5) IS possible, so single move must be rejected
    const snap2 = server.getSnapshot();
    snap2.room.participants[0].tokens = [
      { tokenId: 0, color: 'RED', nodeId: 'HOME_RED_4', stepsFromSalida: 68 },
      { tokenId: 1, color: 'RED', nodeId: 'HOME_RED_1', stepsFromSalida: 65 },
      { tokenId: 2, color: 'RED', nodeId: 'META', stepsFromSalida: 71 },
      { tokenId: 3, color: 'RED', nodeId: 'META', stepsFromSalida: 71 },
    ];
    snap2.room.activeTurnIndex = 0;
    snap2.room.turnPhase = 'WAIT_ROLL';
    server.restoreSnapshot(snap2);

    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    server.send(
      buildClientEnvelope(
        'match.move_token',
        { moves: [{ token_id: 0, to_node_id: 'META' }] },
        { sessionToken: tokenAna },
      ),
    );
    const errorEvent = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'server.error' }> =>
        m.event === 'server.error',
    );
    expect(errorEvent?.payload.code).toBe('ILLEGAL_MOVE');
  });

  it('does not count the first pair used to exit jail towards consecutive pairs to crown', () => {
    const { server, messages } = createTestHarness([
      [6, 5],
      [2, 1],
      [5, 5], // First pair to exit jail (should have consecutive_pairs: 0)
      [4, 4], // First pair on board (consecutive_pairs: 1)
      [3, 3], // Second pair on board (consecutive_pairs: 2)
      [2, 2], // Third pair on board (consecutive_pairs: 3 -> WAIT_CROWN_CHOICE)
    ]);

    const loginUser = (username: string) => {
      server.send(buildClientEnvelope('auth.register', { username, password: 'secret-password' }));
      server.send(buildClientEnvelope('auth.login', { username, password: 'secret-password' }));
      const auth = [...messages].reverse().find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
          m.event === 'auth.authenticated' && m.payload.username === username,
      );
      return auth!.payload.session_token;
    };

    const tokenAna = loginUser('ana');
    const tokenLuis = loginUser('luis');

    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));

    server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
    const syncReq = messages.find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
        m.event === 'time.sync_request',
    )!;
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
    server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

    // 1) Roll [5, 5] to exit jail for the first time
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    const exitRoll = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(exitRoll?.payload.dice).toEqual([5, 5]);
    expect(exitRoll?.payload.is_pair).toBe(true);
    // El primer par para salir de la cárcel NO cuenta para la racha de pares
    expect(exitRoll?.payload.consecutive_pairs).toBe(0);

    server.send(
      buildClientEnvelope(
        'match.jail_choice',
        { choice: 'EXIT_ALL' },
        { sessionToken: tokenAna },
      ),
    );

    // 2) Roll [4, 4] on the board (first real pair in play)
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    const pair1 = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(pair1?.payload.consecutive_pairs).toBe(1);
    server.send(buildClientEnvelope('match.move_token', { moves: [{ token_id: 0, to_node_id: 'TRACK_08' }] }, { sessionToken: tokenAna }));

    // 3) Roll [3, 3] on the board (second pair in play)
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    const pair2 = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(pair2?.payload.consecutive_pairs).toBe(2);
    server.send(buildClientEnvelope('match.move_token', { moves: [{ token_id: 1, to_node_id: 'TRACK_06' }] }, { sessionToken: tokenAna }));

    // 4) Roll [2, 2] on the board (third pair in play -> triggers WAIT_CROWN_CHOICE!)
    server.send(buildClientEnvelope('match.roll_dice', {}, { sessionToken: tokenAna }));
    const pair3 = [...messages].reverse().find(
      (m): m is Extract<ServerToClientEnvelope, { event: 'match.dice_rolled' }> =>
        m.event === 'match.dice_rolled',
    );
    expect(pair3?.payload.consecutive_pairs).toBe(3);
    expect(pair3?.payload.turn_phase).toBe('WAIT_CROWN_CHOICE');
  });

  it('advances turn on 60s timeout with reason TIMEOUT and notice text', () => {
    vi.useFakeTimers();
    try {
      const { server, messages } = createTestHarness([
        [6, 5],
        [2, 1],
      ]);

      const loginUser = (username: string) => {
        server.send(buildClientEnvelope('auth.register', { username, password: 'secret-password' }));
        server.send(buildClientEnvelope('auth.login', { username, password: 'secret-password' }));
        const auth = [...messages].reverse().find(
          (m): m is Extract<ServerToClientEnvelope, { event: 'auth.authenticated' }> =>
            m.event === 'auth.authenticated' && m.payload.username === username,
        );
        return auth!.payload.session_token;
      };

      const tokenAna = loginUser('ana');
      const tokenLuis = loginUser('luis');

      server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenAna }));
      server.send(buildClientEnvelope('room.select_color', { color: 'RED' }, { sessionToken: tokenAna }));
      server.send(buildClientEnvelope('room.join', {}, { sessionToken: tokenLuis }));
      server.send(buildClientEnvelope('room.select_color', { color: 'YELLOW' }, { sessionToken: tokenLuis }));

      server.send(buildClientEnvelope('room.start_match', {}, { sessionToken: tokenAna }));
      const syncReq = messages.find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'time.sync_request' }> =>
          m.event === 'time.sync_request',
      )!;
      server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenAna }));
      server.send(buildClientEnvelope('time.sync_client_time', { sync_id: syncReq.payload.sync_id, client_time_ms: syncReq.payload.server_t0_ms }, { sessionToken: tokenLuis }));
      server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenAna }));
      server.send(buildClientEnvelope('match.roll_initial', {}, { sessionToken: tokenLuis }));

      // Ana is in turn with 60s timer running. Advance 60_000 ms:
      vi.advanceTimersByTime(60_000);

      const timeoutTurn = [...messages].reverse().find(
        (m): m is Extract<ServerToClientEnvelope, { event: 'match.turn_changed' }> =>
          m.event === 'match.turn_changed' && m.payload.reason === 'TIMEOUT',
      );
      expect(timeoutTurn).not.toBeUndefined();
      expect(timeoutTurn?.payload.active_color).toBe('YELLOW');
      expect(timeoutTurn?.payload.reason).toBe('TIMEOUT');
      expect(timeoutTurn?.payload.notice_text).toContain('agotó el tiempo');
    } finally {
      vi.useRealTimers();
    }
  });
});
