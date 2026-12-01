import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type {
  ClientToServerEnvelope,
  ParticipantInfo,
  RoomStatus,
  ServerToClientEnvelope,
} from '../src/contracts/events';
import { createMockServer } from '../src/services/mockServer';
import type { ConnectionStatus, GameTransport } from '../src/services/wsClient';
import { GameProvider } from '../src/state/gameStore';
import { LobbyPanel } from '../src/components/LobbyPanel';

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

function authenticateClient(
  ctrl: ReturnType<typeof createControlledTransport>,
  userId = 'u-1',
  username = 'ana',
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

function emitRoomState(
  ctrl: ReturnType<typeof createControlledTransport>,
  participants: ParticipantInfo[],
  hostUserId: string | null,
  status: RoomStatus = 'WAITING',
  locked = status !== 'WAITING',
) {
  act(() => {
    ctrl.emit({
      event: 'room.state_updated',
      delivery: 'broadcast',
      timestamp_ms: 200,
      room_id: 'global',
      payload: {
        status,
        locked,
        host_user_id: hostUserId,
        participants,
      },
    });
  });
}

describe('components/LobbyPanel (T024)', () => {
  it('allows authenticated player to join the room and displays host badge via mock server', async () => {
    const user = userEvent.setup();
    const mock = createMockServer();

    render(
      <GameProvider transport={mock}>
        <LobbyPanel />
      </GameProvider>,
    );

    act(() => {
      mock.send({
        event: 'auth.register',
        request_id: 'r-1',
        payload: { username: 'ana', password: 'secreto123' },
      });
      mock.send({
        event: 'auth.login',
        request_id: 'r-2',
        payload: { username: 'ana', password: 'secreto123' },
      });
    });

    const joinButton = screen.getByRole('button', { name: /entrar a la sala/i });
    expect(joinButton).toBeEnabled();
    expect(screen.queryByText(/jugador conectado/i)).not.toBeInTheDocument();
    expect(screen.getByText(/la mesa está libre/i)).toBeInTheDocument();

    await user.click(joinButton);

    expect(
      screen.queryByRole('button', { name: /entrar a la sala/i }),
    ).not.toBeInTheDocument();

    const list = screen.getByRole('list', { name: /participantes/i });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(/ana/i);
    expect(items[0]).toHaveTextContent(/anfitrión/i);
    expect(items[0]).toHaveTextContent(/tú/i);
    expect(items[0]).toHaveTextContent(/sin color/i);
    expect(items[0]).not.toHaveAttribute('data-color');
  });

  it('updates participants in real time showing colors, host badge, bot badge and connection state', () => {
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-2', 'carlos');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: 'BLUE',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'bot-1',
          display_name: 'Bot Amarillo',
          is_bot: true,
          color: 'YELLOW',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    const list = screen.getByRole('list', { name: /participantes/i });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);

    expect(items[0]).toHaveTextContent(/ana/i);
    expect(items[0]).toHaveTextContent(/rojo/i);
    expect(items[0]).toHaveTextContent(/anfitrión/i);
    expect(items[0]).toHaveAttribute('data-color', 'RED');

    expect(items[1]).toHaveTextContent(/carlos/i);
    expect(items[1]).toHaveTextContent(/azul/i);
    expect(items[1]).toHaveTextContent(/tú/i);
    expect(items[1]).not.toHaveTextContent(/anfitrión/i);
    expect(items[1]).toHaveAttribute('data-color', 'BLUE');

    expect(items[2]).toHaveTextContent(/bot amarillo/i);
    expect(items[2]).toHaveTextContent(/bot/i);
    expect(items[2]).toHaveAttribute('data-color', 'YELLOW');
  });

  it('sends room.select_color for free colors and disables colors taken by others', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-2', 'carlos');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: 'BLUE',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    const colorGroup = screen.getByRole('group', { name: /selector de color/i });
    const redButton = within(colorGroup).getByRole('button', { name: /rojo/i });
    const blueButton = within(colorGroup).getByRole('button', { name: /azul/i });
    const greenButton = within(colorGroup).getByRole('button', { name: /verde/i });

    expect(redButton).toBeDisabled();
    expect(blueButton).toHaveAttribute('aria-pressed', 'true');
    expect(greenButton).toBeEnabled();
    expect(greenButton).toHaveAttribute('aria-pressed', 'false');

    await user.click(greenButton);

    expect(ctrl.sent).toHaveLength(1);
    expect(ctrl.sent[0]).toMatchObject({
      event: 'room.select_color',
      room_id: 'global',
      payload: { color: 'GREEN' },
    });
  });

  it('enables start match only for host when 2 to 4 players have unique colors', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-1', 'ana');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    const startWithOne = screen.getByRole('button', {
      name: /iniciar partida/i,
    });
    expect(startWithOne).toBeDisabled();
    expect(screen.getByText(/al menos 2 participantes/i)).toBeInTheDocument();

    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: null,
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    expect(screen.getByRole('button', { name: /iniciar partida/i })).toBeDisabled();
    expect(screen.getByText(/todos.*elegir un color/i)).toBeInTheDocument();

    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: 'YELLOW',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    const readyStartButton = screen.getByRole('button', {
      name: /iniciar partida/i,
    });
    expect(readyStartButton).toBeEnabled();

    await user.click(readyStartButton);

    expect(ctrl.sent).toHaveLength(1);
    expect(ctrl.sent[0]).toMatchObject({
      event: 'room.start_match',
      room_id: 'global',
      payload: {},
    });
  });

  it('sends room.leave when participant leaves waiting room', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-1', 'ana');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    await user.click(screen.getByRole('button', { name: /salir de la sala/i }));

    expect(ctrl.sent).toHaveLength(1);
    expect(ctrl.sent[0]).toMatchObject({
      event: 'room.leave',
      room_id: 'global',
      payload: {},
    });
  });

  it('prevents non-host from starting match and updates immediately on host reassignment', () => {
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-2', 'carlos');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: 'BLUE',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-3',
          display_name: 'sofia',
          is_bot: false,
          color: 'GREEN',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    expect(
      screen.queryByRole('button', { name: /iniciar partida/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/esperando a que el anfitrión/i)).toBeInTheDocument();

    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: 'BLUE',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-3',
          display_name: 'sofia',
          is_bot: false,
          color: 'GREEN',
          connection_status: 'CONNECTED',
        },
      ],
      'u-2',
    );

    const list = screen.getByRole('list', { name: /participantes/i });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(/carlos/i);
    expect(items[0]).toHaveTextContent(/anfitrión/i);
    expect(
      screen.getByRole('button', { name: /iniciar partida/i }),
    ).toBeEnabled();
  });

  it('blocks joining when room is locked or full and informs the player clearly', () => {
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-5', 'diana');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: 'YELLOW',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
      'IN_PROGRESS',
      true,
    );

    expect(
      screen.getByRole('button', { name: /entrar a la sala/i }),
    ).toBeDisabled();
    expect(screen.getByText(/partida en curso/i)).toBeInTheDocument();

    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: 'YELLOW',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-3',
          display_name: 'sofia',
          is_bot: false,
          color: 'BLUE',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-4',
          display_name: 'mateo',
          is_bot: false,
          color: 'GREEN',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
      'WAITING',
      false,
    );

    expect(
      screen.getByRole('button', { name: /entrar a la sala/i }),
    ).toBeDisabled();
    expect(screen.getByText(/sala está llena/i)).toBeInTheDocument();
  });

  it('displays unicast server errors without losing room participants and clears error on next action', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-2', 'carlos');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: null,
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    act(() => {
      ctrl.emit({
        event: 'server.error',
        delivery: 'unicast',
        timestamp_ms: 250,
        payload: {
          code: 'COLOR_TAKEN',
          message: 'Ese color ya fue seleccionado por otro jugador.',
          related_event: 'room.select_color',
        },
      });
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      /ese color ya fue seleccionado/i,
    );
    expect(
      within(screen.getByRole('list', { name: /participantes/i })).getAllByRole(
        'listitem',
      ),
    ).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: /verde/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('disables lobby actions and shows warning when connection is lost', () => {
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-1', 'ana');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'u-2',
          display_name: 'carlos',
          is_bot: false,
          color: 'YELLOW',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    act(() => {
      ctrl.setStatus('disconnected');
    });

    expect(screen.getByText(/sin conexión/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /iniciar partida/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /salir de la sala/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /azul/i })).toBeDisabled();
    expect(ctrl.sent).toHaveLength(0);
  });

  it('displays room host and active players before joining without duplicating current username', () => {
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-2', 'vortex');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'GREEN',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'bot-1',
          display_name: 'Bot Rojo',
          is_bot: true,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    expect(screen.queryByText(/jugador conectado/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/vortex/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/anfitrión/i)).toBeInTheDocument();
    expect(screen.getByText(/ana/i)).toBeInTheDocument();
    expect(screen.getByText(/bot rojo/i)).toBeInTheDocument();
    expect(screen.getAllByText(/disponible/i)).toHaveLength(2);
  });

  it('allows host to add and remove bots, hides bot controls from non-hosts, and enforces capacity/lock', async () => {
    const user = userEvent.setup();
    const ctrl = createControlledTransport();

    render(
      <GameProvider transport={ctrl.transport}>
        <LobbyPanel />
      </GameProvider>,
    );

    authenticateClient(ctrl, 'u-1', 'ana');
    emitRoomState(
      ctrl,
      [
        {
          participant_id: 'u-1',
          display_name: 'ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'bot-1',
          display_name: 'Bot Amarillo',
          is_bot: true,
          color: 'YELLOW',
          connection_status: 'CONNECTED',
        },
      ],
      'u-1',
    );

    await user.click(screen.getByRole('button', { name: /agregar bot/i }));
    expect(ctrl.sent[0]).toMatchObject({
      event: 'room.add_bot',
      room_id: 'global',
      payload: {},
    });

    await user.click(
      screen.getByRole('button', { name: /quitar bot bot amarillo/i }),
    );
    expect(ctrl.sent[1]).toMatchObject({
      event: 'room.remove_bot',
      room_id: 'global',
      payload: { participant_id: 'bot-1' },
    });

    // Con 4 participantes, Agregar Bot queda deshabilitado
    emitRoomState(
      ctrl,
      [
        { participant_id: 'u-1', display_name: 'ana', is_bot: false, color: 'RED', connection_status: 'CONNECTED' },
        { participant_id: 'bot-1', display_name: 'Bot Amarillo', is_bot: true, color: 'YELLOW', connection_status: 'CONNECTED' },
        { participant_id: 'bot-2', display_name: 'Bot Azul', is_bot: true, color: 'BLUE', connection_status: 'CONNECTED' },
        { participant_id: 'bot-3', display_name: 'Bot Verde', is_bot: true, color: 'GREEN', connection_status: 'CONNECTED' },
      ],
      'u-1',
    );
    expect(screen.getByRole('button', { name: /agregar bot/i })).toBeDisabled();

    // Si otro usuario no es anfitrión, no ve botones de agregar ni quitar bots
    authenticateClient(ctrl, 'u-2', 'carlos');
    emitRoomState(
      ctrl,
      [
        { participant_id: 'u-1', display_name: 'ana', is_bot: false, color: 'RED', connection_status: 'CONNECTED' },
        { participant_id: 'u-2', display_name: 'carlos', is_bot: false, color: 'BLUE', connection_status: 'CONNECTED' },
        { participant_id: 'bot-1', display_name: 'Bot Amarillo', is_bot: true, color: 'YELLOW', connection_status: 'CONNECTED' },
      ],
      'u-1',
    );
    expect(screen.queryByRole('button', { name: /agregar bot/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /quitar bot/i })).not.toBeInTheDocument();
  });

  it('starts a 1 human + 1 bot match end-to-end via createMockServer', async () => {
    const user = userEvent.setup();
    const server = createMockServer({ rollDice: () => [5, 2] });

    render(
      <GameProvider transport={server}>
        <LobbyPanel />
      </GameProvider>,
    );

    act(() => {
      server.send({
        event: 'auth.register',
        request_id: 'r-1',
        payload: { username: 'ana', password: 'secreto123' },
      });
      server.send({
        event: 'auth.login',
        request_id: 'r-2',
        payload: { username: 'ana', password: 'secreto123' },
      });
    });

    await user.click(screen.getByRole('button', { name: /entrar a la sala/i }));

    const colorGroup = screen.getByRole('group', { name: /selector de color/i });
    await user.click(within(colorGroup).getByRole('button', { name: /rojo/i }));

    await user.click(screen.getByRole('button', { name: /agregar bot/i }));
    expect(screen.getAllByText(/bot amarillo/i).length).toBeGreaterThanOrEqual(1);

    const startButton = screen.getByRole('button', { name: /iniciar partida/i });
    expect(startButton).toBeEnabled();
    await user.click(startButton);

    expect(startButton).toBeDisabled();
    expect(screen.getByRole('button', { name: /agregar bot/i })).toBeDisabled();
  });
});
