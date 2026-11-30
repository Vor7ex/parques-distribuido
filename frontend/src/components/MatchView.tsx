import { useEffect, useState } from 'react';
import type {
  DieValue,
  MoveIntent,
  PlayerColor,
  TokenId,
} from '../contracts/events';
import type { GameState } from '../state/gameReducer';
import type { MatchFinishedState } from '../state/gameReducer';
import { useGameStore } from '../state/gameStore';
import { BoardSvg } from './BoardSvg';
import { ConnectionAlerts } from './ConnectionAlerts';
import { DiceControls } from './DiceControls';
import styles from './MatchView.module.css';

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

function useMatchDiceRolling(
  pendingDice: readonly [DieValue, DieValue] | null,
): boolean {
  const [prevDice, setPrevDice] = useState(pendingDice);
  const [rollSeq, setRollSeq] = useState(0);
  const [isRolling, setIsRolling] = useState(false);

  if (pendingDice !== prevDice) {
    setPrevDice(pendingDice);
    if (pendingDice !== null) {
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
    }, 450);
    return () => window.clearTimeout(id);
  }, [isRolling, rollSeq]);

  return isRolling;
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
      : 'Completó sus 4 fichas en META.';

  return (
    <section
      className={`tactile-card ${styles.victoryCard}`}
      aria-label="Resultado de la partida"
    >
      <h2 className={styles.victoryTitle}>¡Victoria de {finished.winnerName}!</h2>
      <p className={styles.victoryReason}>{reasonText}</p>
      <span className={`tactile-badge ${styles.winnerBadge}`}>
        <span
          className={`${styles.colorDot} ${COLOR_DOT_CLASSES[finished.winnerColor]}`}
          aria-hidden="true"
        />
        <span>{COLOR_LABELS[finished.winnerColor]}</span>
      </span>
      <ul className={styles.summaryList} aria-label="Resumen de jugadores">
        {finished.summary.map((entry) => (
          <li key={entry.participant_id} className={styles.summaryRow}>
            <span>
              {entry.display_name} ({COLOR_LABELS[entry.color]})
            </span>
            <span className={styles.summaryMeta}>
              {entry.tokens_in_meta}/4 META · {entry.captures_made} capturas
            </span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className={`tactile-btn tactile-btn--primary ${styles.backBtn}`}
        onClick={onBackToLobby}
      >
        Volver a la sala
      </button>
    </section>
  );
}

function resolveMatchDerivedState(
  state: GameState,
  jailSingleState: { turnKey: string; active: boolean },
) {
  const { match, room, recommendation, session } = state;
  const localParticipantId = session ? session.userId : null;
  const diceLabel = match.pendingDice
    ? `${match.pendingDice[0]}-${match.pendingDice[1]}`
    : '';
  const turnKey = [
    match.activeParticipantId || '',
    match.turnPhase || '',
    diceLabel,
  ].join('|');
  const jailSingleMoveActive =
    jailSingleState.turnKey === turnKey && jailSingleState.active;
  const activeParticipant = room.participants.find(
    (p) => p.participant_id === match.activeParticipantId,
  );
  const activeParticipantName = activeParticipant
    ? activeParticipant.display_name
    : 'Jugador';
  const localTokens = match.tokens.filter(
    (token) => token.participant_id === localParticipantId,
  );
  const isPair = Boolean(
    match.pendingDice && match.pendingDice[0] === match.pendingDice[1],
  );
  const jailSingleMoveDie =
    jailSingleMoveActive && isPair && match.pendingDice
      ? match.pendingDice[0]
      : null;
  const isLocalTurn =
    localParticipantId !== null &&
    localParticipantId === match.activeParticipantId;
  const recommendedMoves: MoveIntent[] | undefined =
    isLocalTurn && recommendation
      ? recommendation.suggested_moves.map((step) => ({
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
    turnKey,
    jailSingleMoveActive,
    activeParticipantName,
    localTokens,
    jailSingleMoveDie,
    recommendedMoves,
    activeMatchFields,
  };
}

export function MatchView() {
  const { state, sendEvent, dismissMatch } = useGameStore();
  const isConnected = state.connectionStatus === 'connected';
  const { match, room, recommendation, clockOffsetMs, lastError } = state;
  const [jailSingleState, setJailSingleState] = useState({
    turnKey: '',
    active: false,
  });

  const derived = resolveMatchDerivedState(state, jailSingleState);
  const isDiceRolling = useMatchDiceRolling(derived.activeMatchFields.pendingDice);

  const handleMoveTokens = (moves: [MoveIntent] | [MoveIntent, MoveIntent]) => {
    setJailSingleState({ turnKey: derived.turnKey, active: false });
    sendEvent('match.move_token', { moves });
  };

  const handleJailSingleMove = (move: MoveIntent) => {
    setJailSingleState({ turnKey: derived.turnKey, active: false });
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
      <ConnectionAlerts
        isConnected={isConnected}
        serverErrorMessage={lastError?.message ?? null}
      />
      <div className={styles.layout}>
        <BoardSvg
          tokens={match.tokens}
          localParticipantId={derived.localParticipantId}
          activeParticipantId={derived.activeMatchFields.activeParticipantId}
          activeColor={derived.activeMatchFields.activeColor}
          turnPhase={derived.activeMatchFields.turnPhase}
          pendingDice={derived.activeMatchFields.pendingDice}
          recommendedMoves={derived.recommendedMoves}
          jailSingleMoveDie={derived.jailSingleMoveDie}
          diceOverlay={derived.activeMatchFields.diceOverlay}
          isDiceRolling={isDiceRolling}
          onMoveTokens={handleMoveTokens}
          onJailSingleMove={handleJailSingleMove}
          onCrownToken={handleCrownToken}
        />
        <div className={styles.sidebar}>
          {match.finished ? (
            <VictoryCard
              finished={match.finished}
              onBackToLobby={dismissMatch}
            />
          ) : (
            <DiceControls
              isConnected={isConnected}
              localParticipantId={derived.localParticipantId}
              activeParticipantId={match.activeParticipantId}
              activeParticipantName={derived.activeParticipantName}
              turnPhase={match.turnPhase}
              turnDeadlineMs={match.turnDeadlineMs}
              clockOffsetMs={clockOffsetMs}
              pendingDice={match.pendingDice}
              consecutivePairs={match.consecutivePairs}
              jailAttemptsLeft={match.jailAttemptsLeft}
              pendingInitialIds={match.pendingInitialIds}
              initialRolls={match.initialRolls}
              participants={room.participants}
              localTokens={derived.localTokens}
              jailSingleMoveActive={derived.jailSingleMoveActive}
              isRolling={isDiceRolling}
              recommendation={recommendation}
              onRollInitial={() => sendEvent('match.roll_initial', {})}
              onRollDice={() => sendEvent('match.roll_dice', {})}
              onJailExitAll={() =>
                sendEvent('match.jail_choice', { choice: 'EXIT_ALL' })
              }
              onToggleJailSingleMove={() =>
                setJailSingleState((prev) => ({
                  turnKey: derived.turnKey,
                  active:
                    prev.turnKey === derived.turnKey ? !prev.active : true,
                }))
              }
              onCrownToken={handleCrownToken}
            />
          )}
        </div>
      </div>
    </div>
  );
}
