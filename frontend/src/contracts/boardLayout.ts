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

const ARM_LATERAL_X = 92;
const ARM_INBOUND_Y: readonly number[] = [216, 252, 288, 324, 360];
const ARM_OUTBOUND_Y: readonly number[] = [360, 324, 288, 252];
const HOME_LANE_Y: readonly number[] = [324, 288, 252, 216, 180, 144, 108];

function buildInwardCornerOffsets(): Point2D[] {
  const arcCx = 198;
  const arcCy = 198;
  const rMid = 106;
  const startAngle = Math.PI;
  const sweep = Math.PI / 2;

  const offsets: Point2D[] = [];
  for (let k = 1; k <= 6; k += 1) {
    const angle = startAngle + (sweep * (k - 0.5)) / 6;
    offsets.push({
      x: Number((arcCx + rMid * Math.cos(angle)).toFixed(3)),
      y: Number((arcCy + rMid * Math.sin(angle)).toFixed(3)),
    });
  }
  return offsets;
}

const CURVED_CORNER_OFFSETS: readonly Point2D[] = buildInwardCornerOffsets();

const JAIL_POCKETS: readonly Point2D[] = [
  { x: -31, y: -31 },
  { x: 31, y: -31 },
  { x: -31, y: 31 },
  { x: 31, y: 31 },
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
    return { width: 36, height: 92, angleDeg: turns === 1 ? 0 : 180 };
  }
  return { width: 92, height: 36, angleDeg: 0 };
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
        angleDeg: 180 + (k - 0.5) * 15 - q * 90,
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

    const jailPos = rotateOffsetCcw90(258, 258, q);
    nodes.push({
      nodeId: `JAIL_${color}` as NodeId,
      kind: 'JAIL',
      isSafe: true,
      ownerColor: color,
      x: jailPos.x,
      y: jailPos.y,
      width: 240,
      height: 240,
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
    width: 180,
    height: 180,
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

  if (node.kind === 'META') {
    const angle = (2 * Math.PI * index) / safeTotal - Math.PI / 4;
    return {
      x: node.x + 18 * Math.cos(angle),
      y: node.y + 18 * Math.sin(angle),
    };
  }

  const step = 22;
  const offset = (index - (safeTotal - 1) / 2) * step;

  if (node.height > node.width) {
    return { x: node.x, y: node.y + offset };
  }
  if (node.width > node.height) {
    return { x: node.x + offset, y: node.y };
  }
  const rad = (node.angleDeg * Math.PI) / 180;
  return {
    x: node.x + offset * Math.cos(rad),
    y: node.y + offset * Math.sin(rad),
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
