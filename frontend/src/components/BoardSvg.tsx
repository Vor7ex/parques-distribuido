import rollingDiceSprite from '../../assets/CuteDice - AssetPack_v1.0/dice_roll_numbers.png';
import whiteDiceSprite from '../../assets/CuteDice - AssetPack_v1.0/PixelDice_White.png';
import { BOARD_VIEWBOX_SIZE } from '../contracts/boardLayout';
import type {
  DieValue,
  MoveIntent,
  PlayerColor,
  TokenId,
  TokenSnapshot,
  TurnPhase,
} from '../contracts/events';
import styles from './BoardSvg.module.css';
import {
  BoardBaseLayer,
  BoardTokenItem,
  TargetsOverlayLayer,
  TokenPieceVisual,
} from './BoardSvgLayers';
import type { TokenRenderEntry } from './boardSvgLogic';
import { useBoardInteraction } from './useBoardInteraction';

export interface BoardSvgProps {
  tokens: readonly TokenSnapshot[];
  localParticipantId: string | null;
  activeParticipantId: string | null;
  activeColor: PlayerColor | null;
  turnPhase: TurnPhase | null;
  pendingDice: readonly [DieValue, DieValue] | null;
  recommendedMoves?: readonly MoveIntent[];
  jailSingleMoveDie?: DieValue | null;
  diceOverlay?: readonly [DieValue, DieValue] | null;
  isDiceRolling?: boolean;
  onMoveTokens: (moves: [MoveIntent] | [MoveIntent, MoveIntent]) => void;
  onJailSingleMove?: (move: MoveIntent) => void;
  onCrownToken?: (tokenId: TokenId) => void;
}

export function BoardSvg({
  tokens,
  localParticipantId,
  activeParticipantId,
  turnPhase,
  pendingDice,
  recommendedMoves,
  jailSingleMoveDie = null,
  diceOverlay = null,
  isDiceRolling = false,
  onMoveTokens,
  onJailSingleMove,
  onCrownToken,
}: BoardSvgProps) {
  const board = useBoardInteraction({
    tokens,
    localParticipantId,
    activeParticipantId,
    turnPhase,
    pendingDice,
    recommendedMoves,
    jailSingleMoveDie,
    onMoveTokens,
    onJailSingleMove,
    onCrownToken,
  });

  const renderEntry = (entry: TokenRenderEntry) => {
    const { token } = entry;
    const isOwn = token.participant_id === localParticipantId;
    const isDraggingThis =
      board.dragState?.moved === true &&
      board.dragState.token.participant_id === token.participant_id &&
      board.dragState.token.token_id === token.token_id;
    return (
      <BoardTokenItem
        key={`${token.participant_id}-${token.token_id}`}
        entry={entry}
        turnPhase={turnPhase}
        isSelected={isOwn && board.selectedTokenId === token.token_id}
        isRecommended={
          board.isLocalTurn &&
          isOwn &&
          board.recommendedTokenIds.has(token.token_id)
        }
        isStaged={isOwn && board.stagedMove?.tokenId === token.token_id}
        isDraggingThis={isDraggingThis}
        onPointerDown={board.handleTokenPointerDown}
        onActivate={board.handleTokenActivate}
        onClearClickSuppress={board.consumeSuppressedClick}
      />
    );
  };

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
          <BoardBaseLayer recommendedTargetIds={board.recommendedTargetIds} />
          <g>{board.passiveTokens.map(renderEntry)}</g>
          <g>{board.activeTokens.map(renderEntry)}</g>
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
        {(diceOverlay || isDiceRolling) && (
          <div className={styles.boardDiceOverlay} aria-hidden="true">
            {[diceOverlay?.[0] ?? 1, diceOverlay?.[1] ?? 1].map((val, idx) => (
              <span
                key={idx}
                className={`${styles.boardDie} ${idx === 0 ? styles.boardDieLeft : styles.boardDieRight} ${isDiceRolling ? styles.boardDieRolling : ''}`}
                style={{
                  backgroundImage: `url(${isDiceRolling ? rollingDiceSprite : whiteDiceSprite})`,
                  backgroundPosition: isDiceRolling
                    ? undefined
                    : `${(val - 1) * 20}% 0%`,
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
