import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type {
  ClientToServerEnvelope,
  ServerToClientEnvelope,
} from '../src/contracts/events';
import type { ConnectionStatus, GameTransport } from '../src/services/wsClient';
import { App } from '../src/App';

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

describe('App', () => {
  it('renders centered PARQUÉS wordmark and AuthPanel when unauthenticated', () => {
    render(<App />);

    const heading = screen.getByRole('heading', { name: /^parqués$/i });
    expect(heading).toBeInTheDocument();

    const letters = heading.querySelectorAll('span');
    expect(letters).toHaveLength(7);
    expect(Array.from(letters).map((el) => el.textContent).join('')).toBe(
      'PARQUÉS',
    );
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(
      screen.getByRole('tab', { name: /iniciar sesión/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /sala de espera/i }),
    ).not.toBeInTheDocument();
  });

  it('authenticates directly after registration, supports room actions, and logs out cleanly', async () => {
    const user = userEvent.setup();

    render(<App />);

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));
    await user.type(screen.getByLabelText(/usuario/i), 'ana');
    await user.type(screen.getByLabelText(/^contraseña$/i), 'secreto123');
    await user.type(
      screen.getByLabelText(/^confirmar contraseña$/i),
      'secreto123',
    );
    await user.click(screen.getByRole('button', { name: /crear cuenta/i }));

    expect(
      screen.queryByText(/cuenta creada para/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('tab', { name: /iniciar sesión/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /sala de espera/i }),
    ).toBeInTheDocument();
    const banner = screen.getByRole('banner');
    expect(
      within(banner).getByRole('button', { name: /cerrar sesión/i }),
    ).toBeEnabled();
    expect(within(banner).getByText('ana')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /entrar a la sala/i }));

    const list = screen.getByRole('list', { name: /participantes/i });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(/ana/i);
    expect(items[0]).toHaveTextContent(/anfitrión/i);

    await user.click(screen.getByRole('button', { name: /rojo/i }));
    expect(items[0]).toHaveTextContent(/rojo/i);
    expect(screen.getByRole('button', { name: /rojo/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(screen.getByRole('button', { name: /salir de la sala/i }));
    expect(
      screen.getByRole('button', { name: /entrar a la sala/i }),
    ).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /cerrar sesión/i }));
    expect(
      screen.queryByRole('heading', { name: /sala de espera/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('tab', { name: /iniciar sesión/i }),
    ).toBeInTheDocument();
  });

  it('shows locked room state in LobbyPanel after authentication when match is in progress', () => {
    const ctrl = createControlledTransport();

    render(<App transport={ctrl.transport} />);

    act(() => {
      ctrl.emit({
        event: 'auth.authenticated',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: {
          session_token: 'tok-2',
          user_id: 'u-2',
          username: 'carlos',
        },
      });
      ctrl.emit({
        event: 'room.state_updated',
        delivery: 'broadcast',
        timestamp_ms: 200,
        room_id: 'global',
        payload: {
          status: 'IN_PROGRESS',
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
              participant_id: 'u-3',
              display_name: 'sofia',
              is_bot: false,
              color: 'YELLOW',
              connection_status: 'CONNECTED',
            },
          ],
        },
      });
    });

    expect(screen.getByText(/partida en curso/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /entrar a la sala/i }),
    ).toBeDisabled();
  });
});
