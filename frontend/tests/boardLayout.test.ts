import { describe, expect, it } from 'vitest';
import type { NodeId, PlayerColor, TokenId } from '../src/contracts/events';
import {
  BOARD_CENTER,
  BOARD_LAYOUT,
  BOARD_NODES,
  BOARD_VIEWBOX_SIZE,
  findNearestNodeId,
  getTokenPosition,
} from '../src/contracts/boardLayout';

const EXPECTED_SALIDA: Record<PlayerColor, NodeId> = {
  RED: 'TRACK_00',
  YELLOW: 'TRACK_17',
  BLUE: 'TRACK_34',
  GREEN: 'TRACK_51',
};

const EXPECTED_SEGURO = new Set<NodeId>([
  'TRACK_07',
  'TRACK_12',
  'TRACK_24',
  'TRACK_29',
  'TRACK_41',
  'TRACK_46',
  'TRACK_58',
  'TRACK_63',
]);

const EXPECTED_HOME_ENTRY: Record<PlayerColor, NodeId> = {
  RED: 'TRACK_63',
  YELLOW: 'TRACK_12',
  BLUE: 'TRACK_29',
  GREEN: 'TRACK_46',
};

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

describe('contracts/boardLayout (T034)', () => {
  it('defines all 101 unique board nodes across track, home lanes, jails, and META', () => {
    expect(BOARD_NODES).toHaveLength(101);
    const ids = new Set(BOARD_NODES.map((node) => node.nodeId));
    expect(ids.size).toBe(101);

    for (let i = 0; i < 68; i += 1) {
      const id = `TRACK_${String(i).padStart(2, '0')}` as NodeId;
      expect(BOARD_LAYOUT[id]).toBeDefined();
    }

    const colors: PlayerColor[] = ['RED', 'YELLOW', 'BLUE', 'GREEN'];
    for (const color of colors) {
      expect(BOARD_LAYOUT[`JAIL_${color}`]).toBeDefined();
      for (let step = 0; step < 7; step += 1) {
        const homeId = `HOME_${color}_${step}` as NodeId;
        expect(BOARD_LAYOUT[homeId]).toBeDefined();
      }
    }

    expect(BOARD_LAYOUT.META).toBeDefined();
  });

  it('classifies 4 salidas, 8 seguros, 56 ordinary cells, 28 home cells, 4 jails and META immunity', () => {
    const salidas = BOARD_NODES.filter((node) => node.kind === 'SALIDA');
    const seguros = BOARD_NODES.filter((node) => node.kind === 'SEGURO');
    const ordinary = BOARD_NODES.filter((node) => node.kind === 'ORDINARY');
    const homes = BOARD_NODES.filter((node) => node.kind === 'HOME_LANE');
    const jails = BOARD_NODES.filter((node) => node.kind === 'JAIL');
    const metas = BOARD_NODES.filter((node) => node.kind === 'META');

    expect(salidas).toHaveLength(4);
    expect(seguros).toHaveLength(8);
    expect(ordinary).toHaveLength(56);
    expect(homes).toHaveLength(28);
    expect(jails).toHaveLength(4);
    expect(metas).toHaveLength(1);

    for (const [color, nodeId] of Object.entries(EXPECTED_SALIDA)) {
      const node = BOARD_LAYOUT[nodeId];
      expect(node.kind).toBe('SALIDA');
      expect(node.isSafe).toBe(true);
      expect(node.ownerColor).toBe(color);
    }

    for (const seguro of seguros) {
      expect(EXPECTED_SEGURO.has(seguro.nodeId)).toBe(true);
      expect(seguro.isSafe).toBe(true);
    }

    for (const cell of ordinary) {
      expect(cell.isSafe).toBe(false);
    }

    for (const home of homes) {
      expect(home.isSafe).toBe(true);
      expect(home.ownerColor).not.toBeNull();
    }

    for (const jail of jails) {
      expect(jail.isSafe).toBe(true);
      expect(jail.ownerColor).not.toBeNull();
    }

    expect(BOARD_LAYOUT.META.isSafe).toBe(true);
    expect(BOARD_LAYOUT.META.ownerColor).toBeNull();
  });

  it('places all 101 coordinates safely inside the 800x800 SVG viewBox and centers META', () => {
    expect(BOARD_VIEWBOX_SIZE).toBe(800);
    expect(BOARD_CENTER).toBe(400);
    expect(BOARD_LAYOUT.META.x).toBe(400);
    expect(BOARD_LAYOUT.META.y).toBe(400);

    for (const node of BOARD_NODES) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
      expect(Number.isFinite(node.width)).toBe(true);
      expect(Number.isFinite(node.height)).toBe(true);
      expect(node.x).toBeGreaterThanOrEqual(40);
      expect(node.x).toBeLessThanOrEqual(760);
      expect(node.y).toBeGreaterThanOrEqual(40);
      expect(node.y).toBeLessThanOrEqual(760);
    }
  });

  it('maintains continuous adjacent track steps and 90-degree rotational symmetry across quadrants', () => {
    for (let i = 0; i < 68; i += 1) {
      const current = BOARD_LAYOUT[`TRACK_${String(i).padStart(2, '0')}` as NodeId];
      const next =
        BOARD_LAYOUT[`TRACK_${String((i + 1) % 68).padStart(2, '0')}` as NodeId];
      const stepDist = distance(current, next);
      expect(stepDist).toBeGreaterThanOrEqual(26);
      expect(stepDist).toBeLessThanOrEqual(100);
    }

    const colors: PlayerColor[] = ['RED', 'YELLOW', 'BLUE', 'GREEN'];
    for (const color of colors) {
      const entryNode = BOARD_LAYOUT[EXPECTED_HOME_ENTRY[color]];
      const homeZero = BOARD_LAYOUT[`HOME_${color}_0` as NodeId];
      expect(distance(entryNode, homeZero)).toBeCloseTo(36, 4);

      for (let step = 0; step < 6; step += 1) {
        const a = BOARD_LAYOUT[`HOME_${color}_${step}` as NodeId];
        const b = BOARD_LAYOUT[`HOME_${color}_${step + 1}` as NodeId];
        expect(distance(a, b)).toBeCloseTo(36, 4);
      }

      const lastHome = BOARD_LAYOUT[`HOME_${color}_6` as NodeId];
      const metaGap =
        distance(lastHome, BOARD_LAYOUT.META) -
        BOARD_LAYOUT.META.width / 2 -
        18;
      expect(metaGap).toBeCloseTo(0, 4);

      const jailNode = BOARD_LAYOUT[`JAIL_${color}` as NodeId];
      const salidaNode = BOARD_LAYOUT[EXPECTED_SALIDA[color]];
      expect(distance(jailNode, salidaNode)).toBeGreaterThanOrEqual(100);
    }

    const rotateCcw90 = (node: { x: number; y: number }) => ({
      x: BOARD_CENTER + (node.y - BOARD_CENTER),
      y: BOARD_CENTER - (node.x - BOARD_CENTER),
    });

    for (let offset = 0; offset < 17; offset += 1) {
      const red = BOARD_LAYOUT[`TRACK_${String(offset).padStart(2, '0')}` as NodeId];
      const yellow =
        BOARD_LAYOUT[`TRACK_${String(17 + offset).padStart(2, '0')}` as NodeId];
      const blue =
        BOARD_LAYOUT[`TRACK_${String(34 + offset).padStart(2, '0')}` as NodeId];
      const green =
        BOARD_LAYOUT[`TRACK_${String(51 + offset).padStart(2, '0')}` as NodeId];

      const rotatedRed = rotateCcw90(red);
      expect(yellow.x).toBeCloseTo(rotatedRed.x, 4);
      expect(yellow.y).toBeCloseTo(rotatedRed.y, 4);

      const rotatedYellow = rotateCcw90(yellow);
      expect(blue.x).toBeCloseTo(rotatedYellow.x, 4);
      expect(blue.y).toBeCloseTo(rotatedYellow.y, 4);

      const rotatedBlue = rotateCcw90(blue);
      expect(green.x).toBeCloseTo(rotatedBlue.x, 4);
      expect(green.y).toBeCloseTo(rotatedBlue.y, 4);
    }
  });

  it('prevents coordinate collisions across all pairs of the 101 board nodes', () => {
    for (let i = 0; i < BOARD_NODES.length; i += 1) {
      for (let j = i + 1; j < BOARD_NODES.length; j += 1) {
        const minGap = distance(BOARD_NODES[i], BOARD_NODES[j]);
        expect(minGap).toBeGreaterThanOrEqual(27);
      }
    }
  });

  it('positions multiple tokens inside jails and shared board cells without overlapping', () => {
    const jailSpots = ([0, 1, 2, 3] as TokenId[]).map((tokenId) =>
      getTokenPosition('JAIL_RED', tokenId, 4, tokenId),
    );
    for (let i = 0; i < jailSpots.length; i += 1) {
      expect(distance(jailSpots[i], BOARD_LAYOUT.JAIL_RED)).toBeLessThanOrEqual(45);
      for (let j = i + 1; j < jailSpots.length; j += 1) {
        expect(distance(jailSpots[i], jailSpots[j])).toBeGreaterThanOrEqual(24);
      }
    }

    const fixedSlotTwo = getTokenPosition('JAIL_RED', 0, 1, 2);
    expect(fixedSlotTwo.x).toBeCloseTo(jailSpots[2].x, 5);
    expect(fixedSlotTwo.y).toBeCloseTo(jailSpots[2].y, 5);

    const singleTrack = getTokenPosition('TRACK_00', 0, 1, 0);
    expect(singleTrack.x).toBe(BOARD_LAYOUT.TRACK_00.x);
    expect(singleTrack.y).toBe(BOARD_LAYOUT.TRACK_00.y);

    const sharedTrack = [0, 1, 2].map((slot) =>
      getTokenPosition('TRACK_00', slot, 3),
    );
    for (const pos of sharedTrack) {
      expect(Number.isFinite(pos.x)).toBe(true);
      expect(Number.isFinite(pos.y)).toBe(true);
      expect(distance(pos, BOARD_LAYOUT.TRACK_00)).toBeLessThanOrEqual(40);
    }
    expect(distance(sharedTrack[0], sharedTrack[1])).toBeGreaterThanOrEqual(10);
    expect(distance(sharedTrack[1], sharedTrack[2])).toBeGreaterThanOrEqual(10);

    const sharedMeta = [0, 1, 2, 3].map((slot) =>
      getTokenPosition('META', slot, 4),
    );
    for (const pos of sharedMeta) {
      expect(distance(pos, BOARD_LAYOUT.META)).toBeLessThanOrEqual(32);
    }
    expect(distance(sharedMeta[0], sharedMeta[1])).toBeGreaterThanOrEqual(14);
  });

  it('resolves nearest valid node for pointer hit-testing and ignores out-of-range drops', () => {
    const target = BOARD_LAYOUT.TRACK_17;
    expect(findNearestNodeId({ x: target.x + 8, y: target.y - 6 }, 28)).toBe(
      'TRACK_17',
    );

    expect(findNearestNodeId({ x: 12, y: 12 }, 25)).toBeNull();

    const filtered = findNearestNodeId(
      { x: BOARD_LAYOUT.TRACK_00.x + 4, y: BOARD_LAYOUT.TRACK_00.y },
      35,
      ['TRACK_05', 'TRACK_06'],
    );
    expect(filtered).toBeNull();

    const matchedFiltered = findNearestNodeId(
      { x: BOARD_LAYOUT.TRACK_05.x + 10, y: BOARD_LAYOUT.TRACK_05.y + 5 },
      35,
      ['TRACK_05', 'TRACK_06'],
    );
    expect(matchedFiltered).toBe('TRACK_05');
  });

  it('aligns tip neighbors symmetrically beside each arm tip and curves corner arcs inward toward META', () => {
    expect(BOARD_LAYOUT.TRACK_62.y).toBeCloseTo(BOARD_LAYOUT.TRACK_63.y, 4);
    expect(BOARD_LAYOUT.TRACK_64.y).toBeCloseTo(BOARD_LAYOUT.TRACK_63.y, 4);
    expect(BOARD_LAYOUT.TRACK_63.x).toBe(BOARD_CENTER);
    expect(BOARD_LAYOUT.TRACK_63.x - BOARD_LAYOUT.TRACK_62.x).toBeCloseTo(
      BOARD_LAYOUT.TRACK_64.x - BOARD_LAYOUT.TRACK_63.x,
      4,
    );

    expect(BOARD_LAYOUT.TRACK_11.x).toBeCloseTo(BOARD_LAYOUT.TRACK_12.x, 4);
    expect(BOARD_LAYOUT.TRACK_13.x).toBeCloseTo(BOARD_LAYOUT.TRACK_12.x, 4);
    expect(BOARD_LAYOUT.TRACK_28.y).toBeCloseTo(BOARD_LAYOUT.TRACK_29.y, 4);
    expect(BOARD_LAYOUT.TRACK_30.y).toBeCloseTo(BOARD_LAYOUT.TRACK_29.y, 4);
    expect(BOARD_LAYOUT.TRACK_45.x).toBeCloseTo(BOARD_LAYOUT.TRACK_46.x, 4);
    expect(BOARD_LAYOUT.TRACK_47.x).toBeCloseTo(BOARD_LAYOUT.TRACK_46.x, 4);

    for (let q = 0; q < 4; q += 1) {
      const base = q * 17;
      const start = BOARD_LAYOUT[`TRACK_${String(base).padStart(2, '0')}` as NodeId];
      const end =
        BOARD_LAYOUT[`TRACK_${String(base + 7).padStart(2, '0')}` as NodeId];
      const chordMid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      const chordDist = distance(chordMid, BOARD_LAYOUT.META);

      for (let k = 1; k <= 6; k += 1) {
        const curved =
          BOARD_LAYOUT[`TRACK_${String(base + k).padStart(2, '0')}` as NodeId];
        if (k === 3 || k === 4) {
          expect(distance(curved, BOARD_LAYOUT.META)).toBeLessThan(chordDist);
        }
        expect(distance(curved, BOARD_LAYOUT.META)).toBeLessThan(
          distance(start, BOARD_LAYOUT.META),
        );
      }
    }
  });
});
