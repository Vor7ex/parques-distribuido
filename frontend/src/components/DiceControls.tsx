import { useEffect, useState } from 'react';
import type {
  DieValue,
  ParticipantInfo,
  TokenId,
  TokenSnapshot,
  TurnPhase,
  UnicastPayloadByEvent,
} from '../contracts/events';
import type {
  InitialRollBannerState,
  InitialRollRecord,
} from '../state/gameReducer';
import {
  preloadDiceSprites,
  rollingDiceSprite,
  whiteDiceSprite,
} from './diceAssets';
import { formatFriendlyJustification } from './noticeFormatter';
import styles from './DiceControls.module.css';

export interface DiceControlsProps {
  isConnected: boolean;
  localParticipantId: string | null;
  activeParticipantId: string | null;
  activeParticipantName: string;
  turnPhase: TurnPhase | null;
  turnDeadlineMs: number | null;
  clockOffsetMs: number;
  pendingDice: readonly DieValue[] | null;
  consecutivePairs: number;
  jailAttemptsLeft: number;
  pendingInitialIds: readonly string[];
  initialRolls: Readonly<Record<string, InitialRollRecord>>;
  initialRollBanner?: InitialRollBannerState | null;
  showInitialSummary?: boolean;
  participants: readonly ParticipantInfo[];
  localTokens: readonly TokenSnapshot[];
  jailSingleMoveActive?: boolean;
  isRolling?: boolean;
  recommendation: UnicastPayloadByEvent['match.move_recommendation'] | null;
  recommendationVisible?: boolean;
  onToggleRecommendation?: () => void;
  onRollInitial: () => void;
  onRollDice: () => void;
  onJailExitAll?: () => void;
  onToggleJailSingleMove?: () => void;
  onCrownToken?: (tokenId: TokenId) => void;
  isMoveStaged?: boolean;
  onCancelStagedMove?: () => void;
}

function summarizeRecommendation(
  recommendation: UnicastPayloadByEvent['match.move_recommendation'],
  inJailCount: number,
): string {
  const { action_kind: actionKind, dice, suggested_moves: moves } = recommendation;
  if (actionKind === 'JAIL_EXIT_ALL') {
    return inJailCount === 4
      ? 'Saca tus fichas de la cárcel para empezar y conserva el turno.'
      : 'Saca tus fichas de la cárcel y conserva el turno.';
  }
  if (actionKind === 'JAIL_EXIT_ONE_AND_MOVE') {
    const boardStep = moves.find((step) => step.steps > 0);
    const steps = boardStep?.steps ?? dice[0];
    return `Saca una ficha de la cárcel y mueve la ficha marcada ${steps} casillas hacia adelante.`;
  }
  if (actionKind === 'MOVE_SPLIT') {
    const s1 = moves[0]?.steps ?? dice[0];
    const s2 = moves[1]?.steps ?? dice[1];
    return s1 === s2
      ? `Mueve cada ficha marcada ${s1} casillas hacia adelante.`
      : `Mueve una ficha marcada ${s1} casillas y la otra ${s2} casillas hacia adelante.`;
  }
  if (actionKind === 'CROWN') {
    return 'Elige una ficha para llevarla directo a la meta.';
  }
  const target = moves[0]?.to_node_id;
  if (target === 'META') {
    return 'Lleva la ficha marcada hasta la meta.';
  }
  const steps =
    moves[0]?.steps ??
    (actionKind === 'MOVE_SUM' ? dice[0] + (dice[1] ?? 0) : dice[0]);
  return `Mueve la ficha marcada ${steps} casillas hacia adelante.`;
}

function resolveTurnTitle(
  turnPhase: TurnPhase | null,
  isLocalTurn: boolean,
  activeParticipantName: string,
): string {
  if (turnPhase === 'WAIT_INITIAL_ROLL') {
    return 'Tirada inicial de orden';
  }
  if (!isLocalTurn) {
    return `Turno de ${activeParticipantName}`;
  }
  if (turnPhase === 'WAIT_ROLL') {
    return 'Tu turno: lanza los dados';
  }
  if (turnPhase === 'WAIT_ACTION') {
    return 'Tu turno: mueve tus fichas';
  }
  if (turnPhase === 'WAIT_CROWN_CHOICE') {
    return 'Tu turno: corona una ficha';
  }
  return `Turno de ${activeParticipantName}`;
}

function SpriteDie({
  value,
  rolling,
}: {
  value: DieValue;
  rolling: boolean;
}) {
  const xPct = (value - 1) * 20;
  return (
    <span
      role="img"
      aria-label={`Dado ${value}`}
      data-die-value={value}
      className={`${styles.spriteDie} ${rolling ? styles.spriteDieRolling : ''}`}
      style={{
        backgroundImage: `url(${rolling ? rollingDiceSprite : whiteDiceSprite})`,
        backgroundPosition: rolling ? undefined : `${xPct}% 0%`,
      }}
    />
  );
}

