import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type {
  DieValue,
  MoveIntent,
  TokenId,
  TokenSnapshot,
  TurnPhase,
} from '../contracts/events';
import { SALIDA_NODE } from '../contracts/boardRules';
import {
  advanceDragState,
  buildTokensByKeyMap,
  buildTokensByNodeMap,
  buildTurnKey,
  canAnyOtherTokenAdvance,
  computeValidTargetsForToken,
  createDragStartState,
  extractRecommendedIds,
  findDraggedEntry,
  partitionBoardTokens,
  resolveCommitOutcome,
  resolveDropTarget,
  type DragState,
  type StagedSplitMove,
  type TargetOption,
} from './boardSvgLogic';

export interface UseBoardInteractionParams {
  tokens: readonly TokenSnapshot[];
  localParticipantId: string | null;
  activeParticipantId: string | null;
  turnPhase: TurnPhase | null;
  pendingDice: readonly DieValue[] | null;
  recommendedMoves?: readonly MoveIntent[];
  jailSingleMoveDie: DieValue | null;
  onMoveTokens: (moves: [MoveIntent] | [MoveIntent, MoveIntent]) => void;
  onJailExitAll?: () => void;
  onJailSingleMove?: (move: MoveIntent) => void;
  onCrownToken?: (tokenId: TokenId) => void;
}

