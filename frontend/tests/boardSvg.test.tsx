import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BoardSvg, type BoardSvgProps } from '../src/components/BoardSvg';
import {
  resetDicePreloadForTests,
  rollingDiceSprite,
  whiteDiceSprite,
} from '../src/components/diceAssets';
import {
  BOARD_LAYOUT,
  BOARD_VIEWBOX_SIZE,
  getTokenPosition,
} from '../src/contracts/boardLayout';
import type {
  NodeId,
  PlayerColor,
  TokenId,
  TokenSnapshot,
} from '../src/contracts/events';

function makeToken(
  participantId: string,
  color: PlayerColor,
  tokenId: TokenId,
  nodeId: NodeId,
  stepsFromSalida: number,
): TokenSnapshot {
  return {
    participant_id: participantId,
    token_id: tokenId,
    color,
    node_id: nodeId,
    steps_from_salida: stepsFromSalida,
  };
}

function makeFullJailTokens(): TokenSnapshot[] {
  const players: Array<{ id: string; color: PlayerColor }> = [
    { id: 'p-red', color: 'RED' },
    { id: 'p-yellow', color: 'YELLOW' },
    { id: 'p-blue', color: 'BLUE' },
    { id: 'p-green', color: 'GREEN' },
  ];
  return players.flatMap(({ id, color }) =>
    ([0, 1, 2, 3] as const).map((tokenId) =>
      makeToken(id, color, tokenId, `JAIL_${color}` as NodeId, -1),
    ),
  );
}

function renderBoard(overrides: Partial<BoardSvgProps> = {}) {
  const onMoveTokens = overrides.onMoveTokens ?? vi.fn();
  const onJailExitAll = overrides.onJailExitAll ?? vi.fn();
  const onJailSingleMove = overrides.onJailSingleMove ?? vi.fn();
  const onCrownToken = overrides.onCrownToken ?? vi.fn();

  const result = render(
    <BoardSvg
      tokens={overrides.tokens ?? []}
      participants={overrides.participants}
      localParticipantId={
        overrides.localParticipantId !== undefined
          ? overrides.localParticipantId
          : 'p-red'
      }
      activeParticipantId={
        overrides.activeParticipantId !== undefined
          ? overrides.activeParticipantId
          : 'p-red'
      }
      activeColor={
        overrides.activeColor !== undefined ? overrides.activeColor : 'RED'
      }
      turnPhase={
        overrides.turnPhase !== undefined ? overrides.turnPhase : 'WAIT_ACTION'
      }
      pendingDice={
        overrides.pendingDice !== undefined ? overrides.pendingDice : [3, 5]
      }
      recommendedMoves={overrides.recommendedMoves}
      jailSingleMoveDie={overrides.jailSingleMoveDie}
      diceOverlay={overrides.diceOverlay}
      diceOverlayColor={overrides.diceOverlayColor}
      isDiceRolling={overrides.isDiceRolling}
      onMoveTokens={onMoveTokens}
      onJailExitAll={onJailExitAll}
      onJailSingleMove={onJailSingleMove}
      onCrownToken={onCrownToken}
    />,
  );

  const svg = result.container.querySelector('svg');
  if (svg) {
    svg.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: BOARD_VIEWBOX_SIZE,
      bottom: BOARD_VIEWBOX_SIZE,
      width: BOARD_VIEWBOX_SIZE,
      height: BOARD_VIEWBOX_SIZE,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
  }

  return {
    ...result,
    svg,
    onMoveTokens,
    onJailExitAll,
    onJailSingleMove,
    onCrownToken,
  };
}

function parseSvgTranslate(transform: string | null): { x: number; y: number } {
  if (!transform) {
    return { x: Number.NaN, y: Number.NaN };
  }
  const match = /translate\(\s*([-\d.]+)[,\s]+([-\d.]+)\s*\)/.exec(transform);
  if (!match) {
    return { x: Number.NaN, y: Number.NaN };
  }
  return { x: Number(match[1]), y: Number(match[2]) };
}

