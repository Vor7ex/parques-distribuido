import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  ClientToServerEnvelope,
  ServerToClientEnvelope,
} from '../src/contracts/events';
import type { ConnectionStatus, GameTransport } from '../src/services/wsClient';
import { GameProvider } from '../src/state/gameStore';
import { StatsModal } from '../src/components/StatsModal';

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
    setStatus: (status: ConnectionStatus) => statusListener?.(status),
  };
}

function authenticate(
  ctrl: ReturnType<typeof createControlledTransport>,
  username = 'ana',
  userId = 'u-1',
) {
  act(() => {
    ctrl.emit({
      event: 'auth.authenticated',
      delivery: 'unicast',
      timestamp_ms: 100,
      payload: {
        session_token: `tok-${userId}`,
        user_id: userId,
        username,
      },
    });
  });
}

describe('components/StatsModal', () => {
  it('emits stats.query on open, shows loading, and renders personal history, leaderboard, and probability', () => {
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <StatsModal isOpen={true} onClose={vi.fn()} />
      </GameProvider>,
    );

    authenticate(ctrl, 'ana', 'u-1');

    const queries = ctrl.sent.filter((m) => m.event === 'stats.query');
    expect(queries).toHaveLength(1);
    expect(queries[0]?.payload).toEqual({});
    expect(screen.getByText(/cargando estadísticas/i)).toBeInTheDocument();

    act(() => {
      ctrl.emit({
        event: 'stats.response',
        delivery: 'unicast',
        timestamp_ms: 1795979000000,
        payload: {
          personal_history: [
            {
              match_id: 'm-1',
              ended_at_ms: 1795979000000,
              color: 'RED',
              outcome: 'WON',
              winner_name: 'ana',
              tokens_in_meta: 4,
            },
            {
              match_id: 'm-2',
              ended_at_ms: 1795975000000,
              color: 'BLUE',
              outcome: 'LOST',
              winner_name: 'luis',
              tokens_in_meta: 2,
            },
          ],
          leaderboard: [
            {
              username: 'ana',
              matches_won: 5,
              matches_played: 7,
              win_rate_pct: 71.43,
            },
            {
              username: 'luis',
              matches_won: 3,
              matches_played: 6,
              win_rate_pct: 50,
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
      });
    });

    expect(screen.queryByText(/cargando estadísticas/i)).not.toBeInTheDocument();

    const probabilitySection = screen.getByRole('region', {
      name: /probabilidad de victoria/i,
    });
    expect(within(probabilitySection).getByText('ana')).toBeInTheDocument();
    expect(within(probabilitySection).getByText('71.43%')).toBeInTheDocument();
    expect(
      within(probabilitySection).getByText(/5 ganadas de 7 partidas/i),
    ).toBeInTheDocument();

    const historySection = screen.getByRole('region', {
      name: /historial personal/i,
    });
    expect(within(historySection).getByText('Victoria')).toBeInTheDocument();
    expect(within(historySection).getByText('Derrota')).toBeInTheDocument();
    expect(within(historySection).getByText('Rojo')).toBeInTheDocument();
    expect(within(historySection).getByText('Azul')).toBeInTheDocument();
    expect(within(historySection).getByText('4 / 4')).toBeInTheDocument();
    expect(within(historySection).getByText('2 / 4')).toBeInTheDocument();

    expect(
      screen.queryByRole('region', { name: /clasificación global/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('tab', { name: /clasificación y jugadores/i }),
    );
    const leaderboardSection = screen.getByRole('region', {
      name: /clasificación global/i,
    });
    expect(within(leaderboardSection).getByText(/tú/i)).toBeInTheDocument();
    expect(within(leaderboardSection).getByText('luis')).toBeInTheDocument();
    expect(within(leaderboardSection).getByText('50%')).toBeInTheDocument();
  });

  it('renders zero-history probability and empty states safely without NaN', () => {
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <StatsModal isOpen={true} onClose={vi.fn()} />
      </GameProvider>,
    );

    authenticate(ctrl, 'nuevo', 'u-99');

    act(() => {
      ctrl.emit({
        event: 'stats.response',
        delivery: 'unicast',
        timestamp_ms: 200,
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
      });
    });

    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.getByText(/sin historial previo/i)).toBeInTheDocument();
    expect(
      screen.getByText(/aún no tienes partidas concluidas/i),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('tab', { name: /clasificación y jugadores/i }),
    );
    expect(
      screen.getByText(/aún no hay jugadores en la clasificación/i),
    ).toBeInTheDocument();
  });

  it('queries target_username with trim, queries own stats on empty submit, and queries on leaderboard click', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <StatsModal isOpen={true} onClose={vi.fn()} />
      </GameProvider>,
    );

    authenticate(ctrl, 'ana', 'u-1');

    act(() => {
      ctrl.emit({
        event: 'stats.response',
        delivery: 'unicast',
        timestamp_ms: 200,
        payload: {
          personal_history: [],
          leaderboard: [
            {
              username: 'carlos',
              matches_won: 4,
              matches_played: 5,
              win_rate_pct: 80,
            },
          ],
          target_probability: {
            username: 'ana',
            matches_played: 2,
            matches_won: 1,
            win_probability_pct: 50,
            has_history: true,
          },
        },
      });
    });

    await user.click(
      screen.getByRole('tab', { name: /clasificación y jugadores/i }),
    );
    const input = screen.getByLabelText(/consultar jugador/i);
    await user.type(input, '  carlos  ');
    await user.click(screen.getByRole('button', { name: /^consultar$/i }));

    let queries = ctrl.sent.filter((m) => m.event === 'stats.query');
    expect(queries[1]?.payload).toEqual({ target_username: 'carlos' });

    await user.clear(input);
    await user.click(screen.getByRole('button', { name: /^consultar$/i }));
    queries = ctrl.sent.filter((m) => m.event === 'stats.query');
    expect(queries[2]?.payload).toEqual({});

    await user.click(screen.getByRole('button', { name: /carlos/i }));
    queries = ctrl.sent.filter((m) => m.event === 'stats.query');
    expect(queries[3]?.payload).toEqual({ target_username: 'carlos' });
  });

  it('validates username locally, shows USER_NOT_FOUND inline without wiping data, and handles disconnect', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <StatsModal isOpen={true} onClose={vi.fn()} />
      </GameProvider>,
    );

    authenticate(ctrl, 'ana', 'u-1');

    act(() => {
      ctrl.emit({
        event: 'stats.response',
        delivery: 'unicast',
        timestamp_ms: 200,
        payload: {
          personal_history: [
            {
              match_id: 'm-1',
              ended_at_ms: 200,
              color: 'RED',
              outcome: 'WON',
              winner_name: 'ana',
              tokens_in_meta: 4,
            },
          ],
          leaderboard: [
            {
              username: 'ana',
              matches_won: 1,
              matches_played: 1,
              win_rate_pct: 100,
            },
          ],
          target_probability: {
            username: 'ana',
            matches_played: 1,
            matches_won: 1,
            win_probability_pct: 100,
            has_history: true,
          },
        },
      });
    });

    await user.click(
      screen.getByRole('tab', { name: /clasificación y jugadores/i }),
    );
    await user.click(
      screen.getByRole('tab', { name: /clasificación y jugadores/i }),
    );
    const input = screen.getByLabelText(/consultar jugador/i);
    await user.type(input, 'ab');
    await user.click(screen.getByRole('button', { name: /^consultar$/i }));

    expect(ctrl.sent.filter((m) => m.event === 'stats.query')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(/entre 3 y 24/i);

    await user.clear(input);
    await user.type(input, 'fantasma');
    await user.click(screen.getByRole('button', { name: /^consultar$/i }));

    act(() => {
      ctrl.emit({
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 250,
        payload: {
          code: 'USER_NOT_FOUND',
          message: 'El jugador consultado no existe.',
          related_event: 'stats.query',
        },
      });
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      /el jugador consultado no existe/i,
    );
    expect(screen.queryByText(/cargando estadísticas/i)).not.toBeInTheDocument();

    act(() => {
      ctrl.setStatus('disconnected');
    });

    expect(screen.getByRole('button', { name: /^consultar$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /actualizar/i })).toBeDisabled();

    await user.click(screen.getByRole('tab', { name: /mis estadísticas/i }));
    expect(screen.getByText('Victoria')).toBeInTheDocument();
  });

  it('closes on Escape and backdrop click without closing on dialog click', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();
    const onClose = vi.fn();

    render(
      <GameProvider transport={ctrl.transport}>
        <StatsModal isOpen={true} onClose={onClose} />
      </GameProvider>,
    );

    authenticate(ctrl, 'ana', 'u-1');

    const dialog = screen.getByRole('dialog', { name: /estadísticas/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    await user.click(dialog);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    const backdrop = dialog.parentElement!;
    await user.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
