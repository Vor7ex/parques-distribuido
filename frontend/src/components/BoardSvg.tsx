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
import {
  BoardBaseLayer,
  BoardParticipantBadgesLayer,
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
  pendingDice: readonly [DieValue, DieValue] | null;
  recommendedMoves?: readonly MoveIntent[];
  lastMovedTokens?: readonly MovedTokenRecord[];
  jailSingleMoveDie?: DieValue | null;
  diceOverlay?: readonly [DieValue, DieValue] | null;
  diceOverlayColor?: PlayerColor | null;
  isDiceRolling?: boolean;
  onMoveTokens: (moves: [MoveIntent] | [MoveIntent, MoveIntent]) => void;
  onJailExitAll?: () => void;
  onJailSingleMove?: (move: MoveIntent) => void;
  onCrownToken?: (tokenId: TokenId) => void;
  onStagedMoveChange?: (isStaged: boolean) => void;
  resetStagedRef?: React.MutableRefObject<(() => void) | null>;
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
  const isPair = Boolean(pendingDice && pendingDice[0] === pendingDice[1]);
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

  return (
    <div className={styles.wrapper}>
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
          <BoardParticipantBadgesLayer
            participants={participants}
            activeParticipantId={activeParticipantId}
            localParticipantId={localParticipantId}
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
            {[diceOverlay?.[0] ?? 1, diceOverlay?.[1] ?? 1].map((val, idx) => {
              const pos = dicePositions[idx];
              return (
                <span
                  key={idx}
                  className={`${styles.boardDie} ${idx === 0 ? styles.boardDieLeft : styles.boardDieRight} ${isDiceRolling ? styles.boardDieRolling : ''}`}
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
    </div>
  );
}
