import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  ClientToServerEnvelope,
  ServerToClientEnvelope,
} from '../src/contracts/events';
import { createMockServer } from '../src/services/mockServer';
import type { ConnectionStatus, GameTransport } from '../src/services/wsClient';
import { GameProvider } from '../src/state/gameStore';
import { AuthPanel } from '../src/components/AuthPanel';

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

describe('components/AuthPanel (T023)', () => {
  it('switches between login and register tabs and clears prior errors', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <AuthPanel />
      </GameProvider>,
    );

    expect(
      screen.getByRole('tab', { name: /iniciar sesión/i, selected: true }),
    ).toBeInTheDocument();

    act(() => {
      ctrl.emit({
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 100,
        payload: {
          code: 'INVALID_CREDENTIALS',
          message: 'Usuario o contraseña incorrectos.',
          related_event: 'auth.login',
        },
      });
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      /usuario o contraseña incorrectos/i,
    );

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));

    expect(
      screen.getByRole('tab', { name: /crear cuenta/i, selected: true }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('validates username and password onBlur and clears inline error once fixed', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <AuthPanel />
      </GameProvider>,
    );

    const usernameInput = screen.getByLabelText(/usuario/i);
    const passwordInput = screen.getByLabelText(/contraseña/i);

    await user.type(usernameInput, 'ana maria');
    await user.tab();

    expect(usernameInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/solo letras, números/i)).toBeInTheDocument();

    await user.clear(usernameInput);
    await user.type(usernameInput, 'a'.repeat(25));
    expect(screen.getByText(/entre 3 y 24 caracteres/i)).toBeInTheDocument();

    await user.clear(usernameInput);
    await user.type(usernameInput, 'ana_99');
    expect(usernameInput).toHaveAttribute('aria-invalid', 'false');

    await user.type(passwordInput, '123');
    await user.tab();
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/entre 6 y 128 caracteres/i)).toBeInTheDocument();

    await user.clear(passwordInput);
    await user.type(passwordInput, 'x'.repeat(129));
    expect(screen.getByText(/entre 6 y 128 caracteres/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /entrar/i }));
    expect(ctrl.sent).toHaveLength(0);
  });

  it('submits auth.login trimming username outer spaces while preserving spaces inside password', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();
    const onNativeSubmit = vi.fn();

    render(
      <div onSubmit={onNativeSubmit}>
        <GameProvider transport={ctrl.transport}>
          <AuthPanel />
        </GameProvider>
      </div>,
    );

    const usernameInput = screen.getByLabelText(/usuario/i);
    const passwordInput = screen.getByLabelText(/contraseña/i);

    await user.type(usernameInput, '  ana  ');
    await user.type(passwordInput, 'clave con espacios{Enter}');

    expect(ctrl.sent).toHaveLength(1);
    expect(ctrl.sent[0]).toEqual({
      event: 'auth.login',
      payload: {
        username: 'ana',
        password: 'clave con espacios',
      },
    });
    expect(onNativeSubmit.mock.calls[0][0].defaultPrevented).toBe(true);
  });

  it('submits auth.register and transitions to login with prefilled username and cleared password', async () => {
    const user = userEvent.setup();
    const mock = createMockServer();

    render(
      <GameProvider transport={mock}>
        <AuthPanel />
      </GameProvider>,
    );

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));
    await user.type(screen.getByLabelText(/usuario/i), 'carlos_1');
    await user.type(screen.getByLabelText(/contraseña/i), 'secreto123');
    await user.click(screen.getByRole('button', { name: /crear cuenta/i }));

    expect(
      screen.getByRole('tab', { name: /iniciar sesión/i, selected: true }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/usuario/i)).toHaveValue('carlos_1');
    expect(screen.getByLabelText(/contraseña/i)).toHaveValue('');
    expect(screen.getByText(/cuenta creada para carlos_1/i)).toBeInTheDocument();
  });

  it('displays unicast server errors keeping username and clears them when typing', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <AuthPanel />
      </GameProvider>,
    );

    const usernameInput = screen.getByLabelText(/usuario/i);
    const passwordInput = screen.getByLabelText(/contraseña/i);

    await user.type(usernameInput, 'ana');
    await user.type(passwordInput, 'wrongpass');
    await user.click(screen.getByRole('button', { name: /entrar/i }));

    act(() => {
      ctrl.emit({
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 200,
        payload: {
          code: 'INVALID_CREDENTIALS',
          message: 'Usuario o contraseña incorrectos.',
          related_event: 'auth.login',
        },
      });
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      /usuario o contraseña incorrectos/i,
    );
    expect(usernameInput).toHaveValue('ana');

    await user.type(passwordInput, '1');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('disables submission and informs user when connection is not ready', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport('disconnected');

    render(
      <GameProvider transport={ctrl.transport}>
        <AuthPanel />
      </GameProvider>,
    );

    await user.type(screen.getByLabelText(/usuario/i), 'ana');
    await user.type(screen.getByLabelText(/contraseña/i), 'secreto123');

    const submitButton = screen.getByRole('button', { name: /entrar/i });
    expect(submitButton).toBeDisabled();
    expect(screen.getByText(/sin conexión/i)).toBeInTheDocument();
    expect(ctrl.sent).toHaveLength(0);
  });
});
