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
  ParticipantInfo,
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

export function buildJailOuterPath(h = 120, rOuter = 20): string {
  return [
    `M -60 ${-h}`,
    `L ${h} ${-h}`,
    `L ${h} ${h - rOuter}`,
    `A ${rOuter} ${rOuter} 0 0 1 ${h - rOuter} ${h}`,
    `L ${-h} ${h}`,
    `L ${-h} -60`,
    `A 60 60 0 0 1 -60 ${-h}`,
    'Z',
  ].join(' ');
}

export function buildJailInnerPath(h = 120, bandWidth = 18, rOuterIn = 12): string {
  const hi = h - bandWidth;
  const rIn = 60 - bandWidth;
  return [
    `M -60 ${-hi}`,
    `L ${hi} ${-hi}`,
    `L ${hi} ${hi - rOuterIn}`,
    `A ${rOuterIn} ${rOuterIn} 0 0 1 ${hi - rOuterIn} ${hi}`,
    `L ${-hi} ${hi}`,
    `L ${-hi} -60`,
    `A ${rIn} ${rIn} 0 0 1 -60 ${-hi}`,
    'Z',
  ].join(' ');
}

function buildJailPath(h: number, _rAccordion = 60, rOuter = 20): string {
  return buildJailOuterPath(h, rOuter);
}

