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
    expect(rollBtn).toBeEnabled();
    fireEvent.click(rollBtn);
    expect(onRollDice).toHaveBeenCalledTimes(1);
    activeView.unmount();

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

  it('offers EXIT_ALL and EXIT_ONE_AND_MOVE for 1-2 jailed tokens, and restricts 3 jailed tokens to EXIT_ALL', () => {
    const onJailExitAll = vi.fn();
    const onToggleJailSingleMove = vi.fn();

    const twoInJail = renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [5, 5],
      localTokens: [
        makeToken(0, 'JAIL_RED', -1),
        makeToken(1, 'JAIL_RED', -1),
        makeToken(2, 'TRACK_05', 5),
        makeToken(3, 'TRACK_10', 10),
      ],
      onJailExitAll,
      onToggleJailSingleMove,
    });

    fireEvent.click(
      screen.getByRole('button', { name: /sacar fichas de la cárcel/i }),
    );
    expect(onJailExitAll).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole('button', { name: /sacar 1 y mover otra/i }),
    );
    expect(onToggleJailSingleMove).toHaveBeenCalledTimes(1);
    twoInJail.unmount();

    renderDiceControls({
      turnPhase: 'WAIT_ACTION',
      pendingDice: [5, 5],
      localTokens: [
        makeToken(0, 'JAIL_RED', -1),
        makeToken(1, 'JAIL_RED', -1),
        makeToken(2, 'JAIL_RED', -1),
        makeToken(3, 'TRACK_05', 5),
      ],
    });

    expect(
      screen.getByRole('button', { name: /sacar fichas de la cárcel/i }),
    ).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: /sacar 1 y mover otra/i }),
    ).not.toBeInTheDocument();
  });

  it('lists eligible non-META tokens for crowning on WAIT_CROWN_CHOICE', () => {
    const onCrownToken = vi.fn();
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
      onCrownToken,
    });

    const crownButtons = screen.getAllByRole('button', { name: /coronar ficha/i });
    expect(crownButtons).toHaveLength(3);
    fireEvent.click(crownButtons[1]);
    expect(onCrownToken).toHaveBeenCalledWith(1);
  });

  it('displays move recommendation justification only during local turn', () => {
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
      screen.getByText(/avanza la ficha #1 8 casillas/i),
    ).toBeInTheDocument();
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
      screen.queryByText(/avanza la ficha #1 8 casillas/i),
    ).not.toBeInTheDocument();
  });
});
