import type { NodeId, PlayerColor, TokenId } from './events';

export const BOARD_VIEWBOX_SIZE = 800;
export const BOARD_CENTER = 400;

export type BoardNodeKind =
  | 'JAIL'
  | 'SALIDA'
  | 'SEGURO'
  | 'ORDINARY'
  | 'HOME_LANE'
  | 'META';

export interface Point2D {
  x: number;
  y: number;
}

export interface BoardNodeLayout {
  nodeId: NodeId;
  kind: BoardNodeKind;
  isSafe: boolean;
  ownerColor: PlayerColor | null;
  x: number;
  y: number;
  width: number;
  height: number;
  angleDeg: number;
}

const QUADRANT_COLORS: readonly PlayerColor[] = [
  'RED',
  'YELLOW',
  'BLUE',
  'GREEN',
];

const ARM_LATERAL_X = 54;
const ARM_INBOUND_Y: readonly number[] = [210, 246, 282, 318, 354];
const ARM_OUTBOUND_Y: readonly number[] = [354, 318, 282, 246];
const HOME_LANE_Y: readonly number[] = [318, 282, 246, 210, 174, 138, 102];

function buildInwardCornerOffsets(): Point2D[] {
  const arcCx = 196;
  const arcCy = 196;
  const startDx = ARM_LATERAL_X - arcCx;
  const startDy = ARM_INBOUND_Y[0] - arcCy;
  const endDx = ARM_INBOUND_Y[0] - arcCx;
  const endDy = ARM_LATERAL_X - arcCy;
  const radius = Math.hypot(startDx, startDy);
  const startAngle = Math.atan2(startDy, startDx);
  const rawEndAngle = Math.atan2(endDy, endDx);
  const endAngle = rawEndAngle < startAngle ? rawEndAngle + 2 * Math.PI : rawEndAngle;
  const sweep = endAngle - startAngle;

  const offsets: Point2D[] = [];
  for (let k = 1; k <= 6; k += 1) {
    const angle = startAngle + (sweep * k) / 7;
    offsets.push({
      x: Number((arcCx + radius * Math.cos(angle)).toFixed(3)),
      y: Number((arcCy + radius * Math.sin(angle)).toFixed(3)),
    });
  }
  return offsets;
}

const CURVED_CORNER_OFFSETS: readonly Point2D[] = buildInwardCornerOffsets();

const JAIL_POCKETS: readonly Point2D[] = [
  { x: -24, y: -24 },
  { x: 24, y: -24 },
  { x: -24, y: 24 },
  { x: 24, y: 24 },
];

function rotateOffsetCcw90(dx: number, dy: number, quarterTurns: number): Point2D {
  const turns = ((quarterTurns % 4) + 4) % 4;
  if (turns === 1) {
    return { x: BOARD_CENTER + dy, y: BOARD_CENTER - dx };
  }
  if (turns === 2) {
    return { x: BOARD_CENTER - dx, y: BOARD_CENTER - dy };
  }
  if (turns === 3) {
    return { x: BOARD_CENTER - dy, y: BOARD_CENTER + dx };
  }
  return { x: BOARD_CENTER + dx, y: BOARD_CENTER + dy };
}

function getArmCellSize(quarterTurns: number): { width: number; height: number; angleDeg: number } {
  const turns = ((quarterTurns % 4) + 4) % 4;
  if (turns === 1 || turns === 3) {
    return { width: 30, height: 44, angleDeg: turns === 1 ? 0 : 180 };
  }
  return { width: 44, height: 30, angleDeg: turns === 0 ? 90 : -90 };
}