function JailCellExtras({ node }: { node: BoardNodeLayout }) {
  const rot = node.ownerColor ? (JAIL_ROTATION_DEG[node.ownerColor] ?? 0) : 0;
  return (
    <path
      d={buildJailInnerPath(node.width / 2, 18, 12)}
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
  lastMoveFromIds,
  lastMoveToIds,
}: {
  recommendedTargetIds: ReadonlySet<NodeId>;
  lastMoveFromIds?: ReadonlySet<NodeId>;
  lastMoveToIds?: ReadonlySet<NodeId>;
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
        const isLastFrom = lastMoveFromIds?.has(node.nodeId) ?? false;
        const isLastTo = lastMoveToIds?.has(node.nodeId) ?? false;
        const wedgePath = getCornerWedgePath(node);
        if (wedgePath) {
          return (
            <g
              key={node.nodeId}
              data-node-id={node.nodeId}
              data-node-kind={node.kind}
              data-recommended-target={isRecommended ? 'true' : undefined}
              data-last-move-from={isLastFrom ? 'true' : undefined}
              data-last-move-to={isLastTo ? 'true' : undefined}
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
            data-last-move-from={isLastFrom ? 'true' : undefined}
            data-last-move-to={isLastTo ? 'true' : undefined}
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

function BoardNodeOverlayShape({
  node,
  fill,
  fillOpacity,
  stroke,
  strokeWidth,
  strokeDasharray,
  className,
  dataAttr,
}: {
  node: BoardNodeLayout;
  fill: string;
  fillOpacity: number;
  stroke: string;
  strokeWidth: number;
  strokeDasharray?: string;
  className?: string;
  dataAttr?: Record<string, string>;
}) {
  const wedgePath = getCornerWedgePath(node);
  if (wedgePath) {
    return (
      <path
        {...dataAttr}
        className={className}
        d={wedgePath}
        fill={fill}
        fillOpacity={fillOpacity}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeDasharray={strokeDasharray}
        strokeLinejoin="round"
      />
    );
  }
  if (node.kind === 'JAIL') {
    const jailRot = node.ownerColor
      ? (JAIL_ROTATION_DEG[node.ownerColor] ?? 0)
      : 0;
    return (
      <path
        {...dataAttr}
        className={className}
        d={buildJailPath(node.width / 2, 60, 20)}
        transform={`translate(${node.x}, ${node.y}) rotate(${node.angleDeg + jailRot})`}
        fill={fill}
        fillOpacity={fillOpacity}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeDasharray={strokeDasharray}
      />
    );
  }
  const rx = node.kind === 'META' ? 28 : 2;
  return (
    <rect
      {...dataAttr}
      className={className}
      x={-node.width / 2}
      y={-node.height / 2}
      width={node.width}
      height={node.height}
      rx={rx}
      fill={fill}
      fillOpacity={fillOpacity}
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeDasharray={strokeDasharray}
      transform={`translate(${node.x}, ${node.y}) rotate(${node.angleDeg})`}
    />
  );
}

export function LastMoveCellsOverlay({
  fromIds,
  toIds,
}: {
  fromIds: ReadonlySet<NodeId>;
  toIds: ReadonlySet<NodeId>;
}) {
  const uniqueIds = Array.from(new Set<NodeId>([...fromIds, ...toIds]));
  if (uniqueIds.length === 0) {
    return null;
  }
  return (
    <g pointerEvents="none">
      {uniqueIds.map((nodeId) => {
        const node = BOARD_LAYOUT[nodeId];
        if (!node) {
          return null;
        }
        const isDest = toIds.has(nodeId);
        return (
          <BoardNodeOverlayShape
            key={nodeId}
            node={node}
            fill="#0ea5e9"
            fillOpacity={isDest ? 0.24 : 0.12}
            stroke="#0284c7"
            strokeWidth={isDest ? 2.8 : 2}
            strokeDasharray={isDest ? undefined : '5 3'}
          />
        );
      })}
    </g>
  );
}

export function RecommendedCellsOverlay({
  recommendedIds,
}: {
  recommendedIds: ReadonlySet<NodeId>;
}) {
  if (recommendedIds.size === 0) {
    return null;
  }
  return (
    <g pointerEvents="none">
      {Array.from(recommendedIds).map((nodeId) => {
        const node = BOARD_LAYOUT[nodeId];
        if (!node) {
          return null;
        }
        return (
          <BoardNodeOverlayShape
            key={nodeId}
            node={node}
            className={styles.targetPulse}
            fill="#f59e0b"
            fillOpacity={0.36}
            stroke="#d97706"
            strokeWidth={3.2}
            strokeDasharray="5 3"
            dataAttr={{
              'data-recommended-overlay': 'true',
              'data-node-id': nodeId,
            }}
          />
        );
      })}
    </g>
  );
}

function TokenOutlineShape({
  radius,
  depthY,
  outset,
  stroke,
  strokeWidth,
  strokeDasharray,
  isPrimaryOutline = true,
}: {
  radius: number;
  depthY: number;
  outset: number;
  stroke: string;
  strokeWidth: number;
  strokeDasharray?: string;
  isPrimaryOutline?: boolean;
}) {
  const outlineRadius = radius + outset;
  return (
    <rect
      data-token-outline={isPrimaryOutline ? 'true' : undefined}
      x={-outlineRadius}
      y={-outlineRadius}
      width={outlineRadius * 2}
      height={outlineRadius * 2 + depthY}
      rx={outlineRadius}
      ry={outlineRadius}
      fill="none"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeDasharray={strokeDasharray}
      pointerEvents="none"
    />
  );
}

export function TokenPieceVisual({
  token,
  radius,
  isSelected,
  isRecommended,
  isLastMoved = false,
  isStaged,
  isDragging,
}: {
  token: TokenSnapshot;
  radius: number;
  isSelected: boolean;
  isRecommended: boolean;
  isLastMoved?: boolean;
  isStaged: boolean;
  isDragging: boolean;
}) {
  const palette = COLOR_PALETTES[token.color];
  const depthY = isDragging ? 5 : 2.5;
  return (
    <g>
      {isLastMoved && !isSelected && !isStaged && (
        <>
          <TokenOutlineShape
            radius={radius}
            depthY={depthY}
            outset={1.9}
            stroke="#ffffff"
            strokeWidth={2}
            isPrimaryOutline={false}
          />
          <TokenOutlineShape
            radius={radius}
            depthY={depthY}
            outset={3}
            stroke="#0284c7"
            strokeWidth={2.4}
          />
        </>
      )}
      {isRecommended && (
        <TokenOutlineShape
          radius={radius}
          depthY={depthY}
          outset={3.8}
          stroke="#d97706"
          strokeWidth={2.4}
          strokeDasharray="4 3"
        />
      )}
      {(isSelected || isStaged) && (
        <>
          <TokenOutlineShape
            radius={radius}
            depthY={depthY}
            outset={2}
            stroke="#ffffff"
            strokeWidth={2.2}
            isPrimaryOutline={false}
          />
          <TokenOutlineShape
            radius={radius}
            depthY={depthY}
            outset={3.2}
            stroke={isStaged ? '#0d9488' : '#f59e0b'}
            strokeWidth={2.5}
          />
        </>
      )}
      <circle
        cx={0}
        cy={depthY}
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
    </g>
  );
}

export function BoardTokenItem({
  entry,
  turnPhase,
  isSelected,
  isRecommended,
  isLastMoved = false,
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
  isLastMoved?: boolean;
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
      data-last-moved={isLastMoved ? 'true' : undefined}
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
        isLastMoved={isLastMoved}
        isStaged={isStaged}
        isDragging={isDraggingThis}
      />
    </g>
  );
}

export function JailExitOverlayLayer({
  jailNodeId,
  onJailExitAll,
}: {
  jailNodeId: NodeId | null;
  onJailExitAll?: () => void;
}) {
  if (!jailNodeId || !onJailExitAll) {
    return null;
  }
  const node = BOARD_LAYOUT[jailNodeId];
  if (!node || node.kind !== 'JAIL') {
    return null;
  }
  const jailRot = node.ownerColor
    ? (JAIL_ROTATION_DEG[node.ownerColor] ?? 0)
    : 0;

  return (
    <g
      data-jail-exit-target="true"
      data-node-id={jailNodeId}
      className={styles.targetInteractive}
      role="button"
      tabIndex={0}
      aria-label="Sacar fichas de la cárcel"
      transform={`translate(${node.x}, ${node.y}) rotate(${node.angleDeg + jailRot})`}
      onClick={(event) => {
        event.stopPropagation();
        onJailExitAll();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onJailExitAll();
        }
      }}
    >
      <path
        className={styles.targetPulse}
        d={buildJailInnerPath(node.width / 2, 18, 12)}
        fill="#f59e0b"
        fillOpacity={0.22}
        stroke="#b45309"
        strokeWidth={3.2}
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

export function BoardParticipantBadgesLayer({
  participants,
  activeParticipantId,
  localParticipantId,
}: {
  participants?: readonly ParticipantInfo[];
  activeParticipantId: string | null;
  localParticipantId: string | null;
}) {
  if (!participants || participants.length === 0) {
    return null;
  }

  return (
    <g pointerEvents="none">
      {participants.map((participant) => {
        if (!participant.color) {
          return null;
        }
        const color = participant.color;
        const jail = BOARD_LAYOUT[`JAIL_${color}` as NodeId];
        if (!jail) {
          return null;
        }
        const isTopCorner = color === 'BLUE' || color === 'YELLOW';
        const badgeY = isTopCorner ? jail.y - 74 : jail.y + 74;
        const isActive = participant.participant_id === activeParticipantId;
        const isDisconnected = participant.connection_status === 'DISCONNECTED';
        const isLocal = participant.participant_id === localParticipantId;
        const palette = COLOR_PALETTES[color];

        const maxNameLen = participant.is_bot ? 11 : isDisconnected ? 11 : 16;
        const rawName = participant.display_name.trim() || palette.label;
        const truncatedName =
          rawName.length > maxNameLen
            ? `${rawName.slice(0, maxNameLen - 1)}…`
            : rawName;

        const titleParts = [rawName, palette.label];
        if (participant.is_bot) {
          titleParts.push('Bot');
        }
        if (isLocal) {
          titleParts.push('Tú');
        }
        if (isActive) {
          titleParts.push('Turno actual');
        }
        if (isDisconnected) {
          titleParts.push('Desconectado');
        }

        const pillWidth = 166;
        const pillHeight = 24;
        const textX = -pillWidth / 2 + 22;

        return (
          <g
            key={participant.participant_id}
            data-board-participant={participant.participant_id}
            data-participant-color={color}
            data-active-turn={isActive ? 'true' : undefined}
            data-connection-status={participant.connection_status}
            transform={`translate(${jail.x}, ${badgeY})`}
            opacity={isDisconnected ? 0.56 : 1}
          >
            <title>{titleParts.join(' · ')}</title>
            <rect
              x={-pillWidth / 2}
              y={-pillHeight / 2}
              width={pillWidth}
              height={pillHeight}
              rx={12}
              fill={isActive ? palette.softFill : '#ffffff'}
              stroke={isActive ? palette.fill : '#1e1915'}
              strokeWidth={isActive ? 2.5 : 1.75}
            />
            <circle
              cx={-pillWidth / 2 + 12}
              cy={0}
              r={4.5}
              fill={isDisconnected ? '#9ca3af' : palette.fill}
              stroke="#1e1915"
              strokeWidth={1.25}
            />
            <text
              x={textX}
              y={3.8}
              textAnchor="start"
              fontSize="11"
              fontWeight="800"
              fill={isDisconnected ? '#5c5246' : '#1e1915'}
              textDecoration={isDisconnected ? 'line-through' : undefined}
            >
              {truncatedName}
            </text>
            {participant.is_bot && (
              <g transform={`translate(${pillWidth / 2 - 22}, 0)`}>
                <rect
                  x={-16}
                  y={-8}
                  width={32}
                  height={16}
                  rx={8}
                  fill="#ebe1cf"
                  stroke="#1e1915"
                  strokeWidth={1.2}
                />
                <text
                  x={0}
                  y={3}
                  textAnchor="middle"
                  fontSize="8.5"
                  fontWeight="900"
                  fill="#1e1915"
                >
                  BOT
                </text>
              </g>
            )}
            {!participant.is_bot && isDisconnected && (
              <text
                x={pillWidth / 2 - 8}
                y={3.5}
                textAnchor="end"
                fontSize="8.5"
                fontWeight="800"
                fill="#991b1b"
              >
                Desc.
              </text>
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
