import { useEffect, useRef, useState } from 'react';
import { SALIDA_NODE } from '../contracts/boardRules';
import type {
  MoveIntent,
  PlayerColor,
  TokenId,
} from '../contracts/events';
import type {
  GameState,
  InitialRollBannerState,
  LastDiceRollState,
  MatchFinishedState,
} from '../state/gameReducer';
import { useGameStore } from '../state/gameStore';
import { BoardSvg } from './BoardSvg';
import { ConnectionAlerts } from './ConnectionAlerts';
import { DiceControls } from './DiceControls';
import { preloadDiceSprites } from './diceAssets';
import styles from './MatchView.module.css';
import { TurnNoticesPanel } from './TurnNoticesPanel';

const COLOR_LABELS: Record<PlayerColor, string> = {
  RED: 'Rojo',
  YELLOW: 'Amarillo',
  BLUE: 'Azul',
  GREEN: 'Verde',
};

const COLOR_DOT_CLASSES: Record<PlayerColor, string> = {
  RED: styles.colorRED,
  YELLOW: styles.colorYELLOW,
  BLUE: styles.colorBLUE,
  GREEN: styles.colorGREEN,
};

const MEDALLION_CLASSES: Record<PlayerColor, string> = {
  RED: styles.medallionRED,
  YELLOW: styles.medallionYELLOW,
  BLUE: styles.medallionBLUE,
  GREEN: styles.medallionGREEN,
};

const ROLL_ANIMATION_MS = 450;
const TRANSIENT_ROLL_REVEAL_MS = 1600;
const INITIAL_SUMMARY_HOLD_MS = 2600;

