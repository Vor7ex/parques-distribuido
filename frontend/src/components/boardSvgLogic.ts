import {
  BOARD_LAYOUT,
  BOARD_VIEWBOX_SIZE,
  getTokenPosition,
  type BoardNodeLayout,
  type Point2D,
} from '../contracts/boardLayout';
import { advanceNode, hasFullTwoDiceMove } from '../contracts/boardRules';
import type {
  DieValue,
  MoveIntent,
  NodeId,
  PlayerColor,
  TokenId,
  TokenSnapshot,
  TurnPhase,
} from '../contracts/events';

export interface StagedSplitMove {
  tokenId: TokenId;
  fromNodeId: NodeId;
  toNodeId: NodeId;
  usedSteps: DieValue;
  remainingDie: DieValue;
}

export interface TargetOption {
  nodeId: NodeId;
  steps: number;
  label: string;
  usesBothDice: boolean;
  remainingDie: DieValue | null;
}

export interface DragState {
  token: TokenSnapshot;
  startPoint: Point2D;
  currentPoint: Point2D;
  moved: boolean;
  validTargets: TargetOption[];
  hoveredTarget: TargetOption | null;
}

export interface TokenRenderEntry {
  token: TokenSnapshot;
  slot: number;
  total: number;
  effectiveNode: NodeId;
  pos: Point2D;
  radius: number;
  interactive: boolean;
}

export interface ColorPalette {
  label: string;
  shortCode: string;
  fill: string;
  softFill: string;
  side: string;
}

export const COLOR_PALETTES: Record<PlayerColor, ColorPalette> = {
  RED: {
    label: 'Rojo',
    shortCode: 'R',
    fill: '#e63946',
    softFill: '#fde8ea',
    side: '#a31b26',
  },
  YELLOW: {
    label: 'Amarillo',
    shortCode: 'A',
    fill: '#f4b400',
    softFill: '#fef6db',
    side: '#a87400',
  },
  BLUE: {
    label: 'Azul',
    shortCode: 'Z',
    fill: '#2b6cb0',
    softFill: '#e6effa',
    side: '#1a497d',
  },
  GREEN: {
    label: 'Verde',
    shortCode: 'V',
    fill: '#2a9d60',
    softFill: '#e3f5ec',
    side: '#186a3e',
  },
};

export const DRAG_THRESHOLD_SVG_UNITS = 6;

export function buildTurnKey(
  activeParticipantId: string | null,
  turnPhase: TurnPhase | null,
  pendingDice: readonly DieValue[] | null,
  jailSingleMoveDie: DieValue | null | undefined,
  tokens: readonly TokenSnapshot[],
): string {
  const sig = tokens
    .map((t) => `${t.participant_id}:${t.token_id}:${t.node_id}`)
    .join('|');
  return `${activeParticipantId ?? ''}|${turnPhase ?? ''}|${pendingDice?.[0] ?? ''}-${pendingDice?.[1] ?? ''}|${jailSingleMoveDie ?? ''}|${sig}`;
}

export function extractRecommendedIds(
  isLocalTurn: boolean,
  recommendedMoves: readonly MoveIntent[] | undefined,
): { tokenIds: Set<TokenId>; targetIds: Set<NodeId> } {
  const tokenIds = new Set<TokenId>();
  const targetIds = new Set<NodeId>();
  if (!isLocalTurn || !recommendedMoves) {
    return { tokenIds, targetIds };
  }
  for (const move of recommendedMoves) {
    tokenIds.add(move.token_id);
    targetIds.add(move.to_node_id);
  }
  return { tokenIds, targetIds };
}

export function formatCellLabel(node: BoardNodeLayout): string {
  if (node.kind === 'META') {
    return 'META';
  }
  if (node.kind === 'JAIL') {
    return node.ownerColor
      ? `CÁRCEL ${COLOR_PALETTES[node.ownerColor].shortCode}`
      : 'CÁRCEL';
  }
  if (node.kind === 'HOME_LANE') {
    const stepIndex = node.nodeId.split('_')[2] ?? '0';
    const prefix = node.ownerColor
      ? COLOR_PALETTES[node.ownerColor].shortCode
      : '';
    return `${prefix}${stepIndex}`;
  }
  const trackNum = node.nodeId.slice(6);
  if (node.kind === 'SALIDA') {
    return `S·${trackNum}`;
  }
  if (node.kind === 'SEGURO') {
    return `★${trackNum}`;
  }
  return trackNum;
}

