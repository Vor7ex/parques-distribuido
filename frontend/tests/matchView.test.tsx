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

    fireEvent.click(screen.getAllByRole('button', { name: /coronar ficha/i })[0]);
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

    expect(screen.getByRole('heading', { name: /victoria/i })).toBeInTheDocument();
    expect(screen.getAllByText(/luis/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/4\/4 meta · 2 capturas/i)).toBeInTheDocument();
    expect(screen.getByText(/1\/4 meta · 0 capturas/i)).toBeInTheDocument();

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
});