function InitialRollList({
  initialRolls,
  participants,
}: {
  initialRolls: Readonly<Record<string, InitialRollRecord>>;
  participants: readonly ParticipantInfo[];
}) {
  const participantMap = new Map(
    participants.map((p) => [p.participant_id, p.display_name] as const),
  );
  const rollEntries = Object.entries(initialRolls);

  if (rollEntries.length === 0) {
    return null;
  }

  return (
    <ul className={styles.list} aria-label="Puntajes iniciales">
      {rollEntries.map(([participantId, record]) => (
        <li key={participantId} className={styles.rollRow}>
          <span>{participantMap.get(participantId) ?? 'Jugador'}</span>
          <span>{record.total}</span>
        </li>
      ))}
    </ul>
  );
}

function PrimaryRollButton({
  isConnected,
  isLocalTurn,
  turnPhase,
  isInitialPending,
  onRollInitial,
  onRollDice,
}: {
  isConnected: boolean;
  isLocalTurn: boolean;
  turnPhase: TurnPhase | null;
  isInitialPending: boolean;
  onRollInitial: () => void;
  onRollDice: () => void;
}) {
  if (turnPhase === 'WAIT_INITIAL_ROLL') {
    return (
      <button
        type="button"
        disabled={!isConnected || !isInitialPending}
        className={`tactile-btn tactile-btn--primary ${styles.primaryRollBtn}`}
        onClick={onRollInitial}
      >
        {isInitialPending
          ? 'Tirar dado inicial'
          : 'Esperando a los demás jugadores'}
      </button>
    );
  }

  return (
    <button
      type="button"
      disabled={!isConnected || !isLocalTurn || turnPhase !== 'WAIT_ROLL'}
      className={`tactile-btn tactile-btn--primary ${styles.primaryRollBtn}`}
      onClick={onRollDice}
    >
      Lanzar dados
    </button>
  );
}

function resolveDiceControlFlags(
  localParticipantId: string | null,
  activeParticipantId: string | null,
  turnPhase: TurnPhase | null,
  pendingDice: readonly DieValue[] | null,
  localTokens: readonly TokenSnapshot[],
  turnDeadlineMs: number | null,
  nowMs: number,
  clockOffsetMs: number,
) {
  const isLocalTurn =
    localParticipantId !== null && localParticipantId === activeParticipantId;
  const inJailCount = localTokens.filter((t) => t.steps_from_salida < 0).length;
  const onBoardCount = localTokens.filter(
    (t) => t.steps_from_salida >= 0 && t.node_id !== 'META',
  ).length;
  const isPair = Boolean(
    pendingDice && pendingDice.length === 2 && pendingDice[0] === pendingDice[1],
  );
  const canExitAll =
    isLocalTurn &&
    turnPhase === 'WAIT_ACTION' &&
    isPair &&
    inJailCount >= 1 &&
    inJailCount <= 4;
  const secondsLeft =
    turnDeadlineMs === null
      ? null
      : Math.max(0, Math.ceil((turnDeadlineMs - (nowMs + clockOffsetMs)) / 1000));

  return {
    isLocalTurn,
    inJailCount,
    onBoardCount,
    canExitAll,
    canExitOneAndMove: canExitAll && inJailCount <= 2 && onBoardCount >= 1,
    secondsLeft,
  };
}