export function clientPointToSvgPoint(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
): Point2D {
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: clientX, y: clientY };
  }
  const scale = Math.min(
    rect.width / BOARD_VIEWBOX_SIZE,
    rect.height / BOARD_VIEWBOX_SIZE,
  );
  const renderedSize = BOARD_VIEWBOX_SIZE * scale;
  const offsetX = rect.left + (rect.width - renderedSize) / 2;
  const offsetY = rect.top + (rect.height - renderedSize) / 2;
  return {
    x: (clientX - offsetX) / scale,
    y: (clientY - offsetY) / scale,
  };
}

export function computeValidTargetsForToken(
  token: TokenSnapshot,
  turnPhase: TurnPhase | null,
  pendingDice: readonly DieValue[] | null,
  stagedMove: StagedSplitMove | null,
  jailSingleMoveDie: DieValue | null | undefined,
  tokens?: readonly TokenSnapshot[],
  localParticipantId?: string | null,
): TargetOption[] {
  if (token.steps_from_salida < 0 || token.node_id === 'META') {
    return [];
  }
  if (jailSingleMoveDie != null) {
    const dest = advanceNode(token.node_id, token.color, jailSingleMoveDie);
    if (!dest) {
      return [];
    }
    return [
      {
        nodeId: dest,
        steps: jailSingleMoveDie,
        label: `+${jailSingleMoveDie}`,
        usesBothDice: true,
        remainingDie: null,
      },
    ];
  }
  if (turnPhase !== 'WAIT_ACTION' || !pendingDice || pendingDice.length === 0) {
    return [];
  }

  // Tirada de 1 solo dado en recta final (última ficha a <= 6 de meta)
  if (pendingDice.length === 1) {
    const d = pendingDice[0];
    const dest = advanceNode(token.node_id, token.color, d);
    if (!dest) {
      return [];
    }
    return [
      {
        nodeId: dest,
        steps: d,
        label: `+${d}`,
        usesBothDice: true,
        remainingDie: null,
      },
    ];
  }

  const [d1, d2] = pendingDice;
  if (stagedMove) {
    if (token.token_id === stagedMove.tokenId) {
      return [];
    }
    const dest = advanceNode(
      token.node_id,
      token.color,
      stagedMove.remainingDie,
    );
    if (!dest) {
      return [];
    }
    return [
      {
        nodeId: dest,
        steps: stagedMove.remainingDie,
        label: `+${stagedMove.remainingDie}`,
        usesBothDice: false,
        remainingDie: null,
      },
    ];
  }

  const destSum = advanceNode(token.node_id, token.color, d1 + d2);
  const canMoveSum = destSum !== null;

  const canOtherMoveD1 =
    tokens && localParticipantId
      ? canAnyOtherTokenAdvance(tokens, localParticipantId, token.token_id, d1)
      : false;
  const canOtherMoveD2 =
    tokens && localParticipantId
      ? canAnyOtherTokenAdvance(tokens, localParticipantId, token.token_id, d2)
      : false;

  const isPair = d1 === d2;
  const hasJailPartner =
    tokens && localParticipantId
      ? Boolean(
          isPair &&
          tokens.some(
            (t) =>
              t.participant_id === localParticipantId &&
              t.steps_from_salida < 0,
          ) &&
          tokens.some(
            (t) =>
              t.participant_id === localParticipantId &&
              t.steps_from_salida >= 0 &&
              t.node_id !== 'META',
          ),
        )
      : false;

  const stepCandidates: Array<{
    steps: number;
    usesBothDice: boolean;
    remainingDie: DieValue | null;
  }> = [];

  // 1. Si la suma de ambos dados es legal, es obligatoria
  if (canMoveSum) {
    stepCandidates.push({
      steps: d1 + d2,
      usesBothDice: true,
      remainingDie: null,
    });
  }

  // 2. Si otra ficha en juego puede avanzar con el segundo dado, o hay ficha en cárcel para EXIT_ONE_AND_MOVE, se permite dividir
  if (canOtherMoveD2 || hasJailPartner) {
    stepCandidates.push({ steps: d1, usesBothDice: false, remainingDie: d2 });
  }
  if ((canOtherMoveD1 || hasJailPartner) && d2 !== d1) {
    stepCandidates.push({ steps: d2, usesBothDice: false, remainingDie: d1 });
  }

  // 3. Excepción "Exceso al entrar a META": si no existe ninguna jugada completa de 2 dados
  // (ni MOVE_SUM ni MOVE_SPLIT), se permite usar un solo dado que no se pase
  const onboardTokens =
    tokens && localParticipantId
      ? tokens
          .filter(
            (t) =>
              t.participant_id === localParticipantId &&
              t.steps_from_salida >= 0 &&
              t.node_id !== 'META',
          )
          .map((t) => ({ id: t.token_id, nodeId: t.node_id, color: t.color }))
      : [];
  const hasAnyFullMove =
    canMoveSum || hasFullTwoDiceMove(onboardTokens, d1, d2);
  if (!hasAnyFullMove) {
    stepCandidates.push({ steps: d1, usesBothDice: false, remainingDie: null });
    if (d2 !== d1) {
      stepCandidates.push({
        steps: d2,
        usesBothDice: false,
        remainingDie: null,
      });
    }
  }

  const options: TargetOption[] = [];
  const seenNodes = new Set<NodeId>();
  for (const candidate of stepCandidates) {
    const dest = advanceNode(token.node_id, token.color, candidate.steps);
    if (!dest || seenNodes.has(dest)) {
      continue;
    }
    seenNodes.add(dest);
    options.push({
      nodeId: dest,
      steps: candidate.steps,
      label: `+${candidate.steps}`,
      usesBothDice: candidate.usesBothDice,
      remainingDie: candidate.remainingDie,
    });
  }
  return options;
}

