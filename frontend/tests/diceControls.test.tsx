import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DiceControls,
  type DiceControlsProps,
} from '../src/components/DiceControls';
import type { TokenSnapshot } from '../src/contracts/events';

function makeToken(
  tokenId: 0 | 1 | 2 | 3,
  nodeId: TokenSnapshot['node_id'],
  stepsFromSalida: number,
): TokenSnapshot {
  return {
    participant_id: 'u-1',
    token_id: tokenId,
    color: 'RED',
    node_id: nodeId,
    steps_from_salida: stepsFromSalida,
  };
}

function renderDiceControls(overrides: Partial<DiceControlsProps> = {}) {
  const props: DiceControlsProps = {
    isConnected: overrides.isConnected ?? true,
    localParticipantId:
      overrides.localParticipantId !== undefined
        ? overrides.localParticipantId
        : 'u-1',
    activeParticipantId:
      overrides.activeParticipantId !== undefined
        ? overrides.activeParticipantId
        : 'u-1',
    activeParticipantName: overrides.activeParticipantName ?? 'ana',
    turnPhase:
      overrides.turnPhase !== undefined ? overrides.turnPhase : 'WAIT_ROLL',
    turnDeadlineMs:
      overrides.turnDeadlineMs !== undefined ? overrides.turnDeadlineMs : null,
    clockOffsetMs: overrides.clockOffsetMs ?? 0,
    pendingDice:
      overrides.pendingDice !== undefined ? overrides.pendingDice : null,
    consecutivePairs: overrides.consecutivePairs ?? 0,
    jailAttemptsLeft: overrides.jailAttemptsLeft ?? 3,
    pendingInitialIds: overrides.pendingInitialIds ?? [],
    initialRolls: overrides.initialRolls ?? {},
    participants: overrides.participants ?? [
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
    localTokens: overrides.localTokens ?? [
      makeToken(0, 'JAIL_RED', -1),
      makeToken(1, 'JAIL_RED', -1),
      makeToken(2, 'JAIL_RED', -1),
      makeToken(3, 'JAIL_RED', -1),
    ],
    jailSingleMoveActive: overrides.jailSingleMoveActive ?? false,
    recommendation: overrides.recommendation ?? null,
    onRollInitial: overrides.onRollInitial ?? vi.fn(),
    onRollDice: overrides.onRollDice ?? vi.fn(),
    onJailExitAll: overrides.onJailExitAll ?? vi.fn(),
    onToggleJailSingleMove: overrides.onToggleJailSingleMove ?? vi.fn(),
    onCrownToken: overrides.onCrownToken ?? vi.fn(),
  };

  return {
    ...render(<DiceControls {...props} />),
    props,
  };
}

describe('components/DiceControls (T036)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('handles initial roll action when pending and shows waiting state with recorded rolls', () => {
    const onRollInitial = vi.fn();
    const pendingView = renderDiceControls({
      turnPhase: 'WAIT_INITIAL_ROLL',
      pendingInitialIds: ['u-1', 'u-2'],
      initialRolls: {},
      onRollInitial,
    });

    const initialBtn = screen.getByRole('button', {
      name: /tirar dado inicial/i,
    });
    expect(initialBtn).toBeEnabled();
    fireEvent.click(initialBtn);
    expect(onRollInitial).toHaveBeenCalledTimes(1);

    pendingView.unmount();

    renderDiceControls({
      turnPhase: 'WAIT_INITIAL_ROLL',
      pendingInitialIds: ['u-2'],
      initialRolls: {
        'u-1': { dice: [5, 4], total: 9, round: 0 },
      },
    });

    expect(
      screen.getByRole('button', { name: /esperando.*jugadores/i }),
    ).toBeDisabled();
    expect(screen.getByRole('listitem')).toHaveTextContent(/ana.*9/i);
  });

  it('enables roll dice only during local WAIT_ROLL turn when connected', () => {
    const onRollDice = vi.fn();
    const activeView = renderDiceControls({
      turnPhase: 'WAIT_ROLL',
      onRollDice,
    });

    const rollBtn = screen.getByRole('button', { name: /lanzar dados/i });
    const region = screen.getByRole('region', { name: /controles de dados/i });
    expect(region.firstElementChild).toBe(rollBtn);
    expect(rollBtn.closest('.tactile-card')).toBeNull();
    expect(rollBtn).toBeEnabled();
    fireEvent.click(rollBtn);
    expect(onRollDice).toHaveBeenCalledTimes(1);
    activeView.unmount();

    const actionPhase = renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [3, 5],
    });
    expect(
      screen.getByRole('button', { name: /lanzar dados/i }),
    ).toBeDisabled();
    actionPhase.unmount();

    const otherTurn = renderDiceControls({
      turnPhase: 'WAIT_ROLL',
      activeParticipantId: 'u-2',
      activeParticipantName: 'luis',
    });
    expect(
      screen.getByRole('button', { name: /lanzar dados/i }),
    ).toBeDisabled();
    expect(screen.getByText(/turno de luis/i)).toBeInTheDocument();
    otherTurn.unmount();

    renderDiceControls({
      turnPhase: 'WAIT_ROLL',
      isConnected: false,
    });
    expect(
      screen.getByRole('button', { name: /lanzar dados/i }),
    ).toBeDisabled();
  });

  it('renders synchronized 60s countdown using clockOffsetMs and highlights <= 10s', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    const { container } = renderDiceControls({
      turnPhase: 'WAIT_ROLL',
      turnDeadlineMs: 160_000,
      clockOffsetMs: 45_000,
    });

    const timer = screen.getByRole('timer');
    expect(timer).toHaveTextContent('15s');
    expect(
      container.querySelector('[data-timer-urgent="true"]'),
    ).toBeNull();

    act(() => {
      vi.advanceTimersByTime(6000);
    });

    expect(timer).toHaveTextContent('9s');
    expect(
      container.querySelector('[data-timer-urgent="true"]'),
    ).not.toBeNull();
  });

  it('renders white sprite dice values, consecutive pairs badge, and jail attempts left', () => {
    const { container } = renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [4, 4],
      consecutivePairs: 2,
      jailAttemptsLeft: 2,
      localTokens: [
        makeToken(0, 'JAIL_RED', -1),
        makeToken(1, 'JAIL_RED', -1),
        makeToken(2, 'JAIL_RED', -1),
        makeToken(3, 'JAIL_RED', -1),
      ],
    });

    const diceNodes = container.querySelectorAll('[data-die-value]');
    expect(diceNodes).toHaveLength(2);
    expect(diceNodes[0]).toHaveAttribute('data-die-value', '4');
    expect(diceNodes[1]).toHaveAttribute('data-die-value', '4');
    expect(screen.getByText(/2 pares seguidos/i)).toBeInTheDocument();
    expect(screen.getByText(/2 intentos restantes/i)).toBeInTheDocument();
  });

  it('guides board interactions via hints without rendering jail or crown buttons inside the panel', () => {
    const twoInJail = renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [5, 5],
      localTokens: [
        makeToken(0, 'JAIL_RED', -1),
        makeToken(1, 'JAIL_RED', -1),
        makeToken(2, 'TRACK_05', 5),
        makeToken(3, 'TRACK_10', 10),
      ],
    });

    expect(
      screen.getByText(/haz clic en la cárcel para sacar tus fichas/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /sacar fichas de la cárcel/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /sacar 1 y mover otra/i }),
    ).not.toBeInTheDocument();
    twoInJail.unmount();

    renderDiceControls({
      turnPhase: 'WAIT_CROWN_CHOICE',
      pendingDice: [3, 3],
      consecutivePairs: 3,
      localTokens: [
        makeToken(0, 'JAIL_RED', -1),
        makeToken(1, 'TRACK_12', 12),
        makeToken(2, 'HOME_RED_4', 68),
        makeToken(3, 'META', 71),
      ],
    });

    expect(
      screen.getByText(/haz clic en una de tus fichas en el tablero/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /coronar ficha/i }),
    ).not.toBeInTheDocument();
  });
  it('shows move recommendation only when requested via button during local turn', () => {
    const localRec = renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [3, 5],
      recommendation: {
        recommendation_id: 'rec-1',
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

    expect(
      screen.queryByText(/mueve la ficha marcada 8 casillas hacia adelante/i),
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /sugerir mejor jugada/i }),
    );
    expect(
      screen.getByText(/mueve la ficha marcada 8 casillas hacia adelante/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/#1|TRACK_08|casilla 08/i)).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /ocultar sugerencia/i }),
    );
    expect(
      screen.queryByText(/mueve la ficha marcada 8 casillas hacia adelante/i),
    ).not.toBeInTheDocument();
    localRec.unmount();

    renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      activeParticipantId: 'u-2',
      activeParticipantName: 'luis',
      recommendation: {
        recommendation_id: 'rec-1',
        dice: [3, 5],
        action_kind: 'MOVE_SUM',
        suggested_moves: [],
        justification: 'Avanza la ficha #1 8 casillas.',
      },
    });

    expect(
      screen.queryByRole('button', { name: /sugerir mejor jugada/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/mueve la ficha marcada 8 casillas/i),
    ).not.toBeInTheDocument();
  });

  it('shows starter jail prompt without panel button when 4 tokens are in jail with a pair', () => {
    renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [4, 4],
    });

    expect(
      screen.getByText(/¡sacaste par! saca tus fichas de la cárcel para empezar\./i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /sacar fichas de la cárcel/i }),
    ).not.toBeInTheDocument();
  });

  it('displays split move recommendation steps without token or cell numbers', () => {
    renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [5, 2],
      recommendation: {
        recommendation_id: 'rec-split',
        dice: [5, 2],
        action_kind: 'MOVE_SPLIT',
        suggested_moves: [
          { token_id: 0, from_node_id: 'TRACK_00', to_node_id: 'TRACK_05', steps: 5 },
          { token_id: 1, from_node_id: 'TRACK_00', to_node_id: 'TRACK_02', steps: 2 },
        ],
        justification: 'legacy',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /sugerir mejor jugada/i }));
    expect(
      screen.getByText(/mueve una ficha marcada 5 casillas y la otra 2 casillas hacia adelante./i),
    ).toBeInTheDocument();
  });

  it('displays JAIL_EXIT_ONE_AND_MOVE recommendation steps ignoring the 0-step jail exit entry', () => {
    renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [3, 3],
      recommendation: {
        recommendation_id: 'rec-jail-one',
        dice: [3, 3],
        action_kind: 'JAIL_EXIT_ONE_AND_MOVE',
        suggested_moves: [
          { token_id: 0, from_node_id: 'JAIL_GREEN', to_node_id: 'TRACK_51', steps: 0 },
          { token_id: 1, from_node_id: 'TRACK_55', to_node_id: 'TRACK_58', steps: 3 },
        ],
        justification: 'Saca 1 ficha de la cárcel y avanza la ficha #2 hasta TRACK_58.',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /sugerir mejor jugada/i }));
    expect(
      screen.getByText(/saca una ficha de la cárcel y mueve la ficha marcada 3 casillas hacia adelante\./i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/por qué: saca 1 ficha de la cárcel y avanza la ficha a un seguro\./i),
    ).toBeInTheDocument();
  });

  it('formats tactical recommendation justification in friendly natural language without raw node IDs', () => {
    renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [2, 3],
      recommendation: {
        recommendation_id: 'rec-safe',
        dice: [2, 3],
        action_kind: 'MOVE_SUM',
        suggested_moves: [
          { token_id: 0, from_node_id: 'TRACK_02', to_node_id: 'TRACK_07', steps: 5 },
        ],
        justification: 'Protege la ficha #1 en zona segura (TRACK_07) evitando amenaza rival.',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /sugerir mejor jugada/i }));
    expect(
      screen.getByText(/por qué: protege la ficha en zona segura evitando amenaza rival\./i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/TRACK_07|#1/)).not.toBeInTheDocument();
  });
});
