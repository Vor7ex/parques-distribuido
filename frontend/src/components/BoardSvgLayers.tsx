import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import {
  BOARD_CENTER,
  BOARD_LAYOUT,
  BOARD_NODES,
  type BoardNodeLayout,
} from '../contracts/boardLayout';
import { COLOR_ORDER } from '../contracts/boardRules';
import type {
  DieValue,
  NodeId,
  TokenSnapshot,
  TurnPhase,
} from '../contracts/events';
import styles from './BoardSvg.module.css';
import {
  buildHomeSpineLine,
  COLOR_PALETTES,
  formatCellLabel,
  type StagedSplitMove,
  type TargetOption,
  type TokenRenderEntry,
} from './boardSvgLogic';

function rotateCornerPoint(dx: number, dy: number, q: number): { x: number; y: number } {
  const turns = ((q % 4) + 4) % 4;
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

function getCornerWedgePath(node: BoardNodeLayout): string | null {
  if (!node.nodeId.startsWith('TRACK_')) {
    return null;
  }
  const idx = Number(node.nodeId.slice(6));
  const local = idx % 17;
  if (local < 1 || local > 6) {
    return null;
  }
  const q = Math.floor(idx / 17);
  const arcCx = 198;
  const arcCy = 198;
  const rInner = 60;
  const rOuter = 152;
  const a0 = Math.PI + ((local - 1) * (Math.PI / 2)) / 6;
  const a1 = Math.PI + (local * (Math.PI / 2)) / 6;

  const p1 = rotateCornerPoint(arcCx + rInner * Math.cos(a0), arcCy + rInner * Math.sin(a0), q);
  const p2 = rotateCornerPoint(arcCx + rOuter * Math.cos(a0), arcCy + rOuter * Math.sin(a0), q);
  const p3 = rotateCornerPoint(arcCx + rOuter * Math.cos(a1), arcCy + rOuter * Math.sin(a1), q);
  const p4 = rotateCornerPoint(arcCx + rInner * Math.cos(a1), arcCy + rInner * Math.sin(a1), q);

  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `L ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 0 1 ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `L ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 0 0 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function getNodeFill(node: BoardNodeLayout): string {
  if (node.kind === 'META') {
    return '#fdf7df';
  }
  if (node.ownerColor) {
    return COLOR_PALETTES[node.ownerColor].fill;
  }
  if (node.kind === 'SEGURO') {
    return '#dfd2b5';
  }
  return '#ffffff';
}

const JAIL_ROTATION_DEG: Record<string, number> = {
  RED: 0,
  YELLOW: -90,
  BLUE: 180,
  GREEN: 90,
};

function buildJailPath(h: number, rAccordion: number, rOuter: number): string {
  return [
    `M ${-h + rAccordion} ${-h}`,
    `L ${h} ${-h}`,
    `L ${h} ${h - rOuter}`,
    `A ${rOuter} ${rOuter} 0 0 1 ${h - rOuter} ${h}`,
    `L ${-h} ${h}`,
    `L ${-h} ${-h + rAccordion}`,
    `A ${rAccordion} ${rAccordion} 0 0 1 ${-h + rAccordion} ${-h}`,
    'Z',
  ].join(' ');
}

function JailCellExtras({ node }: { node: BoardNodeLayout }) {
  const inset = 16;
  const hi = node.width / 2 - inset;
  const rot = node.ownerColor ? (JAIL_ROTATION_DEG[node.ownerColor] ?? 0) : 0;
  return (
    <path
      d={buildJailPath(hi, 60, 12)}
      transform={`rotate(${rot})`}
      fill="#fbf8f1"
      stroke="#1e1915"
      strokeWidth={1.75}
      pointerEvents="none"
    />
  );
}

function MetaCellExtras() {
  const h = 90;
  return (
    <g pointerEvents="none">
      <defs>
        <clipPath id="meta-round-clip">
          <rect x={-h} y={-h} width={h * 2} height={h * 2} rx={28} />
        </clipPath>
      </defs>
      <g clipPath="url(#meta-round-clip)">
        <polygon
          points={`${-h},${-h} ${h},${-h} 0,0`}
          fill={COLOR_PALETTES.BLUE.fill}
          stroke="#1e1915"
          strokeWidth={1.75}
        />
        <polygon
          points={`${h},${-h} ${h},${h} 0,0`}
          fill={COLOR_PALETTES.YELLOW.fill}
          stroke="#1e1915"
          strokeWidth={1.75}
        />
        <polygon
          points={`${h},${h} ${-h},${h} 0,0`}
          fill={COLOR_PALETTES.RED.fill}
          stroke="#1e1915"
          strokeWidth={1.75}
        />
        <polygon
          points={`${-h},${h} ${-h},${-h} 0,0`}
          fill={COLOR_PALETTES.GREEN.fill}
          stroke="#1e1915"
          strokeWidth={1.75}
        />
      </g>
      <rect
        x={-h}
        y={-h}
        width={h * 2}
        height={h * 2}
        rx={28}
        fill="none"
        stroke="#1e1915"
        strokeWidth={1.75}
      />
    </g>
  );
}

export function BoardBaseLayer({
  recommendedTargetIds,
}: {
  recommendedTargetIds: ReadonlySet<NodeId>;
}) {
  return (
    <g>
      <rect
        x={14}
        y={14}
        width={772}
        height={772}
        rx={30}
        fill="#ebe4d5"
        stroke="#1e1915"
        strokeWidth={3}
      />
      {COLOR_ORDER.map((color) => {
        const line = buildHomeSpineLine(color);
        const palette = COLOR_PALETTES[color];
        return (
          <line
            key={color}
            x1={line.x1}
            y1={line.y1}
            x2={line.x2}
            y2={line.y2}
            stroke={palette.fill}
            strokeWidth={3.5}
            strokeOpacity={0.65}
            pointerEvents="none"
          />
        );
      })}
      {BOARD_NODES.map((node) => {
        const isRecommended = recommendedTargetIds.has(node.nodeId);
        const wedgePath = getCornerWedgePath(node);
        if (wedgePath) {
          return (
            <g
              key={node.nodeId}
              data-node-id={node.nodeId}
              data-node-kind={node.kind}
              data-recommended-target={isRecommended ? 'true' : undefined}
            >
              <path
                d={wedgePath}
                fill={getNodeFill(node)}
                stroke={isRecommended ? '#b45309' : '#1e1915'}
                strokeWidth={isRecommended ? 3 : 1.75}
                strokeLinejoin="round"
              />
            </g>
          );
        }
        const rx = node.kind === 'META' ? 28 : 0;
        const jailRot =
          node.kind === 'JAIL' && node.ownerColor
            ? (JAIL_ROTATION_DEG[node.ownerColor] ?? 0)
            : 0;
        return (
          <g
            key={node.nodeId}
            data-node-id={node.nodeId}
            data-node-kind={node.kind}
            data-recommended-target={isRecommended ? 'true' : undefined}
            transform={`translate(${node.x}, ${node.y}) rotate(${node.angleDeg})`}
          >
            {node.kind === 'JAIL' ? (
              <path
                d={buildJailPath(node.width / 2, 60, 20)}
                transform={`rotate(${jailRot})`}
                fill={getNodeFill(node)}
                stroke={isRecommended ? '#b45309' : '#1e1915'}
                strokeWidth={isRecommended ? 3 : 1.75}
              />
            ) : (
              <rect
                x={-node.width / 2}
                y={-node.height / 2}
                width={node.width}
                height={node.height}
                rx={rx}
                fill={getNodeFill(node)}
                stroke={isRecommended ? '#b45309' : '#1e1915'}
                strokeWidth={isRecommended ? 3 : 1.75}
              />
            )}
            {node.kind === 'JAIL' ? (
              <JailCellExtras node={node} />
            ) : node.kind === 'META' ? (
              <MetaCellExtras />
            ) : node.kind === 'SEGURO' || node.kind === 'SALIDA' ? (
              <text
                x={0}
                y={3.5}
                textAnchor="middle"
                fontSize="10"
                fontWeight="900"
                letterSpacing="0.04em"
                fill={
                  node.kind === 'SALIDA' && node.ownerColor !== 'YELLOW'
                    ? '#ffffff'
                    : '#1e1915'
                }
                transform={node.width < node.height ? 'rotate(-90)' : undefined}
                pointerEvents="none"
              >
                {node.kind}
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

export function TokenPieceVisual({
  token,
  radius,
  isSelected,
  isRecommended,
  isStaged,
  isDragging,
}: {
  token: TokenSnapshot;
  radius: number;
  isSelected: boolean;
  isRecommended: boolean;
  isStaged: boolean;
  isDragging: boolean;
}) {
  const palette = COLOR_PALETTES[token.color];
  return (
    <g>
      {isRecommended && (
        <circle
          cx={0}
          cy={0}
          r={radius + 5}
          fill="none"
          stroke="#d97706"
          strokeWidth={2.5}
          strokeDasharray="4 3"
        />
      )}
      {(isSelected || isStaged) && (
        <circle
          cx={0}
          cy={0}
          r={radius + 4}
          fill="none"
          stroke={isStaged ? '#0d9488' : '#1e1915'}
          strokeWidth={2.6}
        />
      )}
      <circle
        cx={0}
        cy={isDragging ? 5 : 2.5}
        r={radius}
        fill={palette.side}
        stroke="#1e1915"
        strokeWidth={1.8}
      />
      <circle
        cx={0}
        cy={0}
        r={radius}
        fill={palette.fill}
        stroke="#1e1915"
        strokeWidth={1.8}
      />
      <circle
        cx={-radius * 0.28}
        cy={-radius * 0.28}
        r={radius * 0.24}
        fill="#ffffff"
        fillOpacity={0.45}
        pointerEvents="none"
      />
      <text
        x={0}
        y={3.6}
        textAnchor="middle"
        fontSize={radius > 11 ? '11' : '9'}
        fontWeight="900"
        fill="#ffffff"
        stroke="#1e1915"
        strokeWidth={0.6}
        paintOrder="stroke"
        pointerEvents="none"
      >
        {token.token_id + 1}
      </text>
    </g>
  );
}

export function BoardTokenItem({
  entry,
  turnPhase,
  isSelected,
  isRecommended,
  isStaged,
  isDraggingThis,
  onPointerDown,
  onActivate,
  onClearClickSuppress,
}: {
  entry: TokenRenderEntry;
  turnPhase: TurnPhase | null;
  isSelected: boolean;
  isRecommended: boolean;
  isStaged: boolean;
  isDraggingThis: boolean;
  onPointerDown: (
    event: ReactPointerEvent<SVGGElement>,
    token: TokenSnapshot,
  ) => void;
  onActivate: (token: TokenSnapshot) => void;
  onClearClickSuppress: () => boolean;
}) {
  const { token, effectiveNode, pos, radius, interactive } = entry;
  const key = `${token.participant_id}-${token.token_id}`;
  const labelPrefix =
    turnPhase === 'WAIT_CROWN_CHOICE' ? 'Coronar ficha' : 'Ficha';
  const className = isDraggingThis
    ? styles.tokenDragging
    : interactive
      ? styles.tokenInteractive
      : undefined;

  return (
    <g
      data-token-key={key}
      data-token-color={token.color}
      data-token-node={effectiveNode}
      data-token-selected={isSelected ? 'true' : 'false'}
      data-token-recommended={isRecommended ? 'true' : 'false'}
      data-token-staged={isStaged ? 'true' : undefined}
      className={className}
      pointerEvents={interactive ? 'auto' : 'none'}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={
        interactive
          ? `${labelPrefix} ${token.token_id + 1} ${COLOR_PALETTES[token.color].label}`
          : undefined
      }
      transform={`translate(${pos.x}, ${pos.y})`}
      opacity={isDraggingThis ? 0 : 1}
      onPointerDown={
        interactive ? (event) => onPointerDown(event, token) : undefined
      }
      onClick={
        interactive
          ? (event) => {
              event.stopPropagation();
              if (onClearClickSuppress()) {
                return;
              }
              onActivate(token);
            }
          : undefined
      }
      onKeyDown={
        interactive
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onActivate(token);
              }
            }
          : undefined
      }
    >
      <TokenPieceVisual
        token={token}
        radius={radius}
        isSelected={isSelected}
        isRecommended={isRecommended}
        isStaged={isStaged}
        isDragging={isDraggingThis}
      />
    </g>
  );
}

export function TargetsOverlayLayer({
  targets,
  hoveredTargetNodeId,
  onSelectTarget,
}: {
  targets: readonly TargetOption[];
  hoveredTargetNodeId: NodeId | null;
  onSelectTarget: (target: TargetOption) => void;
}) {
  if (targets.length === 0) {
    return null;
  }

  const handleKeyDown = (
    event: ReactKeyboardEvent<SVGGElement>,
    target: TargetOption,
  ) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelectTarget(target);
    }
  };

  return (
    <g>
      {targets.map((target) => {
        const node = BOARD_LAYOUT[target.nodeId];
        const isHovered = hoveredTargetNodeId === target.nodeId;
        const wedgePath = getCornerWedgePath(node);
        const rx = node.kind === 'META' ? 28 : 2;
        const highlightFill = isHovered ? '#10b981' : '#f59e0b';
        const highlightOpacity = isHovered ? 0.48 : 0.34;
        const highlightStroke = isHovered ? '#047857' : '#b45309';
        const highlightStrokeWidth = isHovered ? 3.5 : 2.6;

        return (
          <g
            key={target.nodeId}
            data-valid-target="true"
            data-node-id={target.nodeId}
            data-drop-active={isHovered ? 'true' : undefined}
            className={styles.targetInteractive}
            role="button"
            tabIndex={0}
            aria-label={`Mover a ${formatCellLabel(node)} (${target.label})`}
            onClick={(event) => {
              event.stopPropagation();
              onSelectTarget(target);
            }}
            onKeyDown={(event) => handleKeyDown(event, target)}
          >
            {wedgePath ? (
              <path
                className={isHovered ? undefined : styles.targetPulse}
                d={wedgePath}
                fill={highlightFill}
                fillOpacity={highlightOpacity}
                stroke={highlightStroke}
                strokeWidth={highlightStrokeWidth}
                strokeLinejoin="round"
              />
            ) : (
              <rect
                className={isHovered ? undefined : styles.targetPulse}
                x={-node.width / 2 - 2}
                y={-node.height / 2 - 2}
                width={node.width + 4}
                height={node.height + 4}
                rx={rx}
                fill={highlightFill}
                fillOpacity={highlightOpacity}
                stroke={highlightStroke}
                strokeWidth={highlightStrokeWidth}
                transform={`translate(${node.x}, ${node.y}) rotate(${node.angleDeg})`}
              />
            )}
          </g>
        );
      })}
    </g>
  );
}

export function BoardHudBanner({
  stagedMove,
  isLocalTurn,
  jailSingleMoveDie,
  turnPhase,
  onConfirmSingle,
  onCancel,
}: {
  stagedMove: StagedSplitMove | null;
  isLocalTurn: boolean;
  jailSingleMoveDie: DieValue | null | undefined;
  turnPhase: TurnPhase | null;
  onConfirmSingle: () => void;
  onCancel: () => void;
}) {
  if (stagedMove) {
    return (
      <div className={styles.hudBanner} role="status">
        <p className={styles.hudText}>
          Primer dado aplicado (+{stagedMove.usedSteps}). Elige otra ficha
          para mover {stagedMove.remainingDie}.
        </p>
        <div className={styles.hudActions}>
          <button
            type="button"
            className={`tactile-btn tactile-btn--primary ${styles.hudButton}`}
            onClick={onConfirmSingle}
          >
            Confirmar solo este dado (+{stagedMove.usedSteps})
          </button>
          <button
            type="button"
            className={`tactile-btn tactile-btn--secondary ${styles.hudButton}`}
            onClick={onCancel}
          >
            Cancelar
          </button>
        </div>
      </div>
    );
  }

  let message: string | null = null;
  if (isLocalTurn && jailSingleMoveDie != null) {
    message = `Selecciona una ficha en juego para avanzar ${jailSingleMoveDie} casillas tras salir de la cárcel.`;
  } else if (isLocalTurn && turnPhase === 'WAIT_CROWN_CHOICE') {
    message = 'Tres pares seguidos: toca una de tus fichas para coronarla en META.';
  }

  if (!message) {
    return null;
  }

  return (
    <div className={styles.hudBanner} role="status">
      <p className={styles.hudText}>{message}</p>
    </div>
  );
}
