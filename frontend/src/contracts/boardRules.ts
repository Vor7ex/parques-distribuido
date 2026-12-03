import type { NodeId, PlayerColor } from './events';

export const COLOR_ORDER: readonly PlayerColor[] = [
  'RED',
  'YELLOW',
  'BLUE',
  'GREEN',
];

export const SALIDA_NODE: Record<PlayerColor, NodeId> = {
  RED: 'TRACK_00',
  YELLOW: 'TRACK_17',
  BLUE: 'TRACK_34',
  GREEN: 'TRACK_51',
};

export const HOME_ENTRY_NODE: Record<PlayerColor, NodeId> = {
  RED: 'TRACK_63',
  YELLOW: 'TRACK_12',
  BLUE: 'TRACK_29',
  GREEN: 'TRACK_46',
};

export const SAFE_TRACK_NODES: ReadonlySet<NodeId> = new Set<NodeId>([
  'TRACK_00',
  'TRACK_07',
  'TRACK_12',
  'TRACK_17',
  'TRACK_24',
  'TRACK_29',
  'TRACK_34',
  'TRACK_41',
  'TRACK_46',
  'TRACK_51',
  'TRACK_58',
  'TRACK_63',
]);

export function formatTrackNode(index: number): NodeId {
  return `TRACK_${String(index).padStart(2, '0')}` as NodeId;
}

export function advanceNode(
  fromNodeId: NodeId,
  color: PlayerColor,
  steps: number,
): NodeId | null {
  if (steps <= 0) {
    return fromNodeId;
  }
  let current: NodeId = fromNodeId;
  for (let i = 0; i < steps; i += 1) {
    if (current === 'META') {
      return null;
    }
    if (current === HOME_ENTRY_NODE[color]) {
      current = `HOME_${color}_0` as NodeId;
    } else if (current.startsWith('TRACK_')) {
      const idx = Number(current.slice(6));
      current = formatTrackNode((idx + 1) % 68);
    } else if (current.startsWith('HOME_')) {
      const idx = Number(current.split('_')[2]);
      current = idx === 6 ? 'META' : (`HOME_${color}_${idx + 1}` as NodeId);
    } else if (current.startsWith('JAIL_')) {
      current = SALIDA_NODE[color];
    }
  }
  return current;
}

export interface OnboardTokenRef {
  id: number;
  nodeId: NodeId;
  color: PlayerColor;
}

/**
 * Checks whether at least one full two-dice play exists (MOVE_SUM on one token
 * or MOVE_SPLIT across two distinct tokens) without overshooting META.
 */
export function hasFullTwoDiceMove(
  onboardTokens: readonly OnboardTokenRef[],
  d1: number,
  d2: number,
): boolean {
  if (onboardTokens.some((t) => advanceNode(t.nodeId, t.color, d1 + d2) !== null)) {
    return true;
  }
  if (onboardTokens.length < 2) {
    return false;
  }
  return onboardTokens.some(
    (tokA) =>
      advanceNode(tokA.nodeId, tokA.color, d1) !== null &&
      onboardTokens.some(
        (tokB) =>
          tokB.id !== tokA.id &&
          advanceNode(tokB.nodeId, tokB.color, d2) !== null,
      ),
  );
}

export function isSafeNode(nodeId: NodeId): boolean {
  return (
    SAFE_TRACK_NODES.has(nodeId) ||
    nodeId.startsWith('HOME_') ||
    nodeId.startsWith('JAIL_') ||
    nodeId === 'META'
  );
}