function useInitialWinnerHold(
  initialRollBanner: InitialRollBannerState | null,
  isFinished: boolean,
): boolean {
  const winnerSeq =
    !isFinished && initialRollBanner?.kind === 'WINNER'
      ? initialRollBanner.seq
      : null;
  const [prevSeq, setPrevSeq] = useState<number | null>(winnerSeq);
  const [activeSeq, setActiveSeq] = useState<number | null>(winnerSeq);

  const seqChanged = winnerSeq !== prevSeq;
  const effectiveActiveSeq = seqChanged ? winnerSeq : activeSeq;

  if (seqChanged) {
    setPrevSeq(winnerSeq);
    setActiveSeq(winnerSeq);
  }

  useEffect(() => {
    if (activeSeq === null) {
      return;
    }
    const id = window.setTimeout(() => {
      setActiveSeq(null);
    }, INITIAL_SUMMARY_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [activeSeq]);

  return winnerSeq !== null && effectiveActiveSeq === winnerSeq;
}

function useMatchDiceRolling(
  rollTriggerKey: string | number | null,
  hasDice: boolean,
): boolean {
  const [prevKey, setPrevKey] = useState(rollTriggerKey);
  const [rollSeq, setRollSeq] = useState(0);
  const [isRolling, setIsRolling] = useState(false);

  const keyChanged = rollTriggerKey !== prevKey;
  const effectiveRolling = keyChanged
    ? rollTriggerKey !== null && hasDice
    : isRolling;

  if (keyChanged) {
    setPrevKey(rollTriggerKey);
    if (rollTriggerKey !== null && hasDice) {
      setIsRolling(true);
      setRollSeq((seq) => seq + 1);
    } else {
      setIsRolling(false);
    }
  }

  useEffect(() => {
    if (!isRolling) {
      return;
    }
    const id = window.setTimeout(() => {
      setIsRolling(false);
    }, ROLL_ANIMATION_MS);
    return () => window.clearTimeout(id);
  }, [isRolling, rollSeq]);

  return effectiveRolling;
}

function useTransientRollReveal(
  lastDiceRoll: LastDiceRollState | null,
  isFinished: boolean,
): LastDiceRollState | null {
  const incomingSeq = lastDiceRoll?.seq ?? null;
  const [prevSeq, setPrevSeq] = useState<number | null>(incomingSeq);
  const [revealedSeq, setRevealedSeq] = useState<number | null>(null);

  const seqChanged = incomingSeq !== prevSeq;
  const nextRevealedSeq =
    !isFinished && incomingSeq !== null ? incomingSeq : null;
  const activeRevealedSeq = seqChanged ? nextRevealedSeq : revealedSeq;

  if (seqChanged) {
    setPrevSeq(incomingSeq);
    setRevealedSeq(nextRevealedSeq);
  }

  useEffect(() => {
    if (revealedSeq === null) {
      return;
    }
    const id = window.setTimeout(() => {
      setRevealedSeq(null);
    }, TRANSIENT_ROLL_REVEAL_MS);
    return () => window.clearTimeout(id);
  }, [revealedSeq]);

  if (isFinished || !lastDiceRoll || activeRevealedSeq !== lastDiceRoll.seq) {
    return null;
  }
  return lastDiceRoll;
}

function VictoryCard({
  finished,
  onBackToLobby,
}: {
  finished: MatchFinishedState;
  onBackToLobby: () => void;
}) {
  const reasonText =
    finished.finishReason === 'DEFAULT_DISCONNECT'
      ? 'Victoria por desconexión de los demás jugadores.'
      : 'Completó sus 4 fichas en la meta.';

  return (
    <div className={styles.victoryOverlay}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Resultado de la partida"
        className={`tactile-card ${styles.victoryCard}`}
      >
        <div
          className={`${styles.victoryMedallion} ${MEDALLION_CLASSES[finished.winnerColor]}`}
          aria-hidden="true"
        >
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
            <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
            <path d="M4 22h16" />
            <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
            <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
            <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
          </svg>
        </div>
        <h2 className={styles.victoryTitle}>¡Victoria de {finished.winnerName}!</h2>
        <span className={`tactile-badge ${styles.winnerBadge}`}>
          <span
            className={`${styles.colorDot} ${COLOR_DOT_CLASSES[finished.winnerColor]}`}
            aria-hidden="true"
          />
          <span>{COLOR_LABELS[finished.winnerColor]}</span>
        </span>
        <p className={styles.victoryReason}>{reasonText}</p>
        <button
          type="button"
          className={`tactile-btn tactile-btn--primary ${styles.backBtn}`}
          onClick={onBackToLobby}
        >
          Volver a la sala
        </button>
      </section>
    </div>
  );
}

function resolveMatchDerivedState(state: GameState) {
  const { match, room, recommendation, session } = state;
  const localParticipantId = session ? session.userId : null;
  const activeParticipant = room.participants.find(
    (p) => p.participant_id === match.activeParticipantId,
  );
  const activeParticipantName = activeParticipant
    ? activeParticipant.display_name
    : 'Jugador';
  const localTokens = match.tokens.filter(
    (token) => token.participant_id === localParticipantId,
  );
  const isLocalTurn =
    localParticipantId !== null &&
    localParticipantId === match.activeParticipantId;
  const recommendedMoves: MoveIntent[] | undefined =
    isLocalTurn && recommendation
      ? recommendation.action_kind === 'JAIL_EXIT_ALL'
        ? localTokens
            .filter((t) => t.steps_from_salida < 0)
            .map((t) => ({
              token_id: t.token_id,
              to_node_id:
                recommendation.suggested_moves[0]?.to_node_id ??
                (match.activeColor
                  ? SALIDA_NODE[match.activeColor]
                  : t.node_id),
            }))
        : recommendation.suggested_moves.map((step) => ({
            token_id: step.token_id,
            to_node_id: step.to_node_id,
          }))
      : undefined;
  const activeMatchFields = match.finished
    ? {
        activeParticipantId: null,
        activeColor: null,
        turnPhase: null,
        pendingDice: null,
        diceOverlay: null,
      }
    : {
        activeParticipantId: match.activeParticipantId,
        activeColor: match.activeColor,
        turnPhase: match.turnPhase,
        pendingDice: match.pendingDice,
        diceOverlay: match.pendingDice,
      };

  return {
    localParticipantId,
    isLocalTurn,
    activeParticipantName,
    localTokens,
    recommendedMoves,
    activeMatchFields,
  };
}

export function MatchView() {
  const { state, sendEvent, dismissMatch } = useGameStore();

  useEffect(() => {
    preloadDiceSprites();
  }, []);
  const isConnected = state.connectionStatus === 'connected';
  const { match, room, recommendation, notices, clockOffsetMs, lastError } =
    state;
  const [shownRecommendationId, setShownRecommendationId] = useState<
    string | null
  >(null);
  const [isMoveStaged, setIsMoveStaged] = useState(false);
  const resetStagedRef = useRef<(() => void) | null>(null);

  const derived = resolveMatchDerivedState(state);
  const isRecommendationVisible = Boolean(
    !match.finished &&
      derived.isLocalTurn &&
      match.turnPhase === 'WAIT_ACTION' &&
      recommendation &&
      shownRecommendationId === recommendation.recommendation_id,
  );
  const revealedRoll = useTransientRollReveal(
    match.lastDiceRoll,
    Boolean(match.finished),
  );
  const displayedDice = match.finished
    ? null
    : (match.pendingDice ?? revealedRoll?.dice ?? null);
  const diceOverlayColor = match.pendingDice
    ? derived.activeMatchFields.activeColor
    : (revealedRoll?.color ?? derived.activeMatchFields.activeColor);
  const rollTriggerKey = match.finished
    ? null
    : (match.lastDiceRoll?.seq ??
      (derived.activeMatchFields.pendingDice
        ? `${derived.activeMatchFields.pendingDice[0]}-${derived.activeMatchFields.pendingDice[1]}`
        : null));
  const isDiceRolling = useMatchDiceRolling(
    rollTriggerKey,
    displayedDice !== null,
  );
  const isWinnerHoldActive = useInitialWinnerHold(
    match.initialRollBanner,
    Boolean(match.finished),
  );
  const visibleInitialBanner: InitialRollBannerState | null =
    !match.finished && match.initialRollBanner
      ? match.initialRollBanner.kind === 'TIE' &&
        match.turnPhase === 'WAIT_INITIAL_ROLL'
        ? match.initialRollBanner
        : match.initialRollBanner.kind === 'WINNER' && isWinnerHoldActive
          ? match.initialRollBanner
          : null
      : null;

  const handleMoveTokens = (moves: [MoveIntent] | [MoveIntent, MoveIntent]) => {
    sendEvent('match.move_token', { moves });
  };

  const handleJailSingleMove = (move: MoveIntent) => {
    sendEvent('match.jail_choice', {
      choice: 'EXIT_ONE_AND_MOVE',
      move,
    });
  };

  const handleCrownToken = (tokenId: TokenId) => {
    sendEvent('match.crown_token', { token_id: tokenId });
  };

  return (
    <div className={styles.wrapper}>
      <div className={styles.alertsBar}>
        <ConnectionAlerts
          isConnected={isConnected}
          serverErrorMessage={
            lastError?.related_event === 'stats.query'
              ? null
              : (lastError?.message ?? null)
          }
        />
      </div>
      <div className={styles.layout}>
        <div className={styles.boardSection}>
          <BoardSvg
            tokens={match.tokens}
            participants={room.participants}
            localParticipantId={derived.localParticipantId}
            activeParticipantId={derived.activeMatchFields.activeParticipantId}
            activeColor={derived.activeMatchFields.activeColor}
            turnPhase={derived.activeMatchFields.turnPhase}
            pendingDice={derived.activeMatchFields.pendingDice}
            recommendedMoves={
              isRecommendationVisible ? derived.recommendedMoves : undefined
            }
            lastMovedTokens={match.finished ? undefined : match.lastMovedTokens}
            diceOverlay={displayedDice}
            diceOverlayColor={diceOverlayColor}
            isDiceRolling={isDiceRolling}
            onMoveTokens={handleMoveTokens}
            onJailExitAll={() =>
              sendEvent('match.jail_choice', { choice: 'EXIT_ALL' })
            }
            onJailSingleMove={handleJailSingleMove}
            onCrownToken={handleCrownToken}
            onStagedMoveChange={setIsMoveStaged}
            resetStagedRef={resetStagedRef}
          />
        </div>
        <div className={styles.sidebar}>
          <DiceControls
            isConnected={isConnected && !match.finished}
            localParticipantId={derived.localParticipantId}
            activeParticipantId={match.activeParticipantId}
            activeParticipantName={derived.activeParticipantName}
            turnPhase={match.turnPhase}
            turnDeadlineMs={match.finished ? null : match.turnDeadlineMs}
            clockOffsetMs={clockOffsetMs}
            pendingDice={displayedDice}
            consecutivePairs={match.consecutivePairs}
            jailAttemptsLeft={match.jailAttemptsLeft}
            pendingInitialIds={match.pendingInitialIds}
            initialRolls={match.initialRolls}
            initialRollBanner={visibleInitialBanner}
            showInitialSummary={isWinnerHoldActive}
            participants={room.participants}
            localTokens={derived.localTokens}
            isRolling={isDiceRolling}
            recommendation={recommendation}
            recommendationVisible={isRecommendationVisible}
            onToggleRecommendation={() =>
              setShownRecommendationId((prev) =>
                !recommendation || prev === recommendation.recommendation_id
                  ? null
                  : recommendation.recommendation_id,
              )
            }
            onRollInitial={() => sendEvent('match.roll_initial', {})}
            onRollDice={() => sendEvent('match.roll_dice', {})}
            isMoveStaged={isMoveStaged}
            onCancelStagedMove={() => resetStagedRef.current?.()}
          />
          <TurnNoticesPanel notices={notices} />
        </div>
      </div>
      {match.finished && (
        <VictoryCard finished={match.finished} onBackToLobby={dismissMatch} />
      )}
    </div>
  );
}
