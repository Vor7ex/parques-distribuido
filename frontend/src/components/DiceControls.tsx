import { useEffect, useState } from 'react';
import rollingDiceSprite from '../../assets/CuteDice - AssetPack_v1.0/dice_roll_numbers.png';
import whiteDiceSprite from '../../assets/CuteDice - AssetPack_v1.0/PixelDice_White.png';
import type {
  DieValue,
  ParticipantInfo,
  TokenId,
  TokenSnapshot,
  TurnPhase,
  UnicastPayloadByEvent,
} from '../contracts/events';
import type { InitialRollRecord } from '../state/gameReducer';
import styles from './DiceControls.module.css';

export interface DiceControlsProps {
  isConnected: boolean;
  localParticipantId: string | null;
  activeParticipantId: string | null;
  activeParticipantName: string;
  turnPhase: TurnPhase | null;
  turnDeadlineMs: number | null;
  clockOffsetMs: number;
  pendingDice: readonly [DieValue, DieValue] | null;
  consecutivePairs: number;
  jailAttemptsLeft: number;
  pendingInitialIds: readonly string[];
  initialRolls: Readonly<Record<string, InitialRollRecord>>;
  participants: readonly ParticipantInfo[];
  localTokens: readonly TokenSnapshot[];
  jailSingleMoveActive: boolean;
  isRolling?: boolean;
  recommendation: UnicastPayloadByEvent['match.move_recommendation'] | null;
  onRollInitial: () => void;
  onRollDice: () => void;
  onJailExitAll: () => void;
  onToggleJailSingleMove: () => void;
  onCrownToken: (tokenId: TokenId) => void;
}