describe('components/BoardSvg (T035)', () => {
  it('renders the 800x800 SVG board with all 101 nodes properly categorized', () => {
    const { container, svg } = renderBoard({ tokens: makeFullJailTokens() });

    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('viewBox')).toBe('0 0 800 800');
    expect(container.querySelectorAll('[data-node-id]')).toHaveLength(101);
    expect(container.querySelectorAll('[data-node-kind="JAIL"]')).toHaveLength(4);
    expect(container.querySelectorAll('[data-node-kind="SALIDA"]')).toHaveLength(4);
    expect(container.querySelectorAll('[data-node-kind="SEGURO"]')).toHaveLength(8);
    expect(container.querySelectorAll('[data-node-kind="HOME_LANE"]')).toHaveLength(28);
    expect(container.querySelectorAll('[data-node-kind="META"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-node-kind="ORDINARY"]')).toHaveLength(56);
    expect(container.querySelectorAll('[data-token-key]')).toHaveLength(16);
  });

  it('positions stacked tokens via getTokenPosition without overlapping on shared cells', () => {
    const tokens: TokenSnapshot[] = [
      makeToken('p-red', 'RED', 0, 'TRACK_07', 7),
      makeToken('p-blue', 'BLUE', 1, 'TRACK_07', 41),
      makeToken('p-red', 'RED', 1, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 2, 'JAIL_RED', -1),
      makeToken('p-yellow', 'YELLOW', 0, 'META', 71),
      makeToken('p-green', 'GREEN', 3, 'META', 71),
    ];
    const { container } = renderBoard({ tokens });

    const redOnSafe = parseSvgTranslate(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('transform') ?? null,
    );
    const blueOnSafe = parseSvgTranslate(
      container.querySelector('[data-token-key="p-blue-1"]')?.getAttribute('transform') ?? null,
    );
    expect(redOnSafe).toEqual(getTokenPosition('TRACK_07', 0, 2, 0));
    expect(blueOnSafe).toEqual(getTokenPosition('TRACK_07', 1, 2, 1));
    expect(Math.hypot(redOnSafe.x - blueOnSafe.x, redOnSafe.y - blueOnSafe.y)).toBeGreaterThan(10);

    const yellowInMeta = parseSvgTranslate(
      container.querySelector('[data-token-key="p-yellow-0"]')?.getAttribute('transform') ?? null,
    );
    const greenInMeta = parseSvgTranslate(
      container.querySelector('[data-token-key="p-green-3"]')?.getAttribute('transform') ?? null,
    );
    expect(yellowInMeta).toEqual(getTokenPosition('META', 0, 2, 0));
    expect(greenInMeta).toEqual(getTokenPosition('META', 1, 2, 3));
    expect(Math.hypot(yellowInMeta.x - greenInMeta.x, yellowInMeta.y - greenInMeta.y)).toBeGreaterThan(15);
  });

  it('prevents selection and moves outside local player turn or in non-action phases', () => {
    const tokens = [makeToken('p-red', 'RED', 0, 'TRACK_00', 0)];

    const notMyTurn = renderBoard({
      tokens,
      localParticipantId: 'p-red',
      activeParticipantId: 'p-blue',
      activeColor: 'BLUE',
      turnPhase: 'WAIT_ACTION',
      pendingDice: [3, 5],
    });
    const opponentTurnToken = notMyTurn.container.querySelector('[data-token-key="p-red-0"]')!;
    fireEvent.click(opponentTurnToken);
    expect(notMyTurn.container.querySelectorAll('[data-valid-target="true"]')).toHaveLength(0);
    expect(notMyTurn.onMoveTokens).not.toHaveBeenCalled();

    for (const phase of ['WAIT_ROLL', 'WAIT_INITIAL_ROLL', null] as const) {
      const inactivePhase = renderBoard({
        tokens,
        turnPhase: phase,
        pendingDice: null,
      });
      fireEvent.click(inactivePhase.container.querySelector('[data-token-key="p-red-0"]')!);
      expect(inactivePhase.container.querySelectorAll('[data-valid-target="true"]')).toHaveLength(0);
      expect(inactivePhase.onMoveTokens).not.toHaveBeenCalled();
    }
  });

  it('highlights valid targets on click and commits MOVE_SUM or forced MOVE_SINGLE on destination click', () => {
    const onlyActiveToken = [
      makeToken('p-red', 'RED', 0, 'TRACK_00', 0),
      makeToken('p-red', 'RED', 1, 'JAIL_RED', -1),
    ];

    const sumCase = renderBoard({ tokens: onlyActiveToken, pendingDice: [3, 5] });
    fireEvent.click(sumCase.container.querySelector('[data-token-key="p-red-0"]')!);

    const validTargets = Array.from(
      sumCase.container.querySelectorAll('[data-valid-target="true"]'),
    ).map((el) => el.getAttribute('data-node-id'));
    // Al haber una sola ficha en juego y ser legal la suma 3+5=8, está forzado a mover ambos dados
    expect(validTargets.sort()).toEqual(['TRACK_08']);

    fireEvent.click(sumCase.container.querySelector('[data-valid-target="true"][data-node-id="TRACK_08"]')!);
    expect(sumCase.onMoveTokens).toHaveBeenCalledTimes(1);
    expect(sumCase.onMoveTokens).toHaveBeenCalledWith([
      { token_id: 0, to_node_id: 'TRACK_08' },
    ]);

    // Excepción de exceso a META: ficha en HOME_RED_5 (paso 69). Con dados [2, 5], 69+7 se pasa, pero 69+2 llega a META
    const overshootingTokens = [
      makeToken('p-red', 'RED', 0, 'HOME_RED_5', 69),
      makeToken('p-red', 'RED', 1, 'JAIL_RED', -1),
    ];
    const singleOnlyCase = renderBoard({ tokens: overshootingTokens, pendingDice: [2, 5] });
    fireEvent.click(singleOnlyCase.container.querySelector('[data-token-key="p-red-0"]')!);

    const singleTargets = Array.from(
      singleOnlyCase.container.querySelectorAll('[data-valid-target="true"]'),
    ).map((el) => el.getAttribute('data-node-id'));
    expect(singleTargets).toEqual(['META']);

    fireEvent.click(singleOnlyCase.container.querySelector('[data-valid-target="true"][data-node-id="META"]')!);
    expect(singleOnlyCase.onMoveTokens).toHaveBeenCalledTimes(1);
    expect(singleOnlyCase.onMoveTokens).toHaveBeenCalledWith([
      { token_id: 0, to_node_id: 'META' },
    ]);
  });

  it('supports drag and drop onto valid target nodes and cancels cleanly when dropped outside', () => {
    const tokens = [makeToken('p-red', 'RED', 0, 'TRACK_00', 0)];
    const { container, svg, onMoveTokens } = renderBoard({
      tokens,
      pendingDice: [2, 4],
    });

    const tokenEl = container.querySelector('[data-token-key="p-red-0"]')!;
    const startPos = getTokenPosition('TRACK_00', 0, 1, 0);
    const validTargetPos = BOARD_LAYOUT.TRACK_06;

    fireEvent.pointerDown(tokenEl, {
      clientX: startPos.x,
      clientY: startPos.y,
      pointerId: 1,
    });
    fireEvent.pointerMove(svg!, {
      clientX: 15,
      clientY: 15,
      pointerId: 1,
    });
    fireEvent.pointerUp(svg!, {
      clientX: 15,
      clientY: 15,
      pointerId: 1,
    });
    expect(onMoveTokens).not.toHaveBeenCalled();

    fireEvent.pointerDown(tokenEl, {
      clientX: startPos.x,
      clientY: startPos.y,
      pointerId: 2,
    });
    fireEvent.pointerMove(svg!, {
      clientX: validTargetPos.x + 8,
      clientY: validTargetPos.y - 6,
      pointerId: 2,
    });
    expect(
      container.querySelector('[data-drop-active="true"]')?.getAttribute('data-node-id'),
    ).toBe('TRACK_06');

    fireEvent.pointerUp(svg!, {
      clientX: validTargetPos.x + 8,
      clientY: validTargetPos.y - 6,
      pointerId: 2,
    });
    expect(onMoveTokens).toHaveBeenCalledTimes(1);
    expect(onMoveTokens).toHaveBeenCalledWith([
      { token_id: 0, to_node_id: 'TRACK_06' },
    ]);
  });

  it('stages split die move for second distinct token, supports Escape/cancel, and allows optional single-die confirm', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'TRACK_00', 0),
      makeToken('p-red', 'RED', 1, 'TRACK_10', 10),
    ];
    const { container, onMoveTokens } = renderBoard({
      tokens,
      pendingDice: [3, 5],
    });

    fireEvent.click(container.querySelector('[data-token-key="p-red-0"]')!);
    fireEvent.click(container.querySelector('[data-valid-target="true"][data-node-id="TRACK_03"]')!);

    expect(onMoveTokens).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('data-token-staged'),
    ).toBe('true');

    fireEvent.click(container.querySelector('[data-token-key="p-red-0"]')!);
    expect(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('data-token-staged'),
    ).not.toBe('true');

    fireEvent.click(container.querySelector('[data-token-key="p-red-0"]')!);
    fireEvent.click(container.querySelector('[data-valid-target="true"][data-node-id="TRACK_03"]')!);
    expect(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('data-token-staged'),
    ).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('data-token-staged'),
    ).not.toBe('true');

    fireEvent.click(container.querySelector('[data-token-key="p-red-0"]')!);
    fireEvent.click(container.querySelector('[data-valid-target="true"][data-node-id="TRACK_03"]')!);

    fireEvent.click(container.querySelector('[data-token-key="p-red-1"]')!);
    const splitTargets = Array.from(
      container.querySelectorAll('[data-valid-target="true"]'),
    ).map((el) => el.getAttribute('data-node-id'));
    expect(splitTargets).toEqual(['TRACK_15']);

    fireEvent.click(container.querySelector('[data-valid-target="true"][data-node-id="TRACK_15"]')!);
    expect(onMoveTokens).toHaveBeenCalledTimes(1);
    expect(onMoveTokens).toHaveBeenCalledWith([
      { token_id: 0, to_node_id: 'TRACK_03' },
      { token_id: 1, to_node_id: 'TRACK_15' },
    ]);
  });

  it('ignores jail/META tokens during normal movement, deduplicates doubles, and requires exact count to reach META', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 1, 'META', 71),
      makeToken('p-red', 'RED', 2, 'TRACK_00', 0),
      makeToken('p-red', 'RED', 3, 'HOME_RED_5', 69),
    ];

    const doubles = renderBoard({ tokens, pendingDice: [4, 4] });
    fireEvent.click(doubles.container.querySelector('[data-token-key="p-red-0"]')!);
    fireEvent.click(doubles.container.querySelector('[data-token-key="p-red-1"]')!);
    expect(doubles.container.querySelectorAll('[data-valid-target="true"]')).toHaveLength(0);

    fireEvent.click(doubles.container.querySelector('[data-token-key="p-red-2"]')!);
    const doubleTargets = Array.from(
      doubles.container.querySelectorAll('[data-valid-target="true"]'),
    ).map((el) => el.getAttribute('data-node-id'));
    expect(doubleTargets.sort()).toEqual(['TRACK_04', 'TRACK_08']);

    const exactMetaTokens = [
      makeToken('p-red', 'RED', 0, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 1, 'META', 71),
      makeToken('p-red', 'RED', 2, 'META', 71),
      makeToken('p-red', 'RED', 3, 'HOME_RED_5', 69),
    ];
    const exactMeta = renderBoard({ tokens: exactMetaTokens, pendingDice: [5, 2] });
    fireEvent.click(exactMeta.container.querySelector('[data-token-key="p-red-3"]')!);
    const metaTargets = Array.from(
      exactMeta.container.querySelectorAll('[data-valid-target="true"]'),
    ).map((el) => el.getAttribute('data-node-id'));
    expect(metaTargets).toEqual(['META']);

    fireEvent.click(exactMeta.container.querySelector('[data-valid-target="true"][data-node-id="META"]')!);
    expect(exactMeta.onMoveTokens).toHaveBeenCalledWith([
      { token_id: 3, to_node_id: 'META' },
    ]);
  });

  it('handles jailSingleMoveDie and WAIT_CROWN_CHOICE token selection', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 1, 'TRACK_12', 12),
      makeToken('p-red', 'RED', 2, 'META', 71),
    ];

    const jailChoiceView = renderBoard({
      tokens,
      turnPhase: 'WAIT_ACTION',
      pendingDice: [5, 5],
      jailSingleMoveDie: 5,
    });
    fireEvent.click(jailChoiceView.container.querySelector('[data-token-key="p-red-0"]')!);
    expect(jailChoiceView.container.querySelectorAll('[data-valid-target="true"]')).toHaveLength(0);

    fireEvent.click(jailChoiceView.container.querySelector('[data-token-key="p-red-1"]')!);
    const jailMoveTargets = Array.from(
      jailChoiceView.container.querySelectorAll('[data-valid-target="true"]'),
    ).map((el) => el.getAttribute('data-node-id'));
    expect(jailMoveTargets).toEqual(['TRACK_17']);

    fireEvent.click(
      jailChoiceView.container.querySelector('[data-valid-target="true"][data-node-id="TRACK_17"]')!,
    );
    expect(jailChoiceView.onJailSingleMove).toHaveBeenCalledTimes(1);
    expect(jailChoiceView.onJailSingleMove).toHaveBeenCalledWith({
      token_id: 1,
      to_node_id: 'TRACK_17',
    });
    expect(jailChoiceView.onMoveTokens).not.toHaveBeenCalled();

    const crownView = renderBoard({
      tokens,
      turnPhase: 'WAIT_CROWN_CHOICE',
      pendingDice: [2, 2],
    });
    fireEvent.click(crownView.container.querySelector('[data-token-key="p-red-2"]')!);
    expect(crownView.onCrownToken).not.toHaveBeenCalled();

    fireEvent.click(crownView.container.querySelector('[data-token-key="p-red-0"]')!);
    expect(crownView.onCrownToken).toHaveBeenCalledWith(0);

    fireEvent.click(crownView.container.querySelector('[data-token-key="p-red-1"]')!);
    expect(crownView.onCrownToken).toHaveBeenCalledWith(1);
  });

  it('renders exactly 1 die in board overlay during single die roll in final stretch', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'META', 71),
      makeToken('p-red', 'RED', 1, 'META', 71),
      makeToken('p-red', 'RED', 2, 'META', 71),
      makeToken('p-red', 'RED', 3, 'HOME_RED_3', 67),
    ];
    const { container } = renderBoard({
      tokens,
      activeColor: 'RED',
      activeParticipantId: 'p-red',
      localParticipantId: 'p-red',
      turnPhase: 'WAIT_ACTION',
      isDiceRolling: true,
      diceOverlay: [4],
    });

    const diceElements = container.querySelectorAll('[class*="boardDie"]');
    expect(diceElements).toHaveLength(1);
  });

  it('highlights recommended move token and destination without blocking other valid moves', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'TRACK_00', 0),
      makeToken('p-red', 'RED', 1, 'TRACK_10', 10),
    ];
    const { container, onMoveTokens } = renderBoard({
      tokens,
      pendingDice: [3, 5],
      recommendedMoves: [{ token_id: 0, to_node_id: 'TRACK_08' }],
    });

    expect(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('data-token-recommended'),
    ).toBe('true');
    expect(
      container.querySelector('[data-node-id="TRACK_08"]')?.getAttribute('data-recommended-target'),
    ).toBe('true');
    expect(
      container.querySelector('[data-recommended-overlay="true"][data-node-id="TRACK_08"]'),
    ).not.toBeNull();

    fireEvent.click(container.querySelector('[data-token-key="p-red-1"]')!);
    fireEvent.click(container.querySelector('[data-valid-target="true"][data-node-id="TRACK_18"]')!);
    expect(onMoveTokens).toHaveBeenCalledWith([
      { token_id: 1, to_node_id: 'TRACK_18' },
    ]);
  });

  it('draws a 3D-fitted capsule border around selected tokens instead of an off-center circle', () => {
    const tokens = [makeToken('p-red', 'RED', 0, 'TRACK_00', 0)];
    const { container } = renderBoard({
      tokens,
      pendingDice: [3, 5],
    });

    const tokenEl = container.querySelector('[data-token-key="p-red-0"]')!;
    fireEvent.click(tokenEl);

    const outline = tokenEl.querySelector('[data-token-outline="true"]');
    expect(outline).not.toBeNull();
    expect(outline?.getAttribute('stroke')).toBe('#f59e0b');
    const width = Number(outline?.getAttribute('width'));
    const height = Number(outline?.getAttribute('height'));
    expect(height - width).toBeCloseTo(2.5, 2);
  });

  it('paints the selected token and its border above stacked sibling tokens', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'TRACK_00', 0),
      makeToken('p-red', 'RED', 1, 'TRACK_00', 0),
      makeToken('p-red', 'RED', 2, 'TRACK_00', 0),
    ];
    const { container } = renderBoard({
      tokens,
      pendingDice: [3, 5],
    });

    fireEvent.click(container.querySelector('[data-token-key="p-red-0"]')!);

    const renderedKeys = Array.from(
      container.querySelectorAll('[data-token-key]'),
    ).map((el) => el.getAttribute('data-token-key'));
    expect(renderedKeys[renderedKeys.length - 1]).toBe('p-red-0');
  });

  it('triggers onJailExitAll when clicking the highlighted jail on a pair roll', () => {
    const onJailExitAll = vi.fn();
    const tokens = [
      makeToken('p-red', 'RED', 0, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 1, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 2, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 3, 'JAIL_RED', -1),
    ];
    const { container } = renderBoard({
      tokens,
      pendingDice: [5, 5],
      onJailExitAll,
    });

    const jailTarget = container.querySelector('[data-jail-exit-target="true"]');
    expect(jailTarget).not.toBeNull();
    fireEvent.click(jailTarget!);
    expect(onJailExitAll).toHaveBeenCalledTimes(1);
  });

  it('supports EXIT_ONE_AND_MOVE directly on the board by moving a token one die and clicking the jail', () => {
    const onJailSingleMove = vi.fn();
    const tokens = [
      makeToken('p-red', 'RED', 0, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 1, 'TRACK_00', 0),
    ];
    const { container } = renderBoard({
      tokens,
      pendingDice: [4, 4],
      onJailExitAll: vi.fn(),
      onJailSingleMove,
    });

    fireEvent.click(container.querySelector('[data-token-key="p-red-1"]')!);
    fireEvent.click(
      container.querySelector('[data-valid-target="true"][data-node-id="TRACK_04"]')!,
    );
    fireEvent.click(container.querySelector('[data-jail-exit-target="true"]')!);

    expect(onJailSingleMove).toHaveBeenCalledWith({
      token_id: 1,
      to_node_id: 'TRACK_04',
    });
  });

  it('preloads dice sprites once when the board mounts', () => {
    resetDicePreloadForTests();
    const createdSrcs: string[] = [];
    const OriginalImage = globalThis.Image;
    globalThis.Image = class {
      set src(value: string) {
        createdSrcs.push(value);
      }
      decode() {
        return Promise.resolve();
      }
    } as unknown as typeof Image;

    try {
      renderBoard();
      renderBoard();
      expect(createdSrcs).toEqual([rollingDiceSprite, whiteDiceSprite]);
    } finally {
      globalThis.Image = OriginalImage;
      resetDicePreloadForTests();
    }
  });

  it('snaps drag drops onto outer edges of rectangular cells, shows staged pill, and keeps next token click responsive', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'TRACK_05', 5),
      makeToken('p-red', 'RED', 1, 'TRACK_10', 10),
    ];
    const { container, svg, onMoveTokens } = renderBoard({
      tokens,
      pendingDice: [4, 5],
    });

    const token0 = container.querySelector('[data-token-key="p-red-0"]')!;
    const startPos = BOARD_LAYOUT.TRACK_05;
    // TRACK_09 es una celda de brazo de 36x92; +43 en Y queda fuera del antiguo radio 42 pero dentro de la celda
    const outerTargetPos = {
      x: BOARD_LAYOUT.TRACK_09.x,
      y: BOARD_LAYOUT.TRACK_09.y + 43,
    };

    fireEvent.pointerDown(token0, {
      clientX: startPos.x,
      clientY: startPos.y,
      pointerId: 3,
    });
    fireEvent.pointerMove(svg!, {
      clientX: outerTargetPos.x,
      clientY: outerTargetPos.y,
      pointerId: 3,
    });
    expect(
      container.querySelector('[data-drop-active="true"]')?.getAttribute('data-node-id'),
    ).toBe('TRACK_09');

    fireEvent.pointerUp(svg!, {
      clientX: outerTargetPos.x,
      clientY: outerTargetPos.y,
      pointerId: 3,
    });
    // Simula el click posterior sobre el SVG tras soltar el arrastre
    fireEvent.click(svg!);

    expect(screen.queryByText(/primer dado/i)).not.toBeInTheDocument();

    // El siguiente click sobre otra ficha no debe ser suprimido
    fireEvent.click(container.querySelector('[data-token-key="p-red-1"]')!);
    fireEvent.click(
      container.querySelector('[data-valid-target="true"][data-node-id="TRACK_15"]')!,
    );
    expect(onMoveTokens).toHaveBeenCalledWith([
      { token_id: 0, to_node_id: 'TRACK_09' },
      { token_id: 1, to_node_id: 'TRACK_15' },
    ]);
  });

  it('displays up to 4 participant nameplates in corner jails with active turn, bot, and disconnect states', () => {
    const { container } = renderBoard({
      activeParticipantId: 'bot-2',
      localParticipantId: 'p-red',
      participants: [
        {
          participant_id: 'p-red',
          display_name: 'Ana',
          is_bot: false,
          color: 'RED',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'bot-2',
          display_name: 'Bot Amarillo',
          is_bot: true,
          color: 'YELLOW',
          connection_status: 'CONNECTED',
        },
        {
          participant_id: 'p-blue',
          display_name: 'Sofia',
          is_bot: false,
          color: 'BLUE',
          connection_status: 'DISCONNECTED',
        },
        {
          participant_id: 'p-green',
          display_name: 'Mateo',
          is_bot: false,
          color: 'GREEN',
          connection_status: 'CONNECTED',
        },
      ],
    });

    const redBadge = container.querySelector('[data-board-participant="p-red"]');
    const yellowBadge = container.querySelector('[data-board-participant="bot-2"]');
    const blueBadge = container.querySelector('[data-board-participant="p-blue"]');
    const greenBadge = container.querySelector('[data-board-participant="p-green"]');

    expect(redBadge).toHaveAttribute('data-participant-color', 'RED');
    expect(redBadge).not.toHaveAttribute('data-active-turn');
    expect(redBadge?.textContent).toContain('Ana');

    expect(yellowBadge).toHaveAttribute('data-active-turn', 'true');
    expect(yellowBadge?.textContent).toContain('BOT');

    expect(blueBadge).toHaveAttribute('data-connection-status', 'DISCONNECTED');
    expect(blueBadge?.textContent).toContain('Desc.');

    expect(greenBadge).toHaveAttribute('data-participant-color', 'GREEN');
    expect(greenBadge?.textContent).toContain('Mateo');

    // Las placas de los jugadores van por fuera del SVG, no dentro del tablero
    const svg = container.querySelector('svg');
    expect(svg?.querySelector('[data-board-participant]')).toBeNull();

    // Cada placa incluye el ícono SVG de la ficha de parqués
    expect(redBadge?.querySelector('svg')).not.toBeNull();
    expect(yellowBadge?.querySelector('svg')).not.toBeNull();
    expect(blueBadge?.querySelector('svg')).not.toBeNull();
    expect(greenBadge?.querySelector('svg')).not.toBeNull();
  });

  it('stages jail exit when clicking jail with 1 token in jail and active tokens on board, allowing EXIT_ONE_AND_MOVE with other token', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 1, 'TRACK_00', 0),
    ];
    const { container, onJailExitAll, onJailSingleMove } = renderBoard({
      tokens,
      activeColor: 'RED',
      activeParticipantId: 'p-red',
      localParticipantId: 'p-red',
      turnPhase: 'WAIT_ACTION',
      pendingDice: [4, 4],
    });

    const jailTarget = container.querySelector('[data-jail-exit-target="true"]');
    expect(jailTarget).not.toBeNull();

    // Clicking jail target with 1 token in jail and 1 token on board stages the jail exit!
    fireEvent.click(jailTarget!);
    expect(onJailExitAll).not.toHaveBeenCalled();

    // The jailed token is now visually staged at TRACK_00 (Salida)
    expect(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('data-token-node'),
    ).toBe('TRACK_00');
    expect(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('data-token-staged'),
    ).toBe('true');

    // Click the other token (token 1 at TRACK_00) and move it with the remaining die (+4)
    fireEvent.click(container.querySelector('[data-token-key="p-red-1"]')!);
    const targetCell = container.querySelector('[data-valid-target="true"][data-node-id="TRACK_04"]');
    expect(targetCell).not.toBeNull();

    fireEvent.click(targetCell!);
    expect(onJailSingleMove).toHaveBeenCalledTimes(1);
    expect(onJailSingleMove).toHaveBeenCalledWith({
      token_id: 1,
      to_node_id: 'TRACK_04',
    });
  });

  it('concludes turn upon exiting when 2 or more tokens are in jail', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 1, 'JAIL_RED', -1),
      makeToken('p-red', 'RED', 2, 'TRACK_00', 0),
      makeToken('p-red', 'RED', 3, 'TRACK_02', 2),
    ];
    const { container, onJailExitAll, onJailSingleMove } = renderBoard({
      tokens,
      activeColor: 'RED',
      activeParticipantId: 'p-red',
      localParticipantId: 'p-red',
      turnPhase: 'WAIT_ACTION',
      pendingDice: [5, 5],
    });

    const jailTarget = container.querySelector('[data-jail-exit-target="true"]');
    expect(jailTarget).not.toBeNull();

    // With 2 or more tokens in jail, clicking jail concludes the turn by exiting all to salida
    fireEvent.click(jailTarget!);
    expect(onJailExitAll).toHaveBeenCalledTimes(1);
    expect(onJailSingleMove).not.toHaveBeenCalled();
  });

  it('allows single-die selection for two tokens near META when neither MOVE_SUM nor MOVE_SPLIT fits', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'HOME_RED_4', 68),
      makeToken('p-red', 'RED', 1, 'HOME_RED_3', 67),
      makeToken('p-red', 'RED', 2, 'META', 71),
      makeToken('p-red', 'RED', 3, 'META', 71),
    ];
    const { container, onMoveTokens } = renderBoard({
      tokens,
      pendingDice: [3, 5],
    });

    // Token 0 (3 steps from META) should offer META (+3) and commit directly as MOVE_SINGLE
    fireEvent.click(container.querySelector('[data-token-key="p-red-0"]')!);
    const targets0 = Array.from(
      container.querySelectorAll('[data-valid-target="true"]'),
    ).map((el) => el.getAttribute('data-node-id'));
    expect(targets0).toEqual(['META']);

    fireEvent.click(container.querySelector('[data-valid-target="true"][data-node-id="META"]')!);
    expect(onMoveTokens).toHaveBeenCalledTimes(1);
    expect(onMoveTokens).toHaveBeenCalledWith([
      { token_id: 0, to_node_id: 'META' },
    ]);

    // Token 1 (4 steps from META) should also be selectable and offer HOME_RED_6 (+3)
    fireEvent.click(container.querySelector('[data-token-key="p-red-1"]')!);
    const targets1 = Array.from(
      container.querySelectorAll('[data-valid-target="true"]'),
    ).map((el) => el.getAttribute('data-node-id'));
    expect(targets1).toEqual(['HOME_RED_6']);

    fireEvent.click(
      container.querySelector('[data-valid-target="true"][data-node-id="HOME_RED_6"]')!,
    );
    expect(onMoveTokens).toHaveBeenCalledTimes(2);
    expect(onMoveTokens).toHaveBeenLastCalledWith([
      { token_id: 1, to_node_id: 'HOME_RED_6' },
    ]);
  });

  it('still enforces two-dice split near META when the other token can absorb the second die', () => {
    const tokens = [
      makeToken('p-red', 'RED', 0, 'HOME_RED_4', 68),
      makeToken('p-red', 'RED', 1, 'HOME_RED_1', 65),
      makeToken('p-red', 'RED', 2, 'META', 71),
      makeToken('p-red', 'RED', 3, 'META', 71),
    ];
    const { container, onMoveTokens } = renderBoard({
      tokens,
      pendingDice: [3, 5],
    });

    fireEvent.click(container.querySelector('[data-token-key="p-red-0"]')!);
    fireEvent.click(container.querySelector('[data-valid-target="true"][data-node-id="META"]')!);

    expect(onMoveTokens).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-token-key="p-red-0"]')?.getAttribute('data-token-staged'),
    ).toBe('true');

    fireEvent.click(container.querySelector('[data-token-key="p-red-1"]')!);
    fireEvent.click(
      container.querySelector('[data-valid-target="true"][data-node-id="HOME_RED_6"]')!,
    );
    expect(onMoveTokens).toHaveBeenCalledTimes(1);
    expect(onMoveTokens).toHaveBeenCalledWith([
      { token_id: 0, to_node_id: 'META' },
      { token_id: 1, to_node_id: 'HOME_RED_6' },
    ]);
  });
});