export function DiceControls({
  isConnected,
  localParticipantId,
  activeParticipantId,
  activeParticipantName,
  turnPhase,
  turnDeadlineMs,
  clockOffsetMs,
  pendingDice,
  consecutivePairs,
  jailAttemptsLeft,
  pendingInitialIds,
  initialRolls,
  initialRollBanner = null,
  showInitialSummary = false,
  participants,
  localTokens,
  isRolling = false,
  recommendation,
  recommendationVisible,
  onToggleRecommendation,
  onRollInitial,
  onRollDice,
  isMoveStaged = false,
  onCancelStagedMove,
}: DiceControlsProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [internalRecId, setInternalRecId] = useState<string | null>(null);

  useEffect(() => {
    preloadDiceSprites();
  }, []);

  useEffect(() => {
    if (turnDeadlineMs === null) {
      return;
    }
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [turnDeadlineMs]);

  const {
    isLocalTurn,
    inJailCount,
    onBoardCount,
    canExitAll,
    canExitOneAndMove,
    secondsLeft,
  } = resolveDiceControlFlags(
    localParticipantId,
    activeParticipantId,
    turnPhase,
    pendingDice,
    localTokens,
    turnDeadlineMs,
    nowMs,
    clockOffsetMs,
  );

  const hasRecommendation =
    isLocalTurn && turnPhase === 'WAIT_ACTION' && recommendation !== null;
  const isRecVisible =
    hasRecommendation &&
    (recommendationVisible !== undefined
      ? recommendationVisible
      : internalRecId === recommendation.recommendation_id);
  const handleToggleRecommendation = () => {
    if (onToggleRecommendation) {
      onToggleRecommendation();
      return;
    }
    setInternalRecId((prev) =>
      !recommendation || prev === recommendation.recommendation_id
        ? null
        : recommendation.recommendation_id,
    );
  };

  const isInitialPending =
    localParticipantId !== null &&
    pendingInitialIds.includes(localParticipantId);

  return (
    <section className={styles.controlsRoot} aria-label="Controles de dados">
      <PrimaryRollButton
        isConnected={isConnected}
        isLocalTurn={isLocalTurn}
        turnPhase={turnPhase}
        isInitialPending={isInitialPending}
        onRollInitial={onRollInitial}
        onRollDice={onRollDice}
      />

      <div className={`tactile-card ${styles.panel}`}>
        <div className={styles.headerRow}>
          <h2 className={styles.title}>
            {resolveTurnTitle(turnPhase, isLocalTurn, activeParticipantName)}
          </h2>
          {secondsLeft !== null && (
            <span
              role="timer"
              data-timer-urgent={secondsLeft <= 10 ? 'true' : undefined}
              className={`${styles.timerPill} ${secondsLeft <= 10 ? styles.timerUrgent : ''}`}
            >
              {secondsLeft}s
            </span>
          )}
        </div>

        {pendingDice && (
          <div className={styles.diceStage} aria-label="Dados actuales">
            {pendingDice.map((val, idx) => (
              <SpriteDie key={idx} value={val} rolling={isRolling} />
            ))}
          </div>
        )}
        {canExitAll && inJailCount === 4 && (
          <p className={styles.hint}>
            ¡Sacaste par! Saca tus fichas de la cárcel para empezar.
          </p>
        )}
        {canExitAll && inJailCount >= 1 && inJailCount <= 3 && (
          <p className={styles.hint}>
            {canExitOneAndMove
              ? '¡Sacaste par! Haz clic en la cárcel para sacar tus fichas, o mueve una ficha y toca la cárcel para sacar 1.'
              : '¡Sacaste par! Haz clic en tu cárcel en el tablero para sacar tus fichas.'}
          </p>
        )}

        {(consecutivePairs > 0 || (inJailCount > 0 && onBoardCount === 0)) && (
          <div className={styles.metaRow}>
            {consecutivePairs > 0 && (
              <span className={styles.badge}>
                {consecutivePairs} pares seguidos
              </span>
            )}
            {inJailCount > 0 && onBoardCount === 0 && (
              <span className={styles.badge}>
                {jailAttemptsLeft} intentos restantes
              </span>
            )}
          </div>
        )}

        {isMoveStaged && onCancelStagedMove && (
          <div className={styles.actions}>
            <button
              type="button"
              className={`tactile-btn tactile-btn--secondary ${styles.secondaryAction}`}
              onClick={onCancelStagedMove}
            >
              Deshacer movimiento
            </button>
          </div>
        )}

        {initialRollBanner && (
          <p
            role="status"
            className={`${styles.initialBanner} ${
              initialRollBanner.kind === 'TIE'
                ? styles.initialBannerTie
                : styles.initialBannerWinner
            }`}
          >
            {initialRollBanner.text}
          </p>
        )}

        {(turnPhase === 'WAIT_INITIAL_ROLL' || showInitialSummary) && (
          <InitialRollList
            initialRolls={initialRolls}
            participants={participants}
          />
        )}

        {isLocalTurn && turnPhase === 'WAIT_CROWN_CHOICE' && (
          <p className={styles.hint}>
            ¡3 pares seguidos! Haz clic en una de tus fichas en el tablero para llevarla a la meta.
          </p>
        )}

        {hasRecommendation && (
          <button
            type="button"
            className={`tactile-btn tactile-btn--secondary ${styles.actionBtn}`}
            onClick={handleToggleRecommendation}
          >
            {isRecVisible ? 'Ocultar sugerencia' : 'Sugerir mejor jugada'}
          </button>
        )}

        {isRecVisible && recommendation && (
          <div className={styles.recommendation}>
            <p className={styles.recommendationAction}>
              {summarizeRecommendation(recommendation, inJailCount)}
            </p>
            {recommendation.justification.trim() && (
              <p className={styles.recommendationReason}>
                Por qué: {formatFriendlyJustification(recommendation.justification)}
              </p>
            )}
          </div>
        )}

        {!isConnected && (
          <p className={styles.hint}>Sin conexión con el servidor.</p>
        )}
      </div>
    </section>
  );
}