function formatTokenZone(token: TokenSnapshot): string {
  if (token.steps_from_salida < 0) {
    return 'Cárcel';
  }
  if (token.node_id.startsWith('HOME_')) {
    return 'Pasillo';
  }
  return 'Pista';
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

function InitialRollSection({
  isConnected,
  localParticipantId,
  pendingInitialIds,
  initialRolls,
  participants,
  onRollInitial,
}: {
  isConnected: boolean;
  localParticipantId: string | null;
  pendingInitialIds: readonly string[];
  initialRolls: Readonly<Record<string, InitialRollRecord>>;
  participants: readonly ParticipantInfo[];
  onRollInitial: () => void;
}) {
  const isPending =
    localParticipantId !== null &&
    pendingInitialIds.includes(localParticipantId);
  const participantMap = new Map(
    participants.map((p) => [p.participant_id, p.display_name] as const),
  );
  const rollEntries = Object.entries(initialRolls);

  return (
    <>
      <button
        type="button"
        disabled={!isConnected || !isPending}
        className={`tactile-btn tactile-btn--primary ${styles.actionBtn}`}
        onClick={onRollInitial}
      >
        {isPending ? 'Tirar dado inicial' : 'Esperando a los demás jugadores'}
      </button>
      {rollEntries.length > 0 && (
        <ul className={styles.list}>
          {rollEntries.map(([participantId, record]) => (
            <li key={participantId} className={styles.rollRow}>
              <span>{participantMap.get(participantId) ?? 'Jugador'}</span>
              <span>{record.total}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function CrownChoiceSection({
  isConnected,
  isLocalTurn,
  localTokens,
  onCrownToken,
}: {
  isConnected: boolean;
  isLocalTurn: boolean;
  localTokens: readonly TokenSnapshot[];
  onCrownToken: (tokenId: TokenId) => void;
}) {
  const eligibleTokens = localTokens.filter((t) => t.node_id !== 'META');
  if (!isLocalTurn) {
    return null;
  }
  return (
    <ul className={styles.list}>
      {eligibleTokens.map((token) => (
        <li key={token.token_id}>
          <button
            type="button"
            disabled={!isConnected}
            className={`tactile-btn tactile-btn--primary ${styles.crownBtn}`}
            onClick={() => onCrownToken(token.token_id)}
          >
            Coronar ficha #{token.token_id + 1} ({formatTokenZone(token)})
          </button>
        </li>
      ))}
    </ul>
  );
}

function resolveDiceControlFlags(
  localParticipantId: string | null,
  activeParticipantId: string | null,
  turnPhase: TurnPhase | null,
  pendingDice: readonly [DieValue, DieValue] | null,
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
  const isPair = pendingDice !== null && pendingDice[0] === pendingDice[1];
  const canExitAll =
    isLocalTurn &&
    turnPhase === 'WAIT_ACTION' &&
    isPair &&
    inJailCount >= 1 &&
    inJailCount <= 3;
  const secondsLeft =
    turnDeadlineMs === null
      ? null
      : Math.max(0, Math.ceil((turnDeadlineMs - (nowMs + clockOffsetMs)) / 1000));

  return {
    isLocalTurn,
    inJailCount,
    canExitAll,
    canExitOneAndMove: canExitAll && inJailCount <= 2 && onBoardCount >= 1,
    secondsLeft,
  };
}

function TurnActionButtons({
  isConnected,
  isLocalTurn,
  turnPhase,
  canExitAll,
  canExitOneAndMove,
  jailSingleMoveActive,
  onRollDice,
  onJailExitAll,
  onToggleJailSingleMove,
}: {
  isConnected: boolean;
  isLocalTurn: boolean;
  turnPhase: TurnPhase | null;
  canExitAll: boolean;
  canExitOneAndMove: boolean;
  jailSingleMoveActive: boolean;
  onRollDice: () => void;
  onJailExitAll: () => void;
  onToggleJailSingleMove: () => void;
}) {
  return (
    <>
      {turnPhase === 'WAIT_ROLL' && (
        <button
          type="button"
          disabled={!isConnected || !isLocalTurn}
          className={`tactile-btn tactile-btn--primary ${styles.actionBtn}`}
          onClick={onRollDice}
        >
          Lanzar dados
        </button>
      )}
      {canExitAll && (
        <button
          type="button"
          disabled={!isConnected}
          className={`tactile-btn tactile-btn--primary ${styles.actionBtn}`}
          onClick={onJailExitAll}
        >
          Sacar fichas de la cárcel
        </button>
      )}
      {canExitOneAndMove && (
        <button
          type="button"
          disabled={!isConnected}
          className={`tactile-btn tactile-btn--secondary ${styles.actionBtn}`}
          onClick={onToggleJailSingleMove}
        >
          {jailSingleMoveActive
            ? 'Cancelar salida individual'
            : 'Sacar 1 y mover otra'}
        </button>
      )}
    </>
  );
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
  participants,
  localTokens,
  jailSingleMoveActive,
  isRolling = false,
  recommendation,
  onRollInitial,
  onRollDice,
  onJailExitAll,
  onToggleJailSingleMove,
  onCrownToken,
}: DiceControlsProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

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

  return (
    <section
      className={`tactile-card ${styles.panel}`}
      aria-label="Controles de dados"
    >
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
          <SpriteDie value={pendingDice[0]} rolling={isRolling} />
          <SpriteDie value={pendingDice[1]} rolling={isRolling} />
        </div>
      )}

      {(consecutivePairs > 0 || inJailCount === 4) && (
        <div className={styles.metaRow}>
          {consecutivePairs > 0 && (
            <span className={styles.badge}>
              {consecutivePairs} pares seguidos
            </span>
          )}
          {inJailCount === 4 && (
            <span className={styles.badge}>
              {jailAttemptsLeft} intentos restantes
            </span>
          )}
        </div>
      )}

      {turnPhase === 'WAIT_INITIAL_ROLL' && (
        <InitialRollSection
          isConnected={isConnected}
          localParticipantId={localParticipantId}
          pendingInitialIds={pendingInitialIds}
          initialRolls={initialRolls}
          participants={participants}
          onRollInitial={onRollInitial}
        />
      )}

      <TurnActionButtons
        isConnected={isConnected}
        isLocalTurn={isLocalTurn}
        turnPhase={turnPhase}
        canExitAll={canExitAll}
        canExitOneAndMove={canExitOneAndMove}
        jailSingleMoveActive={jailSingleMoveActive}
        onRollDice={onRollDice}
        onJailExitAll={onJailExitAll}
        onToggleJailSingleMove={onToggleJailSingleMove}
      />

      {turnPhase === 'WAIT_CROWN_CHOICE' && (
        <CrownChoiceSection
          isConnected={isConnected}
          isLocalTurn={isLocalTurn}
          localTokens={localTokens}
          onCrownToken={onCrownToken}
        />
      )}

      {isLocalTurn && recommendation && (
        <p className={styles.recommendation}>{recommendation.justification}</p>
      )}

      {!isConnected && (
        <p className={styles.hint}>Sin conexión con el servidor.</p>
      )}
    </section>
  );
}
