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

    const loginUser = screen.getByLabelText(/usuario/i);
    await user.type(loginUser, 'ana maria');
    await user.click(screen.getByRole('button', { name: /^entrar$/i }));

    expect(loginUser).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByText(/solo letras, números/i)).toBeInTheDocument();
    expect(screen.getByText(/no puede quedar vacía/i)).toBeInTheDocument();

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
    expect(screen.getByLabelText(/usuario/i)).toHaveValue('');

    await user.type(screen.getByLabelText(/usuario/i), 'carlos_2');
    await user.type(screen.getByLabelText(/^contraseña$/i), '123');
    await user.click(screen.getByRole('button', { name: /crear cuenta/i }));
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByLabelText(/^confirmar contraseña$/i)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByText(/entre 6 y 128 caracteres/i)).toBeInTheDocument();
    expect(screen.getByText(/las contraseñas no coinciden/i)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /iniciar sesión/i }));
    expect(screen.getByLabelText(/usuario/i)).toHaveValue('ana maria');
    expect(screen.getByLabelText(/usuario/i)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByText(/solo letras, números/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveValue('');
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveAttribute(
      'aria-invalid',
      'false',
    );
    expect(screen.queryByText(/no puede quedar vacía/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));
    expect(screen.getByLabelText(/usuario/i)).toHaveValue('carlos_2');
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveValue('123');
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByText(/entre 6 y 128 caracteres/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^confirmar contraseña$/i)).toHaveValue('');
    expect(screen.getByLabelText(/^confirmar contraseña$/i)).toHaveAttribute(
      'aria-invalid',
      'false',
    );
    expect(
      screen.queryByText(/las contraseñas no coinciden/i),
    ).not.toBeInTheDocument();
  });

  it('validates fields onBlur and enforces length limits only in register', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <AuthPanel />
      </GameProvider>,
    );

    const loginUser = screen.getByLabelText(/usuario/i);
    const loginPassword = screen.getByLabelText(/^contraseña$/i);

    await user.type(loginUser, 'ab');
    await user.tab();
    expect(loginUser).toHaveAttribute('aria-invalid', 'false');

    await user.type(loginPassword, '123');
    await user.tab();
    expect(loginPassword).toHaveAttribute('aria-invalid', 'false');

    await user.clear(loginUser);
    await user.type(loginUser, 'ana maria');
    await user.tab();
    expect(loginUser).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/solo letras, números/i)).toBeInTheDocument();

    await user.clear(loginUser);
    await user.type(loginUser, 'ana_99');
    expect(loginUser).toHaveAttribute('aria-invalid', 'false');

    await user.clear(loginPassword);
    await user.type(loginPassword, '   ');
    await user.tab();
    expect(loginPassword).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/no puede quedar vacía/i)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));

    const regUser = screen.getByLabelText(/usuario/i);
    const regPassword = screen.getByLabelText(/^contraseña$/i);

    await user.type(regUser, 'ab');
    await user.tab();
    expect(regUser).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/entre 3 y 24 caracteres/i)).toBeInTheDocument();

    await user.clear(regUser);
    await user.type(regUser, 'a'.repeat(25));
    expect(screen.getByText(/entre 3 y 24 caracteres/i)).toBeInTheDocument();

    await user.clear(regUser);
    await user.type(regUser, 'ana_99');
    expect(regUser).toHaveAttribute('aria-invalid', 'false');

    await user.type(regPassword, '123');
    await user.tab();
    expect(regPassword).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/entre 6 y 128 caracteres/i)).toBeInTheDocument();

    await user.clear(regPassword);
    await user.type(regPassword, 'x'.repeat(129));
    expect(screen.getByText(/entre 6 y 128 caracteres/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /crear cuenta/i }));
    expect(ctrl.sent).toHaveLength(0);
  });

  it('blocks native browser form submission when pressing Enter on invalid inputs', async () => {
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

    await user.type(screen.getByLabelText(/usuario/i), 'ana maria');
    await user.type(screen.getByLabelText(/^contraseña$/i), '   {Enter}');

    expect(onNativeSubmit).not.toHaveBeenCalled();
    expect(ctrl.sent).toHaveLength(0);
    expect(screen.getByText(/solo letras, números/i)).toBeInTheDocument();
    expect(screen.getByText(/no puede quedar vacía/i)).toBeInTheDocument();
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
    const passwordInput = screen.getByLabelText(/^contraseña$/i);

    await user.type(usernameInput, '  ana  ');
    await user.type(passwordInput, 'clave con espacios{Enter}');

    expect(onNativeSubmit).not.toHaveBeenCalled();
    expect(ctrl.sent).toHaveLength(1);
    expect(ctrl.sent[0]).toEqual({
      event: 'auth.login',
      payload: {
        username: 'ana',
        password: 'clave con espacios',
      },
    });
  });

  it('submits auth.register only when confirm password matches and transitions to login', async () => {
    const user = userEvent.setup();
    const mock = createMockServer();

    render(
      <GameProvider transport={mock}>
        <AuthPanel />
      </GameProvider>,
    );

    expect(
      screen.queryByLabelText(/^confirmar contraseña$/i),
    ).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/usuario/i), 'previo');
    await user.type(screen.getByLabelText(/^contraseña$/i), 'clavevieja');

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));
    await user.type(screen.getByLabelText(/usuario/i), 'carlos_1');
    await user.type(screen.getByLabelText(/^contraseña$/i), 'secreto123');

    const confirmInput = screen.getByLabelText(/^confirmar contraseña$/i);
    await user.type(confirmInput, 'distinta');
    await user.tab();

    expect(confirmInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/las contraseñas no coinciden/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /crear cuenta/i }));
    expect(
      screen.getByRole('tab', { name: /crear cuenta/i, selected: true }),
    ).toBeInTheDocument();

    await user.clear(confirmInput);
    await user.type(confirmInput, 'secreto123');
    expect(confirmInput).toHaveAttribute('aria-invalid', 'false');

    await user.click(screen.getByRole('button', { name: /crear cuenta/i }));

    expect(
      screen.getByRole('tab', { name: /iniciar sesión/i, selected: true }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/usuario/i)).toHaveValue('');
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveValue('');
    expect(screen.getByText(/cuenta creada para carlos_1/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/usuario/i), 'carlos_1');
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveValue('');

    await user.type(screen.getByLabelText(/^contraseña$/i), 'otra');
    await user.click(screen.getByRole('button', { name: /^entrar$/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /usuario o contraseña incorrectos/i,
    );

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));
    expect(screen.getByLabelText(/usuario/i)).toHaveValue('');
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveValue('');
    expect(screen.getByLabelText(/^confirmar contraseña$/i)).toHaveValue('');
    expect(screen.getByLabelText(/usuario/i)).toHaveAttribute(
      'aria-invalid',
      'false',
    );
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
    const passwordInput = screen.getByLabelText(/^contraseña$/i);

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
    await user.type(screen.getByLabelText(/^contraseña$/i), 'secreto123');

    const submitButton = screen.getByRole('button', { name: /entrar/i });
    expect(submitButton).toBeDisabled();
    expect(screen.getByText(/sin conexión/i)).toBeInTheDocument();
    expect(ctrl.sent).toHaveLength(0);
  });

  it('toggles password visibility with an eye button and resets visibility on tab switch', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <AuthPanel />
      </GameProvider>,
    );

    const loginPassword = screen.getByLabelText(/^contraseña$/i);
    expect(loginPassword).toHaveAttribute('type', 'password');

    const toggleLogin = screen.getByRole('button', {
      name: /^mostrar contraseña$/i,
    });
    expect(toggleLogin).toHaveAttribute('aria-pressed', 'false');

    await user.click(toggleLogin);
    expect(loginPassword).toHaveAttribute('type', 'text');
    const hideLogin = screen.getByRole('button', {
      name: /^ocultar contraseña$/i,
    });
    expect(hideLogin).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));
    const regPassword = screen.getByLabelText(/^contraseña$/i);
    const regConfirm = screen.getByLabelText(/^confirmar contraseña$/i);
    expect(regPassword).toHaveAttribute('type', 'password');
    expect(regConfirm).toHaveAttribute('type', 'password');

    await user.click(
      screen.getByRole('button', { name: /^mostrar confirmar contraseña$/i }),
    );
    expect(regConfirm).toHaveAttribute('type', 'text');
    expect(regPassword).toHaveAttribute('type', 'password');

    await user.click(screen.getByRole('tab', { name: /iniciar sesión/i }));
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveAttribute(
      'type',
      'password',
    );
  });

  it('skips password visibility buttons during Tab keyboard navigation', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <AuthPanel />
      </GameProvider>,
    );

    const loginUsername = screen.getByLabelText(/usuario/i);
    await user.click(loginUsername);
    await user.tab();
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveFocus();

    await user.tab();
    expect(screen.getByRole('button', { name: /^entrar$/i })).toHaveFocus();

    await user.click(screen.getByRole('tab', { name: /crear cuenta/i }));
    await user.click(screen.getByLabelText(/usuario/i));
    await user.tab();
    expect(screen.getByLabelText(/^contraseña$/i)).toHaveFocus();

    await user.tab();
    expect(screen.getByLabelText(/^confirmar contraseña$/i)).toHaveFocus();

    await user.tab();
    expect(screen.getByRole('button', { name: /crear cuenta/i })).toHaveFocus();
  });
});
