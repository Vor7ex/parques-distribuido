import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { BoardSvg } from '../src/components/BoardSvg';
import {
  BOARD_VIEWBOX_SIZE,
  getTokenPosition,
} from '../src/contracts/boardLayout';
import type {
  ClientToServerEnvelope,
  ServerToClientEnvelope,
  TokenSnapshot,
} from '../src/contracts/events';
import type { ConnectionStatus, GameTransport } from '../src/services/wsClient';

function createControlledTransport(initialStatus: ConnectionStatus = 'connected') {
  let messageListener: ((msg: ServerToClientEnvelope) => void) | null = null;
  let statusListener: ((status: ConnectionStatus) => void) | null = null;
  const sent: ClientToServerEnvelope[] = [];

  const transport: GameTransport = {
    mode: 'mock',
    connect: () => {
      statusListener?.(initialStatus);
    },
    disconnect: () => {
      statusListener?.('disconnected');
    },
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
    emit: (msg: ServerToClientEnvelope) => messageListener?.(msg),
  };
}

const SAMPLE_TOKENS: TokenSnapshot[] = [
  { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
  { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
  { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
  { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
  { participant_id: 'u-2', token_id: 0, color: 'YELLOW', node_id: 'TRACK_17', steps_from_salida: 0 },
  { participant_id: 'u-2', token_id: 1, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
  { participant_id: 'u-2', token_id: 2, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
  { participant_id: 'u-2', token_id: 3, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
];

function startSampleMatch(ctrl: ReturnType<typeof createControlledTransport>) {
  act(() => {
    ctrl.emit({
      event: 'auth.authenticated',
      delivery: 'unicast',
      timestamp_ms: 100,
      payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
    });
    ctrl.emit({
      event: 'room.state_updated',
      delivery: 'broadcast',
      timestamp_ms: 110,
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
          {
            participant_id: 'u-2',
            display_name: 'luis',
            is_bot: false,
            color: 'YELLOW',
            connection_status: 'CONNECTED',
          },
        ],
      },
    });
    ctrl.emit({
      event: 'time.sync_request',
      delivery: 'unicast',
      timestamp_ms: 120,
      room_id: 'global',
      payload: { sync_id: 'sync-42', server_t0_ms: 120 },
    });
    ctrl.emit({
      event: 'time.sync_adjustment',
      delivery: 'unicast',
      timestamp_ms: 130,
      room_id: 'global',
      payload: {
        sync_id: 'sync-42',
        offset_ms: 45_000,
        synced_epoch_ms: 45_130,
        rtt_ms: 10,
      },
    });
    ctrl.emit({
      event: 'room.state_updated',
      delivery: 'broadcast',
      timestamp_ms: 140,
      room_id: 'global',
      payload: {
        status: 'INITIAL_ROLL',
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
          {
            participant_id: 'u-2',
            display_name: 'luis',
            is_bot: false,
            color: 'YELLOW',
            connection_status: 'CONNECTED',
          },
        ],
      },
    });
    ctrl.emit({
      event: 'match.started',
      delivery: 'broadcast',
      timestamp_ms: 150,
      room_id: 'global',
      payload: {
        match_id: 'm-1',
        started_at_ms: 150,
        phase: 'INITIAL_ROLL',
        turn_order: ['u-1', 'u-2'],
        tokens_snapshot: SAMPLE_TOKENS,
      },
    });
  });
}

describe('BoardSvg dice overlay edge cases', () => {
  it('keeps the same dice coordinates when transitioning from rolling to landed', () => {
    const { container, rerender } = render(
      <BoardSvg
        tokens={SAMPLE_TOKENS}
        localParticipantId="u-1"
        activeParticipantId="u-1"
        activeColor="RED"
        turnPhase="WAIT_ACTION"
        pendingDice={[2, 4]}
        diceOverlay={[2, 4]}
        isDiceRolling
        onMoveTokens={vi.fn()}
      />,
    );

    const rollingDice = Array.from(container.querySelectorAll('span[style*="left"]'));
    expect(rollingDice).toHaveLength(2);
    const rollingCoords = rollingDice.map((el) => ({
      left: (el as HTMLElement).style.left,
      top: (el as HTMLElement).style.top,
    }));

    rerender(
      <BoardSvg
        tokens={SAMPLE_TOKENS}
        localParticipantId="u-1"
        activeParticipantId="u-1"
        activeColor="RED"
        turnPhase="WAIT_ACTION"
        pendingDice={[2, 4]}
        diceOverlay={[2, 4]}
        isDiceRolling={false}
        onMoveTokens={vi.fn()}
      />,
    );

    const landedDice = Array.from(container.querySelectorAll('span[style*="left"]'));
    expect(landedDice).toHaveLength(2);
    expect(
      landedDice.map((el) => ({
        left: (el as HTMLElement).style.left,
        top: (el as HTMLElement).style.top,
      })),
    ).toEqual(rollingCoords);
  });

  it('hides dice for the rest of the turn after token selection and avoids overlapping tokens in active quadrant', () => {
    const stackedRed: TokenSnapshot[] = [
      { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
      { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
      { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
      { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
    ];

    const { container, rerender } = render(
      <BoardSvg
        tokens={stackedRed}
        localParticipantId="u-1"
        activeParticipantId="u-1"
        activeColor="RED"
        turnPhase="WAIT_ACTION"
        pendingDice={[3, 5]}
        diceOverlay={[3, 5]}
        isDiceRolling={false}
        onMoveTokens={vi.fn()}
      />,
    );

    const dice = Array.from(container.querySelectorAll('span[style*="left"]'));
    expect(dice).toHaveLength(2);
    for (const el of dice) {
      const leftPct = Number.parseFloat((el as HTMLElement).style.left);
      const topPct = Number.parseFloat((el as HTMLElement).style.top);
      expect(leftPct).toBeGreaterThan(50);
      expect(topPct).toBeGreaterThan(50);
      const diePos = {
        x: (leftPct / 100) * BOARD_VIEWBOX_SIZE,
        y: (topPct / 100) * BOARD_VIEWBOX_SIZE,
      };
      for (let i = 0; i < stackedRed.length; i += 1) {
        const tokenPos = getTokenPosition(
          'TRACK_00',
          i,
          stackedRed.length,
          stackedRed[i].token_id,
        );
        expect(Math.hypot(diePos.x - tokenPos.x, diePos.y - tokenPos.y)).toBeGreaterThanOrEqual(30);
      }
    }

    fireEvent.click(container.querySelector('[data-token-key="u-1-0"]')!);
    expect(container.querySelectorAll('span[style*="left"]')).toHaveLength(0);

    fireEvent.click(container.querySelector('svg')!);
    expect(container.querySelectorAll('span[style*="left"]')).toHaveLength(0);

    rerender(
      <BoardSvg
        tokens={stackedRed}
        localParticipantId="u-1"
        activeParticipantId="u-2"
        activeColor="YELLOW"
        turnPhase="WAIT_ACTION"
        pendingDice={[2, 6]}
        diceOverlay={[2, 6]}
        isDiceRolling={false}
        onMoveTokens={vi.fn()}
      />,
    );
    expect(container.querySelectorAll('span[style*="left"]')).toHaveLength(2);
  });
});

describe('components/MatchView', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('handles Berkeley sync, switches to BoardSvg/DiceControls on match.started, and sends initial roll', () => {
    const ctrl = createControlledTransport();
    render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    expect(ctrl.sent).toContainEqual(
      expect.objectContaining({
        event: 'time.sync_client_time',
        payload: expect.objectContaining({ sync_id: 'sync-42' }),
      }),
    );

    expect(screen.queryByRole('heading', { name: /sala de espera/i })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: /tablero de parqués distribuido/i })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /controles de dados/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /tirar dado inicial/i }));
    expect(ctrl.sent).toContainEqual(
      expect.objectContaining({ event: 'match.roll_initial', payload: {} }),
    );
  });

  it('syncs 60s countdown via clockOffsetMs, dispatches turn actions, and updates board broadcasts', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    const ctrl = createControlledTransport();
    const { container } = render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    act(() => {
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 160,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 160_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'INITIAL_WINNER',
          notice_text: 'Turno inicial de ana.',
        },
      });
    });

    expect(screen.getByRole('timer')).toHaveTextContent('15s');

    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    expect(ctrl.sent).toContainEqual(
      expect.objectContaining({ event: 'match.roll_dice', payload: {} }),
    );

    act(() => {
      ctrl.emit({
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 170,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          is_bot: false,
          dice: [3, 5],
          is_pair: false,
          consecutive_pairs: 0,
          jail_attempts_left: 3,
          has_legal_moves: true,
          turn_phase: 'WAIT_ACTION',
          notice_text: 'ana sacó 3-5.',
        },
      });
    });

    fireEvent.click(container.querySelector('[data-token-key="u-1-0"]')!);
    fireEvent.click(container.querySelector('[data-valid-target="true"][data-node-id="TRACK_08"]')!);
    expect(ctrl.sent).toContainEqual(
      expect.objectContaining({
        event: 'match.move_token',
        payload: { moves: [{ token_id: 0, to_node_id: 'TRACK_08' }] },
      }),
    );

    act(() => {
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 180,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-2',
          active_color: 'YELLOW',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 165_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'NORMAL',
          notice_text: 'Turno de luis.',
        },
      });
    });

    expect(screen.getByText(/turno de luis/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /lanzar dados/i })).toBeDisabled();

    act(() => {
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 190,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_CROWN_CHOICE',
          turn_deadline_ms: 170_000,
          jail_attempts_left: 0,
          consecutive_pairs: 3,
          reason: 'PAIRS_RETAIN',
          notice_text: 'ana elige ficha para coronar.',
        },
      });
    });

    fireEvent.click(container.querySelector('[data-token-key="u-1-0"]')!);
    expect(ctrl.sent).toContainEqual(
      expect.objectContaining({
        event: 'match.crown_token',
        payload: { token_id: 0 },
      }),
    );
  });

  it('shows victory screen when match finishes (even after losing and room unlock) and returns to lobby', () => {
    const ctrl = createControlledTransport();
    render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    act(() => {
      ctrl.emit({
        event: 'match.finished',
        delivery: 'broadcast',
        timestamp_ms: 500,
        room_id: 'global',
        payload: {
          match_id: 'm-1',
          winner_participant_id: 'u-2',
          winner_name: 'luis',
          winner_color: 'YELLOW',
          finish_reason: 'FOUR_TOKENS_META',
          summary: [
            {
              participant_id: 'u-2',
              display_name: 'luis',
              color: 'YELLOW',
              is_bot: false,
              tokens_in_meta: 4,
              captures_made: 2,
              final_status: 'WON',
            },
            {
              participant_id: 'u-1',
              display_name: 'ana',
              color: 'RED',
              is_bot: false,
              tokens_in_meta: 1,
              captures_made: 0,
              final_status: 'LOST',
            },
          ],
          room_unlocked: true,
        },
      });
      ctrl.emit({
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 505,
        room_id: 'global',
        payload: {
          status: 'WAITING',
          locked: false,
          host_user_id: null,
          participants: [],
        },
      });
    });

    expect(
      screen.getByRole('dialog', { name: /resultado de la partida/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /victoria/i })).toBeInTheDocument();
    expect(screen.getAllByText(/luis/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText(/controles de dados/i)).toBeInTheDocument();
    expect(screen.queryByText(/capturas/i)).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(/resumen de jugadores/i),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /volver a la sala/i }));
    expect(screen.queryByRole('heading', { name: /victoria/i })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /sala de espera/i })).toBeInTheDocument();
  });

  it('displays DEFAULT_DISCONNECT reason on victory screen when opponent disconnects', () => {
    const ctrl = createControlledTransport();
    render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    act(() => {
      ctrl.emit({
        event: 'match.finished',
        delivery: 'broadcast',
        timestamp_ms: 520,
        room_id: 'global',
        payload: {
          match_id: 'm-1',
          winner_participant_id: 'u-1',
          winner_name: 'ana',
          winner_color: 'RED',
          finish_reason: 'DEFAULT_DISCONNECT',
          summary: [
            {
              participant_id: 'u-1',
              display_name: 'ana',
              color: 'RED',
              is_bot: false,
              tokens_in_meta: 0,
              captures_made: 0,
              final_status: 'WON',
            },
            {
              participant_id: 'u-2',
              display_name: 'luis',
              color: 'YELLOW',
              is_bot: false,
              tokens_in_meta: 0,
              captures_made: 0,
              final_status: 'DISCONNECTED',
            },
          ],
          room_unlocked: true,
        },
      });
    });

    expect(screen.getByRole('heading', { name: /victoria de ana/i })).toBeInTheDocument();
    expect(screen.getByText(/desconexión de los demás jugadores/i)).toBeInTheDocument();
  });

  it('keeps third failed jail roll dice and notice visible briefly after immediate turn change', () => {
    vi.useFakeTimers();
    const ctrl = createControlledTransport();
    const { container } = render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    act(() => {
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 160,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60_000,
          jail_attempts_left: 1,
          consecutive_pairs: 0,
          reason: 'NORMAL',
          notice_text: 'Turno de ana.',
        },
      });
      ctrl.emit({
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 170,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          is_bot: false,
          dice: [2, 5],
          is_pair: false,
          consecutive_pairs: 0,
          jail_attempts_left: 0,
          has_legal_moves: false,
          turn_phase: 'WAIT_ROLL',
          notice_text: 'ana sacó 2-5 sin pares.',
        },
      });
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 171,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-2',
          active_color: 'YELLOW',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'NO_LEGAL_MOVES',
          notice_text: 'Turno de luis.',
        },
      });
    });

    expect(screen.getByText(/turno de luis/i)).toBeInTheDocument();
    const initialDiceEls = Array.from(container.querySelectorAll('[data-die-value]'));
    expect(initialDiceEls.map((el) => el.getAttribute('data-die-value'))).toEqual(['2', '5']);
    for (const el of initialDiceEls) {
      expect((el as HTMLElement).style.backgroundPosition).toBe('');
    }

    act(() => {
      vi.advanceTimersByTime(500);
    });
    const landedDiceEls = Array.from(container.querySelectorAll('[data-die-value]'));
    expect(landedDiceEls.map((el) => (el as HTMLElement).style.backgroundPosition)).toEqual([
      '20% 0%',
      '80% 0%',
    ]);

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(container.querySelectorAll('[data-die-value]')).toHaveLength(0);
  });

  it('keeps move recommendation hidden until the player clicks Sugerir mejor jugada', () => {
    const ctrl = createControlledTransport();
    const { container } = render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    act(() => {
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 160,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'NORMAL',
          notice_text: 'Turno de ana.',
        },
      });
      ctrl.emit({
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 170,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          is_bot: false,
          dice: [3, 5],
          is_pair: false,
          consecutive_pairs: 0,
          jail_attempts_left: 3,
          has_legal_moves: true,
          turn_phase: 'WAIT_ACTION',
          notice_text: 'ana sacó 3-5.',
        },
      });
      ctrl.emit({
        event: 'match.move_recommendation',
        delivery: 'unicast',
        timestamp_ms: 171,
        room_id: 'global',
        payload: {
          recommendation_id: 'rec-on-demand',
          dice: [3, 5],
          action_kind: 'MOVE_SUM',
          suggested_moves: [
            {
              token_id: 0,
              from_node_id: 'TRACK_00',
              to_node_id: 'TRACK_08',
              steps: 8,
            },
          ],
          justification: 'Avanza la ficha #1 8 casillas hasta TRACK_08.',
        },
      });
    });

    expect(
      screen.queryByText(/mueve la ficha marcada 8 casillas/i),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector('[data-token-key="u-1-0"]')?.getAttribute('data-token-recommended'),
    ).toBe('false');
    expect(
      container.querySelector('[data-node-id="TRACK_08"]')?.getAttribute('data-recommended-target'),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: /sugerir mejor jugada/i }),
    );
    expect(
      screen.getByText(/mueve la ficha marcada 8 casillas hacia adelante/i),
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-token-key="u-1-0"]')?.getAttribute('data-token-recommended'),
    ).toBe('true');
    expect(
      container.querySelector('[data-node-id="TRACK_08"]')?.getAttribute('data-recommended-target'),
    ).toBe('true');

    fireEvent.click(
      screen.getByRole('button', { name: /ocultar sugerencia/i }),
    );
    expect(
      screen.queryByText(/mueve la ficha marcada 8 casillas/i),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector('[data-token-key="u-1-0"]')?.getAttribute('data-token-recommended'),
    ).toBe('false');
  });

  it('highlights last moved tokens and origin/destination cells until next dice roll', () => {
    const ctrl = createControlledTransport();
    const { container } = render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    act(() => {
      ctrl.emit({
        event: 'match.board_updated',
        delivery: 'broadcast',
        timestamp_ms: 200,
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
              to_node_id: 'TRACK_08',
              steps_from_salida: 8,
            },
          ],
          captures: [],
          tokens_snapshot: SAMPLE_TOKENS.map((t) =>
            t.participant_id === 'u-1' && t.token_id === 0
              ? { ...t, node_id: 'TRACK_08', steps_from_salida: 8 }
              : t,
          ),
          notice_text: 'ana movió su ficha.',
        },
      });
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 205,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-2',
          active_color: 'YELLOW',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'NORMAL',
          notice_text: 'Turno de luis.',
        },
      });
    });

    expect(
      container.querySelector('[data-node-id="TRACK_00"]')?.getAttribute('data-last-move-from'),
    ).toBe('true');
    expect(
      container.querySelector('[data-node-id="TRACK_08"]')?.getAttribute('data-last-move-to'),
    ).toBe('true');
    expect(
      container.querySelector('[data-token-key="u-1-0"]')?.getAttribute('data-last-moved'),
    ).toBe('true');
    expect(
      container.querySelector('[data-token-key="u-2-0"]')?.getAttribute('data-last-moved'),
    ).toBeNull();

    act(() => {
      ctrl.emit({
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 220,
        room_id: 'global',
        payload: {
          participant_id: 'u-2',
          is_bot: false,
          dice: [1, 4],
          is_pair: false,
          consecutive_pairs: 0,
          jail_attempts_left: 2,
          has_legal_moves: false,
          turn_phase: 'WAIT_ROLL',
          notice_text: 'luis sacó 1-4.',
        },
      });
    });

    expect(
      container.querySelector('[data-node-id="TRACK_00"]')?.getAttribute('data-last-move-from'),
    ).toBeNull();
    expect(
      container.querySelector('[data-node-id="TRACK_08"]')?.getAttribute('data-last-move-to'),
    ).toBeNull();
    expect(
      container.querySelector('[data-token-key="u-1-0"]')?.getAttribute('data-last-moved'),
    ).toBeNull();
  });

  it('marks all 4 jailed tokens when suggesting JAIL_EXIT_ALL even when suggested_moves has 3 items', () => {
    const ctrl = createControlledTransport();
    const { container } = render(<App transport={ctrl.transport} />);

    act(() => {
      ctrl.emit({
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
      });
      ctrl.emit({
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 110,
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
      });
      ctrl.emit({
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: 120,
        room_id: 'global',
        payload: {
          match_id: 'm-1',
          started_at_ms: 120,
          phase: 'INITIAL_ROLL',
          turn_order: ['u-1', 'u-2'],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 1, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 2, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
            { participant_id: 'u-1', token_id: 3, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
          ],
        },
      });
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 130,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'NORMAL',
          notice_text: 'Turno de ana.',
        },
      });
      ctrl.emit({
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 140,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          is_bot: false,
          dice: [5, 5],
          is_pair: true,
          consecutive_pairs: 1,
          jail_attempts_left: 3,
          has_legal_moves: true,
          turn_phase: 'WAIT_ACTION',
          notice_text: '¡Sacaste par!',
        },
      });
      ctrl.emit({
        event: 'match.move_recommendation',
        delivery: 'unicast',
        timestamp_ms: 141,
        room_id: 'global',
        payload: {
          recommendation_id: 'rec-jail-4',
          dice: [5, 5],
          action_kind: 'JAIL_EXIT_ALL',
          suggested_moves: [
            { token_id: 0, from_node_id: 'JAIL_RED', to_node_id: 'TRACK_00', steps: 0 },
            { token_id: 1, from_node_id: 'JAIL_RED', to_node_id: 'TRACK_00', steps: 0 },
            { token_id: 2, from_node_id: 'JAIL_RED', to_node_id: 'TRACK_00', steps: 0 },
          ],
          justification: 'Saca tus fichas.',
        },
      });
    });

    fireEvent.click(screen.getByRole('button', { name: /sugerir mejor jugada/i }));
    for (const id of [0, 1, 2, 3]) {
      expect(
        container.querySelector(`[data-token-key="u-1-${id}"]`)?.getAttribute('data-token-recommended'),
      ).toBe('true');
    }
  });

  it('animates and displays rolled dice during initial roll phase', () => {
    vi.useFakeTimers();
    const ctrl = createControlledTransport();
    const { container } = render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    act(() => {
      ctrl.emit({
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 160,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          display_name: 'ana',
          dice: [4, 6],
          total: 10,
          tie_break_round: 0,
          pending_participants: ['u-2'],
          winner_participant_id: null,
        },
      });
    });

    const rollingEls = Array.from(container.querySelectorAll('[data-die-value]'));
    expect(rollingEls.map((el) => el.getAttribute('data-die-value'))).toEqual(['4', '6']);
    for (const el of rollingEls) {
      expect((el as HTMLElement).style.backgroundPosition).toBe('');
    }

    act(() => {
      vi.advanceTimersByTime(500);
    });
    const landedEls = Array.from(container.querySelectorAll('[data-die-value]'));
    expect(landedEls.map((el) => (el as HTMLElement).style.backgroundPosition)).toEqual([
      '60% 0%',
      '100% 0%',
    ]);
  });

  it('shows tie banner and holds initial roll winner summary briefly before hiding it', () => {
    vi.useFakeTimers();
    const ctrl = createControlledTransport();
    render(<App transport={ctrl.transport} />);

    startSampleMatch(ctrl);

    act(() => {
      ctrl.emit({
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 160,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          display_name: 'ana',
          dice: [5, 3],
          total: 8,
          tie_break_round: 0,
          pending_participants: ['u-2'],
          winner_participant_id: null,
        },
      });
      ctrl.emit({
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 170,
        room_id: 'global',
        payload: {
          participant_id: 'u-2',
          display_name: 'luis',
          dice: [4, 4],
          total: 8,
          tie_break_round: 1,
          pending_participants: ['u-1', 'u-2'],
          winner_participant_id: null,
        },
      });
    });

    expect(
      screen.getByText(/¡empate con 8! se repite la tirada inicial para desempatar\./i),
    ).toBeInTheDocument();

    act(() => {
      ctrl.emit({
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 180,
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
      });
      ctrl.emit({
        event: 'match.initial_roll_result',
        delivery: 'broadcast',
        timestamp_ms: 190,
        room_id: 'global',
        payload: {
          participant_id: 'u-2',
          display_name: 'luis',
          dice: [2, 3],
          total: 5,
          tie_break_round: 1,
          pending_participants: [],
          winner_participant_id: 'u-1',
        },
      });
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 191,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'INITIAL_WINNER',
          notice_text: 'ana empieza la partida.',
        },
      });
    });

    expect(
      screen.getByText(/¡ana sacó el mayor puntaje y empieza la partida!/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/puntajes iniciales/i)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2700);
    });

    expect(
      screen.queryByText(/¡ana sacó el mayor puntaje y empieza la partida!/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/puntajes iniciales/i)).not.toBeInTheDocument();
  });

  it('shows 4 players on board, handles mid-match disconnect & bot events in collapsible log, and clears stale recommendations', () => {
    const ctrl = createControlledTransport();
    const { container } = render(<App transport={ctrl.transport} />);

    act(() => {
      ctrl.emit({
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: { session_token: 'tok-1', user_id: 'u-1', username: 'ana' },
      });
      ctrl.emit({
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 105,
        room_id: 'global',
        payload: {
          status: 'IN_PROGRESS',
          locked: true,
          host_user_id: 'u-1',
          participants: [
            { participant_id: 'u-1', display_name: 'ana', is_bot: false, color: 'RED', connection_status: 'CONNECTED' },
            { participant_id: 'bot-2', display_name: 'Bot Amarillo', is_bot: true, color: 'YELLOW', connection_status: 'CONNECTED' },
            { participant_id: 'u-3', display_name: 'carlos', is_bot: false, color: 'BLUE', connection_status: 'CONNECTED' },
            { participant_id: 'u-4', display_name: 'sofia', is_bot: false, color: 'GREEN', connection_status: 'CONNECTED' },
          ],
        },
      });
      ctrl.emit({
        event: 'match.started',
        delivery: 'broadcast',
        timestamp_ms: 110,
        room_id: 'global',
        payload: {
          match_id: 'm-9',
          started_at_ms: 110,
          phase: 'INITIAL_ROLL',
          turn_order: ['u-1', 'bot-2', 'u-3', 'u-4'],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
            { participant_id: 'bot-2', token_id: 0, color: 'YELLOW', node_id: 'TRACK_17', steps_from_salida: 0 },
            { participant_id: 'u-3', token_id: 0, color: 'BLUE', node_id: 'TRACK_36', steps_from_salida: 2 },
            { participant_id: 'u-4', token_id: 0, color: 'GREEN', node_id: 'TRACK_51', steps_from_salida: 0 },
          ],
        },
      });
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 120,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-1',
          active_color: 'RED',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'INITIAL_WINNER',
          notice_text: 'Turno inicial para ana.',
        },
      });
      ctrl.emit({
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 130,
        room_id: 'global',
        payload: {
          participant_id: 'u-1',
          is_bot: false,
          dice: [3, 4],
          is_pair: false,
          consecutive_pairs: 0,
          jail_attempts_left: 3,
          has_legal_moves: true,
          turn_phase: 'WAIT_ACTION',
          notice_text: 'ana sacó 3-4.',
        },
      });
      ctrl.emit({
        event: 'match.move_recommendation',
        delivery: 'unicast',
        timestamp_ms: 131,
        room_id: 'global',
        payload: {
          recommendation_id: 'rec-temp',
          dice: [3, 4],
          action_kind: 'MOVE_SUM',
          suggested_moves: [{ token_id: 0, from_node_id: 'TRACK_00', to_node_id: 'TRACK_07', steps: 7 }],
          justification: 'Avanza a seguro.',
        },
      });
    });

    // Los 4 participantes aparecen por fuera del tablero junto a su respectivo color
    expect(container.querySelectorAll('[data-board-participant]')).toHaveLength(4);
    expect(container.querySelector('svg')?.querySelector('[data-board-participant]')).toBeNull();
    expect(screen.getByRole('button', { name: /sugerir mejor jugada/i })).toBeInTheDocument();

    // Pasa turno al Bot Amarillo: limpia recomendación y deshabilita dados del humano
    act(() => {
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 150,
        room_id: 'global',
        payload: {
          active_participant_id: 'bot-2',
          active_color: 'YELLOW',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: null,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'NORMAL',
          notice_text: 'Turno de Bot Amarillo.',
        },
      });
      ctrl.emit({
        event: 'match.dice_rolled',
        delivery: 'broadcast',
        timestamp_ms: 160,
        room_id: 'global',
        payload: {
          participant_id: 'bot-2',
          is_bot: true,
          dice: [5, 2],
          is_pair: false,
          consecutive_pairs: 0,
          jail_attempts_left: 3,
          has_legal_moves: true,
          turn_phase: 'WAIT_ACTION',
          notice_text: 'Bot Amarillo sacó 5-2.',
        },
      });
      ctrl.emit({
        event: 'match.board_updated',
        delivery: 'broadcast',
        timestamp_ms: 170,
        room_id: 'global',
        payload: {
          actor_participant_id: 'bot-2',
          is_bot: true,
          action_kind: 'MOVE_SUM',
          moved_tokens: [
            { participant_id: 'bot-2', token_id: 0, color: 'YELLOW', from_node_id: 'TRACK_17', to_node_id: 'TRACK_24', steps_from_salida: 7 },
          ],
          captures: [],
          tokens_snapshot: [
            { participant_id: 'u-1', token_id: 0, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
            { participant_id: 'bot-2', token_id: 0, color: 'YELLOW', node_id: 'TRACK_24', steps_from_salida: 7 },
            { participant_id: 'u-3', token_id: 0, color: 'BLUE', node_id: 'TRACK_36', steps_from_salida: 2 },
            { participant_id: 'u-4', token_id: 0, color: 'GREEN', node_id: 'TRACK_51', steps_from_salida: 0 },
          ],
          notice_text: 'Bot Amarillo movió ficha #1 a TRACK_24.',
        },
      });
    });

    expect(screen.queryByRole('button', { name: /sugerir mejor jugada/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /lanzar dados/i })).toBeDisabled();

    // Desconexión fuera de turno de carlos y luego desconexión en turno activo
    act(() => {
      ctrl.emit({
        event: 'match.player_disconnected',
        delivery: 'broadcast',
        timestamp_ms: 180,
        room_id: 'global',
        payload: {
          disconnected_participant_id: 'u-3',
          display_name: 'carlos',
          removed_tokens: [{ token_id: 0, from_node_id: 'TRACK_36' }],
          new_host_user_id: 'u-1',
          remaining_active_count: 3,
          notice_text: 'carlos se desconectó; sus fichas fueron retiradas.',
        },
      });
    });

    expect(container.querySelectorAll('[data-token-key^="u-3-"]')).toHaveLength(0);
    expect(
      container.querySelector('[data-board-participant="u-3"]'),
    ).toHaveAttribute('data-connection-status', 'DISCONNECTED');

    // Al expandir bitácora, aparece el aviso de desconexión y el movimiento del Bot ya sanitizado
    fireEvent.click(
      screen.getByRole('button', { name: /bitácora de partida/i }),
    );
    expect(
      screen.getByText(/carlos se desconectó; sus fichas fueron retiradas/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/bot amarillo movió una ficha a un seguro\./i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/TRACK_24/i)).not.toBeInTheDocument();

    // Cae el Bot con turno activo y pasa inmediatamente el turno a sofia
    act(() => {
      ctrl.emit({
        event: 'match.player_disconnected',
        delivery: 'broadcast',
        timestamp_ms: 190,
        room_id: 'global',
        payload: {
          disconnected_participant_id: 'bot-2',
          display_name: 'Bot Amarillo',
          removed_tokens: [{ token_id: 0, from_node_id: 'TRACK_24' }],
          new_host_user_id: 'u-1',
          remaining_active_count: 2,
          notice_text: 'Bot Amarillo se desconectó; sus fichas fueron retiradas.',
        },
      });
      ctrl.emit({
        event: 'match.turn_changed',
        delivery: 'broadcast',
        timestamp_ms: 191,
        room_id: 'global',
        payload: {
          active_participant_id: 'u-4',
          active_color: 'GREEN',
          turn_phase: 'WAIT_ROLL',
          turn_deadline_ms: 60_000,
          jail_attempts_left: 3,
          consecutive_pairs: 0,
          reason: 'DISCONNECT',
          notice_text: 'Turno de sofia.',
        },
      });
    });

    expect(
      container.querySelector('[data-board-participant="u-4"]'),
    ).toHaveAttribute('data-active-turn', 'true');
  });
});