export function canInteractBoardToken(
  token: TokenSnapshot,
  isLocalTurn: boolean,
  localParticipantId: string | null,
  turnPhase: TurnPhase | null,
  pendingDice: readonly DieValue[] | null,
  stagedMove: StagedSplitMove | null,
  jailSingleMoveDie: DieValue | null | undefined,
  tokens?: readonly TokenSnapshot[],
): boolean {
  if (!isLocalTurn || token.participant_id !== localParticipantId) {
    return false;
  }
  if (turnPhase === 'WAIT_CROWN_CHOICE') {
    return token.node_id !== 'META';
  }
  if (stagedMove && stagedMove.tokenId === token.token_id) {
    return true;
  }
  return (
    computeValidTargetsForToken(
      token,
      turnPhase,
      pendingDice,
      stagedMove,
      jailSingleMoveDie,
      tokens,
      localParticipantId,
    ).length > 0
  );
}

export function canAnyOtherTokenAdvance(
  tokens: readonly TokenSnapshot[],
  localParticipantId: string | null,
  excludeTokenId: TokenId,
  steps: DieValue,
): boolean {
  if (!localParticipantId) {
    return false;
  }
  return tokens.some(
    (t) =>
      t.participant_id === localParticipantId &&
      t.token_id !== excludeTokenId &&
      t.steps_from_salida >= 0 &&
      t.node_id !== 'META' &&
      advanceNode(t.node_id, t.color, steps) !== null,
  );
}

export function resolveTokenRadius(
  _effectiveNode: NodeId,
  _totalInNode: number,
): number {
  return 10;
}

export function buildTokensByNodeMap(
  tokens: readonly TokenSnapshot[],
  stagedMove: StagedSplitMove | null,
  localParticipantId: string | null,
): {
  grouped: Map<NodeId, TokenSnapshot[]>;
  effectiveNodeByKey: Map<string, NodeId>;
} {
  const grouped = new Map<NodeId, TokenSnapshot[]>();
  const effectiveNodeByKey = new Map<string, NodeId>();
  for (const token of tokens) {
    const key = `${token.participant_id}-${token.token_id}`;
    const isStagedToken =
      stagedMove !== null &&
      token.participant_id === localParticipantId &&
      token.token_id === stagedMove.tokenId;
    const effectiveNode = isStagedToken ? stagedMove.toNodeId : token.node_id;
    effectiveNodeByKey.set(key, effectiveNode);
    const list = grouped.get(effectiveNode);
    if (list) {
      list.push(token);
    } else {
      grouped.set(effectiveNode, [token]);
    }
  }
  return { grouped, effectiveNodeByKey };
}