function buildAllBoardNodes(): BoardNodeLayout[] {
  const nodes: BoardNodeLayout[] = [];

  for (let q = 0; q < 4; q += 1) {
    const quadrantColor = QUADRANT_COLORS[q];
    const armColorIndex = (q + 1) % 4;
    const baseIndex = q * 17;

    const salidaPos = rotateOffsetCcw90(ARM_LATERAL_X, ARM_INBOUND_Y[0], q);
    const salidaSize = getArmCellSize(q);
    nodes.push({
      nodeId: `TRACK_${String(baseIndex).padStart(2, '0')}` as NodeId,
      kind: 'SALIDA',
      isSafe: true,
      ownerColor: quadrantColor,
      x: salidaPos.x,
      y: salidaPos.y,
      width: salidaSize.width,
      height: salidaSize.height,
      angleDeg: salidaSize.angleDeg,
    });

    for (let k = 1; k <= 6; k += 1) {
      const offset = CURVED_CORNER_OFFSETS[k - 1];
      const pos = rotateOffsetCcw90(offset.x, offset.y, q);
      nodes.push({
        nodeId: `TRACK_${String(baseIndex + k).padStart(2, '0')}` as NodeId,
        kind: 'ORDINARY',
        isSafe: false,
        ownerColor: null,
        x: pos.x,
        y: pos.y,
        width: 31,
        height: 31,
        angleDeg: 45 - q * 90,
      });
    }

    const nextArmSize = getArmCellSize(armColorIndex);
    for (let k = 7; k <= 11; k += 1) {
      const pos = rotateOffsetCcw90(
        -ARM_LATERAL_X,
        ARM_INBOUND_Y[k - 7],
        armColorIndex,
      );
      nodes.push({
        nodeId: `TRACK_${String(baseIndex + k).padStart(2, '0')}` as NodeId,
        kind: k === 7 ? 'SEGURO' : 'ORDINARY',
        isSafe: k === 7,
        ownerColor: null,
        x: pos.x,
        y: pos.y,
        width: nextArmSize.width,
        height: nextArmSize.height,
        angleDeg: nextArmSize.angleDeg,
      });
    }

    const tipPos = rotateOffsetCcw90(0, ARM_INBOUND_Y[4], armColorIndex);
    nodes.push({
      nodeId: `TRACK_${String(baseIndex + 12).padStart(2, '0')}` as NodeId,
      kind: 'SEGURO',
      isSafe: true,
      ownerColor: null,
      x: tipPos.x,
      y: tipPos.y,
      width: nextArmSize.width,
      height: nextArmSize.height,
      angleDeg: nextArmSize.angleDeg,
    });

    for (let k = 13; k <= 16; k += 1) {
      const pos = rotateOffsetCcw90(
        ARM_LATERAL_X,
        ARM_OUTBOUND_Y[k - 13],
        armColorIndex,
      );
      nodes.push({
        nodeId: `TRACK_${String(baseIndex + k).padStart(2, '0')}` as NodeId,
        kind: 'ORDINARY',
        isSafe: false,
        ownerColor: null,
        x: pos.x,
        y: pos.y,
        width: nextArmSize.width,
        height: nextArmSize.height,
        angleDeg: nextArmSize.angleDeg,
      });
    }
  }

  for (let q = 0; q < 4; q += 1) {
    const color = QUADRANT_COLORS[q];
    const armSize = getArmCellSize(q);
    for (let step = 0; step < 7; step += 1) {
      const pos = rotateOffsetCcw90(0, HOME_LANE_Y[step], q);
      nodes.push({
        nodeId: `HOME_${color}_${step}` as NodeId,
        kind: 'HOME_LANE',
        isSafe: true,
        ownerColor: color,
        x: pos.x,
        y: pos.y,
        width: armSize.width,
        height: armSize.height,
        angleDeg: armSize.angleDeg,
      });
    }

    const jailPos = rotateOffsetCcw90(292, 292, q);
    nodes.push({
      nodeId: `JAIL_${color}` as NodeId,
      kind: 'JAIL',
      isSafe: true,
      ownerColor: color,
      x: jailPos.x,
      y: jailPos.y,
      width: 112,
      height: 112,
      angleDeg: 0,
    });
  }

  nodes.push({
    nodeId: 'META',
    kind: 'META',
    isSafe: true,
    ownerColor: null,
    x: BOARD_CENTER,
    y: BOARD_CENTER,
    width: 162,
    height: 162,
    angleDeg: 0,
  });

  return nodes;
}

export const BOARD_NODES: readonly BoardNodeLayout[] = buildAllBoardNodes();

export const BOARD_LAYOUT: Readonly<Record<NodeId, BoardNodeLayout>> = Object.fromEntries(
  BOARD_NODES.map((node) => [node.nodeId, node]),
) as Record<NodeId, BoardNodeLayout>;

export function getTokenPosition(
  nodeId: NodeId,
  slotIndex: number,
  totalInNode: number,
  tokenId?: TokenId,
): Point2D {
  const node = BOARD_LAYOUT[nodeId];
  if (node.kind === 'JAIL') {
    const pocketIndex = ((tokenId ?? slotIndex) % 4 + 4) % 4;
    const pocket = JAIL_POCKETS[pocketIndex];
    return { x: node.x + pocket.x, y: node.y + pocket.y };
  }

  if (totalInNode <= 1) {
    return { x: node.x, y: node.y };
  }

  const safeTotal = Math.max(1, totalInNode);
  const index = ((slotIndex % safeTotal) + safeTotal) % safeTotal;
  const angle = (2 * Math.PI * index) / safeTotal - Math.PI / 4;
  const radius = node.kind === 'META' ? 18 : Math.min(12, 7 + safeTotal);

  return {
    x: node.x + radius * Math.cos(angle),
    y: node.y + radius * Math.sin(angle),
  };
}

export function findNearestNodeId(
  point: Point2D,
  maxDistance = 32,
  candidateIds?: readonly NodeId[],
): NodeId | null {
  const pool = candidateIds
    ? candidateIds.map((id) => BOARD_LAYOUT[id])
    : BOARD_NODES;

  let closestId: NodeId | null = null;
  let minDistance = maxDistance;

  for (const node of pool) {
    const dist = Math.hypot(point.x - node.x, point.y - node.y);
    if (dist <= minDistance) {
      minDistance = dist;
      closestId = node.nodeId;
    }
  }

  return closestId;
}