export function useBoardInteraction({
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
}: UseBoardInteractionParams) {
  const turnKey = buildTurnKey(
    activeParticipantId,
    turnPhase,
    pendingDice,
    jailSingleMoveDie,
    tokens,
  );
  const [interaction, setInteraction] = useState<{
    turnKey: string;
    selectedTokenId: TokenId | null;
    stagedMove: StagedSplitMove | null;
  }>({ turnKey: '', selectedTokenId: null, stagedMove: null });
  const [dragState, setDragState] = useState<DragState | null>(null);
  const suppressNextClickRef = useRef(false);

  const selectedTokenId =
    interaction.turnKey === turnKey ? interaction.selectedTokenId : null;
  const stagedMove =
    interaction.turnKey === turnKey ? interaction.stagedMove : null;
  const isLocalTurn =
    localParticipantId !== null && localParticipantId === activeParticipantId;

  const { tokenIds: recommendedTokenIds, targetIds: recommendedTargetIds } =
    useMemo(
      () => extractRecommendedIds(isLocalTurn, recommendedMoves),
      [isLocalTurn, recommendedMoves],
    );

  const resetInteraction = useCallback(() => {
    suppressNextClickRef.current = false;
    setInteraction({ turnKey, selectedTokenId: null, stagedMove: null });
    setDragState(null);
  }, [turnKey]);

  const clearSelection = () => {
    if (consumeSuppressedClick()) {
      return;
    }
    if (selectedTokenId !== null) {
      setInteraction({ turnKey, selectedTokenId: null, stagedMove });
    }
  };

  const onWindowEscape = useEffectEvent(() => {
    resetInteraction();
  });

  const hasActiveInteraction =
    selectedTokenId !== null || stagedMove !== null || dragState !== null;

  useEffect(() => {
    if (!hasActiveInteraction) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onWindowEscape();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasActiveInteraction]);

  const { grouped, effectiveNodeByKey } = useMemo(
    () => buildTokensByNodeMap(tokens, stagedMove, localParticipantId),
    [localParticipantId, stagedMove, tokens],
  );
  const tokensByKey = useMemo(() => buildTokensByKeyMap(tokens), [tokens]);
  const selectedToken =
    selectedTokenId !== null && localParticipantId !== null
      ? (tokensByKey.get(`${localParticipantId}-${selectedTokenId}`) ?? null)
      : null;

  const selectedTargets = useMemo(() => {
    if (!isLocalTurn || !selectedToken) {
      return [];
    }
    return computeValidTargetsForToken(
      selectedToken,
      turnPhase,
      pendingDice,
      stagedMove,
      jailSingleMoveDie,
      tokens,
      localParticipantId,
    );
  }, [
    isLocalTurn,
    jailSingleMoveDie,
    localParticipantId,
    pendingDice,
    selectedToken,
    stagedMove,
    tokens,
    turnPhase,
  ]);

  const inJailCount =
    localParticipantId !== null
      ? tokens.filter(
          (t) =>
            t.participant_id === localParticipantId && t.steps_from_salida < 0,
        ).length
      : 0;
  const onBoardCount =
    localParticipantId !== null
      ? tokens.filter(
          (t) =>
            t.participant_id === localParticipantId &&
            t.steps_from_salida >= 0 &&
            t.node_id !== 'META',
        ).length
      : 0;
  const isPair = Boolean(
    pendingDice && pendingDice.length === 2 && pendingDice[0] === pendingDice[1],
  );
  const canExitOneFromJail =
    isLocalTurn &&
    turnPhase === 'WAIT_ACTION' &&
    isPair &&
    inJailCount >= 1 &&
    inJailCount <= 2 &&
    onJailSingleMove !== undefined;

  const commitMoveToTarget = (token: TokenSnapshot, target: TargetOption) => {
    const outcome = resolveCommitOutcome(
      token,
      target,
      tokens,
      localParticipantId,
      stagedMove,
      jailSingleMoveDie,
      canExitOneFromJail,
    );
    if (outcome.kind === 'JAIL_SINGLE') {
      resetInteraction();
      onJailSingleMove?.(outcome.move);
      return;
    }
    if (outcome.kind === 'MOVE') {
      resetInteraction();
      onMoveTokens(outcome.moves);
      return;
    }
    setInteraction({
      turnKey,
      selectedTokenId: null,
      stagedMove: outcome.stagedMove,
    });
    setDragState(null);
  };

  const handleJailTargetClick = () => {
    if (stagedMove && canExitOneFromJail) {
      if (stagedMove.fromNodeId.startsWith('JAIL_')) {
        resetInteraction();
        return;
      }
      resetInteraction();
      onJailSingleMove?.({
        token_id: stagedMove.tokenId,
        to_node_id: stagedMove.toNodeId,
      });
      return;
    }
    if (
      !stagedMove &&
      canExitOneFromJail &&
      inJailCount === 1 &&
      onBoardCount >= 1 &&
      pendingDice
    ) {
      const jailedToken = tokens.find(
        (t) =>
          t.participant_id === localParticipantId &&
          t.steps_from_salida < 0,
      );
      if (
        jailedToken &&
        canAnyOtherTokenAdvance(
          tokens,
          localParticipantId,
          jailedToken.token_id,
          pendingDice[1],
        )
      ) {
        const salidaNodeId = SALIDA_NODE[jailedToken.color];
        setInteraction({
          turnKey,
          selectedTokenId: null,
          stagedMove: {
            tokenId: jailedToken.token_id,
            fromNodeId: jailedToken.node_id,
            toNodeId: salidaNodeId,
            usedSteps: pendingDice[0],
            remainingDie: pendingDice[1],
          },
        });
        return;
      }
    }
    resetInteraction();
    onJailExitAll?.();
  };

  const handleTokenActivate = (token: TokenSnapshot) => {
    if (!isLocalTurn || token.participant_id !== localParticipantId) {
      return;
    }
    if (turnPhase === 'WAIT_CROWN_CHOICE' && token.node_id !== 'META') {
      resetInteraction();
      onCrownToken?.(token.token_id);
      return;
    }
    if (stagedMove?.tokenId === token.token_id) {
      resetInteraction();
      return;
    }
    setInteraction({
      turnKey,
      selectedTokenId: selectedTokenId === token.token_id ? null : token.token_id,
      stagedMove,
    });
  };

  const handleTokenPointerDown = (
    event: ReactPointerEvent<SVGGElement>,
    token: TokenSnapshot,
  ) => {
    suppressNextClickRef.current = false;
    if (turnPhase === 'WAIT_CROWN_CHOICE') {
      return;
    }
    const validTargets = computeValidTargetsForToken(
      token,
      turnPhase,
      pendingDice,
      stagedMove,
      jailSingleMoveDie,
      tokens,
      localParticipantId,
    );
    const svg = event.currentTarget.ownerSVGElement;
    if (!svg || validTargets.length === 0) {
      return;
    }
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        setDragState(null);
      }
    }
    setDragState(
      createDragStartState(
        token,
        svg,
        event.clientX,
        event.clientY,
        validTargets,
      ),
    );
  };

  const handleSvgPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragState) {
      return;
    }
    const next = advanceDragState(
      dragState,
      event.currentTarget,
      event.clientX,
      event.clientY,
    );
    if (next) {
      setDragState(next);
    }
  };

  const handleSvgPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragState) {
      return;
    }
    if (!dragState.moved) {
      setDragState(null);
      return;
    }
    suppressNextClickRef.current = true;
    const target = resolveDropTarget(
      dragState,
      event.currentTarget,
      event.clientX,
      event.clientY,
    );
    if (target) {
      commitMoveToTarget(dragState.token, target);
    } else {
      setDragState(null);
    }
  };

  const consumeSuppressedClick = () => {
    if (!suppressNextClickRef.current) {
      return false;
    }
    suppressNextClickRef.current = false;
    return true;
  };

  const { passiveTokens, activeTokens } = partitionBoardTokens(
    grouped,
    effectiveNodeByKey,
    isLocalTurn,
    localParticipantId,
    turnPhase,
    pendingDice,
    stagedMove,
    jailSingleMoveDie,
    tokens,
  );
  const activeTargets = dragState?.moved ? dragState.validTargets : selectedTargets;
  const activeTargetTokenId = dragState?.moved
    ? dragState.token.token_id
    : selectedTokenId;
  const draggedEntry = findDraggedEntry(dragState, activeTokens);

  return {
    selectedTokenId,
    stagedMove,
    dragState,
    isLocalTurn,
    recommendedTokenIds,
    recommendedTargetIds,
    passiveTokens,
    activeTokens,
    activeTargets,
    activeTargetTokenId,
    draggedEntry,
    tokensByKey,
    resetInteraction,
    clearSelection,
    cancelDrag: () => setDragState(null),
    commitMoveToTarget,
    handleJailTargetClick,
    handleTokenActivate,
    handleTokenPointerDown,
    handleSvgPointerMove,
    handleSvgPointerUp,
    consumeSuppressedClick,
  };
}