export function partitionBoardTokens(
  grouped: Map<NodeId, TokenSnapshot[]>,
  effectiveNodeByKey: Map<string, NodeId>,
  isLocalTurn: boolean,
  localParticipantId: string | null,
  turnPhase: TurnPhase | null,
  pendingDice: readonly DieValue[] | null,
  stagedMove: StagedSplitMove | null,
  jailSingleMoveDie: DieValue | null | undefined,
  tokens?: readonly TokenSnapshot[],
): {
  passiveTokens: TokenRenderEntry[];
  activeTokens: TokenRenderEntry[];
} {
  const passiveTokens: TokenRenderEntry[] = [];
  const activeTokens: TokenRenderEntry[] = [];
  for (const [, list] of grouped.entries()) {
    const total = list.length;
    list.forEach((token, slot) => {
      const key = `${token.participant_id}-${token.token_id}`;
      const effectiveNode = effectiveNodeByKey.get(key) ?? token.node_id;
      const entry: TokenRenderEntry = {
        token,
        slot,
        total,
        effectiveNode,
        pos: getTokenPosition(effectiveNode, slot, total, token.token_id),
        radius: resolveTokenRadius(effectiveNode, total),
        interactive: canInteractBoardToken(
          token,
          isLocalTurn,
          localParticipantId,
          turnPhase,
          pendingDice,
          stagedMove,
          jailSingleMoveDie,
          tokens,
        ),
      };
      if (entry.interactive) {
        activeTokens.push(entry);
      } else {
        passiveTokens.push(entry);
      }
    });
  }
  return { passiveTokens, activeTokens };
}

const DROP_EDGE_TOLERANCE_SVG_UNITS = 18;

function distanceToTargetNode(point: Point2D, node: BoardNodeLayout): number {
  const dx = point.x - node.x;
  const dy = point.y - node.y;
  const rad = (-node.angleDeg * Math.PI) / 180;
  const localX = dx * Math.cos(rad) - dy * Math.sin(rad);
  const localY = dx * Math.sin(rad) + dy * Math.cos(rad);
  const halfW = node.width / 2;
  const halfH = node.height / 2;
  const clampedX = Math.max(-halfW, Math.min(halfW, localX));
  const clampedY = Math.max(-halfH, Math.min(halfH, localY));
  return Math.hypot(localX - clampedX, localY - clampedY);
}

export function findDropTargetNode(
  point: Point2D,
  validTargets: readonly TargetOption[],
): TargetOption | null {
  let bestTarget: TargetOption | null = null;
  let bestEdgeDist = DROP_EDGE_TOLERANCE_SVG_UNITS;
  let bestCenterDist = Number.POSITIVE_INFINITY;

  for (const target of validTargets) {
    const node = BOARD_LAYOUT[target.nodeId];
    const edgeDist = distanceToTargetNode(point, node);
    const centerDist = Math.hypot(point.x - node.x, point.y - node.y);
    if (edgeDist > DROP_EDGE_TOLERANCE_SVG_UNITS) {
      continue;
    }
    if (
      edgeDist < bestEdgeDist - 1e-6 ||
      (Math.abs(edgeDist - bestEdgeDist) <= 1e-6 && centerDist < bestCenterDist)
    ) {
      bestTarget = target;
      bestEdgeDist = edgeDist;
      bestCenterDist = centerDist;
    }
  }

  return bestTarget;
}

export function advanceDragState(
  dragState: DragState,
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
): DragState | null {
  const point = clientPointToSvgPoint(svg, clientX, clientY);
  const moved =
    dragState.moved ||
    Math.hypot(
      point.x - dragState.startPoint.x,
      point.y - dragState.startPoint.y,
    ) >= DRAG_THRESHOLD_SVG_UNITS;
  if (!moved) {
    return null;
  }
  const hoveredTarget = findDropTargetNode(point, dragState.validTargets);
  return {
    ...dragState,
    currentPoint: point,
    moved: true,
    hoveredTarget,
  };
}

export function resolveDropTarget(
  dragState: DragState,
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
): TargetOption | null {
  const point = clientPointToSvgPoint(svg, clientX, clientY);
  return findDropTargetNode(point, dragState.validTargets);
}

export function buildHomeSpineLine(color: PlayerColor): {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
} {
  const start = BOARD_LAYOUT[`HOME_${color}_0` as NodeId];
  const meta = BOARD_LAYOUT.META;
  return { x1: start.x, y1: start.y, x2: meta.x, y2: meta.y };
}

const QUADRANT_BOUNDS: Record<
  PlayerColor,
  { minX: number; maxX: number; minY: number; maxY: number }
> = {
  BLUE: { minX: 70, maxX: 350, minY: 70, maxY: 350 },
  YELLOW: { minX: 450, maxX: 730, minY: 70, maxY: 350 },
  GREEN: { minX: 70, maxX: 350, minY: 450, maxY: 730 },
  RED: { minX: 450, maxX: 730, minY: 450, maxY: 730 },
};

