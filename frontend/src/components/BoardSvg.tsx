import { useEffect, useState } from 'react';
import { BOARD_VIEWBOX_SIZE } from '../contracts/boardLayout';
import type {
  DieValue,
  MovedTokenRecord,
  MoveIntent,
  NodeId,
  ParticipantInfo,
  PlayerColor,
  TokenId,
  TokenSnapshot,
  TurnPhase,
} from '../contracts/events';
import styles from './BoardSvg.module.css';
import {
  preloadDiceSprites,
  rollingDiceSprite,
  whiteDiceSprite,
} from './diceAssets';
import { ParquesTokenIcon } from './ParquesTokenIcon';
import {
  BoardBaseLayer,
  BoardTokenItem,
  JailExitOverlayLayer,
  LastMoveCellsOverlay,
  RecommendedCellsOverlay,
  TargetsOverlayLayer,
  TokenPieceVisual,
} from './BoardSvgLayers';
import {
  pickQuadrantDicePositions,
  type TokenRenderEntry,
} from './boardSvgLogic';
import { useBoardInteraction } from './useBoardInteraction';

export interface BoardSvgProps {
  tokens: readonly TokenSnapshot[];
  participants?: readonly ParticipantInfo[];
  localParticipantId: string | null;
  activeParticipantId: string | null;
  activeColor: PlayerColor | null;
  turnPhase: TurnPhase | null;
  pendingDice: readonly DieValue[] | null;
  recommendedMoves?: readonly MoveIntent[];
  lastMovedTokens?: readonly MovedTokenRecord[];
  jailSingleMoveDie?: DieValue | null;
  diceOverlay?: readonly DieValue[] | null;
  diceOverlayColor?: PlayerColor | null;
  isDiceRolling?: boolean;
  onMoveTokens: (moves: [MoveIntent] | [MoveIntent, MoveIntent]) => void;
  onJailExitAll?: () => void;
  onJailSingleMove?: (move: MoveIntent) => void;
  onCrownToken?: (tokenId: TokenId) => void;
  onStagedMoveChange?: (isStaged: boolean) => void;
  resetStagedRef?: React.MutableRefObject<(() => void) | null>;
}

const COLOR_ORDER_LABELS: Record<PlayerColor, string> = {
  RED: 'Rojo',
  YELLOW: 'Amarillo',
  BLUE: 'Azul',
  GREEN: 'Verde',
};