export function pickQuadrantDicePositions(
  activeColor: PlayerColor | null,
  tokenPoints: readonly Point2D[],
): [Point2D, Point2D] {
  const bounds = QUADRANT_BOUNDS[activeColor ?? 'RED'];
  const isClearOfTokens = (pt: Point2D) =>
    tokenPoints.every((t) => Math.hypot(pt.x - t.x, pt.y - t.y) >= 48);

  const sample = (): Point2D => ({
    x: bounds.minX + Math.random() * (bounds.maxX - bounds.minX),
    y: bounds.minY + Math.random() * (bounds.maxY - bounds.minY),
  });

  for (let i = 0; i < 60; i += 1) {
    const p1 = sample();
    if (!isClearOfTokens(p1)) {
      continue;
    }
    const p2 = sample();
    if (!isClearOfTokens(p2)) {
      continue;
    }
    if (Math.hypot(p1.x - p2.x, p1.y - p2.y) >= 64) {
      return [p1, p2];
    }
  }

  return [
    { x: (bounds.minX + bounds.maxX) / 2 - 36, y: (bounds.minY + bounds.maxY) / 2 },
    { x: (bounds.minX + bounds.maxX) / 2 + 36, y: (bounds.minY + bounds.maxY) / 2 },
  ];
}

export function buildTokensByKeyMap(
  tokens: readonly TokenSnapshot[],
): Map<string, TokenSnapshot> {
  const map = new Map<string, TokenSnapshot>();
  for (const token of tokens) {
    map.set(`${token.participant_id}-${token.token_id}`, token);
  }
  return map;
}

export function createDragStartState(
  token: TokenSnapshot,
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
  validTargets: TargetOption[],
): DragState {
  const point = clientPointToSvgPoint(svg, clientX, clientY);
  return {
    token,
    startPoint: point,
    currentPoint: point,
    moved: false,
    validTargets,
    hoveredTarget: null,
  };
}

export function findDraggedEntry(
  dragState: DragState | null,
  activeTokens: readonly TokenRenderEntry[],
): TokenRenderEntry | null {
  if (!dragState?.moved) {
    return null;
  }
  return (
    activeTokens.find(
      ({ token }) =>
        dragState.token.participant_id === token.participant_id &&
        dragState.token.token_id === token.token_id,
    ) ?? null
  );
}

export type CommitOutcome =
  | { kind: 'JAIL_SINGLE'; move: MoveIntent }
  | { kind: 'MOVE'; moves: [MoveIntent] | [MoveIntent, MoveIntent] }
  | { kind: 'STAGE'; stagedMove: StagedSplitMove };

export function resolveCommitOutcome(
  token: TokenSnapshot,
  target: TargetOption,
  tokens: readonly TokenSnapshot[],
  localParticipantId: string | null,
  stagedMove: StagedSplitMove | null,
  jailSingleMoveDie: DieValue | null | undefined,
  canExitOneFromJail = false,
): CommitOutcome {
  if (jailSingleMoveDie != null) {
    return {
      kind: 'JAIL_SINGLE',
      move: { token_id: token.token_id, to_node_id: target.nodeId },
    };
  }
  if (stagedMove) {
    if (stagedMove.fromNodeId.startsWith('JAIL_')) {
      return {
        kind: 'JAIL_SINGLE',
        move: { token_id: token.token_id, to_node_id: target.nodeId },
      };
    }
    return {
      kind: 'MOVE',
      moves: [
        { token_id: stagedMove.tokenId, to_node_id: stagedMove.toNodeId },
        { token_id: token.token_id, to_node_id: target.nodeId },
      ],
    };
  }
  if (
    target.usesBothDice ||
    target.remainingDie === null ||
    (!canAnyOtherTokenAdvance(
      tokens,
      localParticipantId,
      token.token_id,
      target.remainingDie,
    ) &&
      !canExitOneFromJail)
  ) {
    return {
      kind: 'MOVE',
      moves: [{ token_id: token.token_id, to_node_id: target.nodeId }],
    };
  }
  return {
    kind: 'STAGE',
    stagedMove: {
      tokenId: token.token_id,
      fromNodeId: token.node_id,
      toNodeId: target.nodeId,
      usedSteps: target.steps as DieValue,
      remainingDie: target.remainingDie,
    },
  };
}