function ExternalPlayerBadge({
  participant,
  fallbackColor,
  activeParticipantId,
  localParticipantId,
  align = 'left',
  slotClassName = '',
}: {
  participant?: ParticipantInfo;
  fallbackColor: PlayerColor;
  activeParticipantId: string | null;
  localParticipantId: string | null;
  align?: 'left' | 'right';
  slotClassName?: string;
}) {
  if (!participant) {
    return (
      <div
        className={`${styles.badgeSpacer} ${slotClassName}`.trim()}
        aria-hidden="true"
      />
    );
  }

  const color = participant.color ?? fallbackColor;
  const isActive = participant.participant_id === activeParticipantId;
  const isLocal = participant.participant_id === localParticipantId;
  const isDisconnected = participant.connection_status === 'DISCONNECTED';

  const maxLen = 14;
  const rawName = participant.display_name.trim() || COLOR_ORDER_LABELS[color];
  const cleanName =
    rawName.replace(/\s*\([Tt]ú\)\s*/g, '').trim() || COLOR_ORDER_LABELS[color];
  const truncatedName =
    cleanName.length > maxLen ? `${cleanName.slice(0, maxLen - 1)}…` : cleanName;

  const titleParts = [cleanName, COLOR_ORDER_LABELS[color]];
  if (participant.is_bot) titleParts.push('Bot');
  if (isLocal) titleParts.push('Tú');
  if (isActive) titleParts.push('Turno actual');
  if (isDisconnected) titleParts.push('Desconectado');

  const isRtl = align === 'right';
  const hasStatusTag =
    isLocal || isActive || participant.is_bot || isDisconnected;

  return (
    <div
      className={`${styles.playerBadge} ${
        isRtl ? styles.playerBadgeRight : ''
      } ${
        isActive ? styles.playerBadgeActive : ''
      } ${isDisconnected ? styles.playerBadgeOffline : ''} ${slotClassName}`.trim()}
      data-board-participant={participant.participant_id}
      data-participant-color={color}
      data-active-turn={isActive ? 'true' : undefined}
      data-connection-status={participant.connection_status}
      title={titleParts.join(' · ')}
    >
      <ParquesTokenIcon
        color={color}
        size={26}
        ariaLabel={`Ficha ${COLOR_ORDER_LABELS[color]}`}
      />
      <div className={styles.badgeBody}>
        <span
          className={`${styles.badgeName} ${
            isDisconnected ? styles.badgeNameOffline : ''
          }`}
        >
          {truncatedName}
        </span>
        <div className={styles.badgeTags}>
          {isLocal && <span className={`${styles.tag} ${styles.tagSelf}`}>Tú</span>}
          {isActive && (
            <span className={`${styles.tag} ${styles.tagActive}`}>Turno</span>
          )}
          {participant.is_bot && (
            <span className={`${styles.tag} ${styles.tagBot}`}>BOT</span>
          )}
          {isDisconnected && (
            <span className={`${styles.tag} ${styles.tagOffline}`}>Desc.</span>
          )}
          {!hasStatusTag && (
            <span className={`${styles.tag} ${styles.tagColor}`}>
              {COLOR_ORDER_LABELS[color]}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function useBoardDiceState(
  activeColor: PlayerColor | null,
  isDiceRolling: boolean,
  selectedTokenId: TokenId | null,
  tokenPoints: ReadonlyArray<{ x: number; y: number }>,
) {
  const [prevRolling, setPrevRolling] = useState(isDiceRolling);
  const [prevColor, setPrevColor] = useState(activeColor);
  const [diceDismissed, setDiceDismissed] = useState(false);
  const [dicePositions, setDicePositions] = useState(() =>
    pickQuadrantDicePositions(activeColor, tokenPoints),
  );

  if (isDiceRolling !== prevRolling || activeColor !== prevColor) {
    setPrevRolling(isDiceRolling);
    setPrevColor(activeColor);
    if (isDiceRolling || activeColor !== prevColor) {
      setDiceDismissed(false);
      setDicePositions(pickQuadrantDicePositions(activeColor, tokenPoints));
    }
  }

  if (selectedTokenId !== null && !diceDismissed && !isDiceRolling) {
    setDiceDismissed(true);
  }

  return { diceDismissed, dicePositions };
}

export function BoardSvg({
  tokens,
  participants,
  localParticipantId,
  activeParticipantId,
  activeColor,
  turnPhase,
  pendingDice,
  recommendedMoves,
  lastMovedTokens = [],
  jailSingleMoveDie = null,
  diceOverlay = null,
  diceOverlayColor,
  isDiceRolling = false,
  onMoveTokens,
  onJailExitAll,
  onJailSingleMove,
  onCrownToken,
  onStagedMoveChange,
  resetStagedRef,
}: BoardSvgProps) {
  useEffect(() => {
    preloadDiceSprites();
  }, []);

  const board = useBoardInteraction({
    tokens,
    localParticipantId,
    activeParticipantId,
    turnPhase,
    pendingDice,
    recommendedMoves,
    jailSingleMoveDie,
    onMoveTokens,
    onJailExitAll,
    onJailSingleMove,
    onCrownToken,
  });

  useEffect(() => {
    if (resetStagedRef) {
      resetStagedRef.current = board.resetInteraction;
    }
  }, [board.resetInteraction, resetStagedRef]);

  useEffect(() => {
    onStagedMoveChange?.(board.stagedMove !== null);
  }, [board.stagedMove, onStagedMoveChange]);

  const lastMoveFromIds = new Set<NodeId>(
    lastMovedTokens.map((m) => m.from_node_id),
  );
  const lastMoveToIds = new Set<NodeId>(
    lastMovedTokens.map((m) => m.to_node_id),
  );
  const lastMovedTokenKeys = new Set<string>(
    lastMovedTokens.map((m) => `${m.participant_id}-${m.token_id}`),
  );

  const getActivePriority = (entry: TokenRenderEntry): number => {
    const { token } = entry;
    const isOwn = token.participant_id === localParticipantId;
    if (isOwn && board.selectedTokenId === token.token_id) {
      return 3;
    }
    if (isOwn && board.stagedMove?.tokenId === token.token_id) {
      return 2;
    }
    if (
      board.isLocalTurn &&
      isOwn &&
      board.recommendedTokenIds.has(token.token_id)
    ) {
      return 1;
    }
    return 0;
  };

  const orderedPassiveTokens = [...board.passiveTokens].sort((a, b) => {
    const aMoved = lastMovedTokenKeys.has(
      `${a.token.participant_id}-${a.token.token_id}`,
    )
      ? 1
      : 0;
    const bMoved = lastMovedTokenKeys.has(
      `${b.token.participant_id}-${b.token.token_id}`,
    )
      ? 1
      : 0;
    return aMoved - bMoved;
  });

  const orderedActiveTokens = [...board.activeTokens].sort(
    (a, b) => getActivePriority(a) - getActivePriority(b),
  );

  const renderEntry = (entry: TokenRenderEntry) => {
    const { token } = entry;
    const tokenKey = `${token.participant_id}-${token.token_id}`;
    const isOwn = token.participant_id === localParticipantId;
    const isDraggingThis =
      board.dragState?.moved === true &&
      board.dragState.token.participant_id === token.participant_id &&
      board.dragState.token.token_id === token.token_id;
    return (
      <BoardTokenItem
        key={tokenKey}
        entry={entry}
        turnPhase={turnPhase}
        isSelected={isOwn && board.selectedTokenId === token.token_id}
        isRecommended={
          board.isLocalTurn &&
          isOwn &&
          board.recommendedTokenIds.has(token.token_id)
        }
        isLastMoved={lastMovedTokenKeys.has(tokenKey)}
        isStaged={isOwn && board.stagedMove?.tokenId === token.token_id}
        isDraggingThis={isDraggingThis}
        onPointerDown={board.handleTokenPointerDown}
        onActivate={board.handleTokenActivate}
        onClearClickSuppress={board.consumeSuppressedClick}
      />
    );
  };

  const { diceDismissed, dicePositions } = useBoardDiceState(
    diceOverlayColor !== undefined ? diceOverlayColor : activeColor,
    isDiceRolling,
    board.selectedTokenId,
    [...board.passiveTokens, ...board.activeTokens].map((entry) => entry.pos),
  );

  const hasJailedLocalTokens =
    localParticipantId !== null &&
    tokens.some(
      (t) => t.participant_id === localParticipantId && t.steps_from_salida < 0,
    );
  const isPair = Boolean(
    pendingDice && pendingDice.length === 2 && pendingDice[0] === pendingDice[1],
  );
  const isJailExitStaged =
    board.stagedMove?.fromNodeId.startsWith('JAIL_') ?? false;
  const jailExitNodeId: NodeId | null =
    board.isLocalTurn &&
    turnPhase === 'WAIT_ACTION' &&
    isPair &&
    hasJailedLocalTokens &&
    jailSingleMoveDie == null &&
    activeColor &&
    !isJailExitStaged &&
    (onJailExitAll || (board.stagedMove && onJailSingleMove))
      ? (`JAIL_${activeColor}` as NodeId)
      : null;

  const participantsByColor = (participants ?? []).reduce<
    Partial<Record<PlayerColor, ParticipantInfo>>
  >((acc, p) => {
    if (p.color) {
      acc[p.color] = p;
    }
    return acc;
  }, {});

  const activeTokensForPlayer = tokens.filter(
    (t) => t.participant_id === activeParticipantId,
  );
  const inMetaCountForPlayer = activeTokensForPlayer.filter(
    (t) => t.node_id === 'META',
  ).length;
  const onBoardTokensForPlayer = activeTokensForPlayer.filter(
    (t) => t.steps_from_salida >= 0 && t.node_id !== 'META',
  );
  const isSingleDieRoll =
    (diceOverlay !== null &&
      diceOverlay !== undefined &&
      diceOverlay.length === 1) ||
    (inMetaCountForPlayer === 3 &&
      onBoardTokensForPlayer.length === 1 &&
      71 - onBoardTokensForPlayer[0].steps_from_salida <= 6);

  const diceToDisplay: readonly DieValue[] =
    diceOverlay && diceOverlay.length > 0
      ? diceOverlay
      : isSingleDieRoll
        ? [1]
        : [1, 1];

  return (
    <div className={styles.wrapper}>
      <div className={styles.boardArea}>
        <div className={styles.sideColumnLeft}>
          <ExternalPlayerBadge
            participant={participantsByColor.BLUE}
            fallbackColor="BLUE"
            activeParticipantId={activeParticipantId}
            localParticipantId={localParticipantId}
            align="right"
            slotClassName={styles.slotBlue}
          />
          <ExternalPlayerBadge
            participant={participantsByColor.GREEN}
            fallbackColor="GREEN"
            activeParticipantId={activeParticipantId}
            localParticipantId={localParticipantId}
            align="right"
            slotClassName={styles.slotGreen}
          />
        </div>

        <div className={styles.boardFrame}>
          <svg
            className={styles.boardSvg}
            viewBox={`0 0 ${BOARD_VIEWBOX_SIZE} ${BOARD_VIEWBOX_SIZE}`}
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="Tablero de Parqués Distribuido"
            onPointerMove={board.handleSvgPointerMove}
            onPointerUp={board.handleSvgPointerUp}
            onPointerCancel={board.cancelDrag}
            onClick={board.clearSelection}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                board.resetInteraction();
              }
            }}
          >
            <BoardBaseLayer
              recommendedTargetIds={board.recommendedTargetIds}
              lastMoveFromIds={lastMoveFromIds}
              lastMoveToIds={lastMoveToIds}
            />
            <LastMoveCellsOverlay
              fromIds={lastMoveFromIds}
              toIds={lastMoveToIds}
            />
            <RecommendedCellsOverlay
              recommendedIds={board.recommendedTargetIds}
            />
            <g>{orderedPassiveTokens.map(renderEntry)}</g>
            <g>{orderedActiveTokens.map(renderEntry)}</g>
            <JailExitOverlayLayer
              jailNodeId={jailExitNodeId}
              onJailExitAll={board.handleJailTargetClick}
            />
            <TargetsOverlayLayer
              targets={board.activeTargets}
              hoveredTargetNodeId={board.dragState?.hoveredTarget?.nodeId ?? null}
              onSelectTarget={(target) => {
                if (
                  board.activeTargetTokenId === null ||
                  localParticipantId === null
                ) {
                  return;
                }
                const token = board.tokensByKey.get(
                  `${localParticipantId}-${board.activeTargetTokenId}`,
                );
                if (token) {
                  board.commitMoveToTarget(token, target);
                }
              }}
            />
            {board.dragState?.moved && board.draggedEntry && (
              <g
                pointerEvents="none"
                transform={`translate(${board.dragState.currentPoint.x}, ${board.dragState.currentPoint.y})`}
              >
                <TokenPieceVisual
                  token={board.draggedEntry.token}
                  radius={board.draggedEntry.radius}
                  isSelected={
                    board.selectedTokenId === board.draggedEntry.token.token_id
                  }
                  isRecommended={
                    board.isLocalTurn &&
                    board.recommendedTokenIds.has(
                      board.draggedEntry.token.token_id,
                    )
                  }
                  isStaged={
                    board.stagedMove?.tokenId ===
                    board.draggedEntry.token.token_id
                  }
                  isDragging
                />
              </g>
            )}
          </svg>
          {(diceOverlay || isDiceRolling) && !diceDismissed && (
            <div className={styles.boardDiceOverlay} aria-hidden="true">
              {diceToDisplay.map((val, idx) => {
                const pos = isSingleDieRoll
                  ? {
                      x: (dicePositions[0].x + dicePositions[1].x) / 2,
                      y: (dicePositions[0].y + dicePositions[1].y) / 2,
                    }
                  : dicePositions[idx] ?? { x: 400, y: 400 };
                return (
                  <span
                    key={idx}
                    className={`${styles.boardDie} ${
                      isSingleDieRoll
                        ? ''
                        : idx === 0
                          ? styles.boardDieLeft
                          : styles.boardDieRight
                    } ${isDiceRolling ? styles.boardDieRolling : ''}`}
                    style={{
                      left: `${(pos.x / BOARD_VIEWBOX_SIZE) * 100}%`,
                      top: `${(pos.y / BOARD_VIEWBOX_SIZE) * 100}%`,
                      backgroundImage: `url(${isDiceRolling ? rollingDiceSprite : whiteDiceSprite})`,
                      backgroundPosition: isDiceRolling
                        ? undefined
                        : `${(val - 1) * 20}% 0%`,
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>

        <div className={styles.sideColumnRight}>
          <ExternalPlayerBadge
            participant={participantsByColor.YELLOW}
            fallbackColor="YELLOW"
            activeParticipantId={activeParticipantId}
            localParticipantId={localParticipantId}
            align="left"
            slotClassName={styles.slotYellow}
          />
          <ExternalPlayerBadge
            participant={participantsByColor.RED}
            fallbackColor="RED"
            activeParticipantId={activeParticipantId}
            localParticipantId={localParticipantId}
            align="left"
            slotClassName={styles.slotRed}
          />
        </div>
      </div>
    </div>
  );
}
