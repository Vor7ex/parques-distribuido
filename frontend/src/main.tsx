import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { BoardSvg } from './components/BoardSvg';
import { DiceControls } from './components/DiceControls';
import type { DieValue, TokenSnapshot } from './contracts/events';
import './styles/app.css';

const SAMPLE_BOARD_TOKENS: TokenSnapshot[] = [
  { participant_id: 'red', token_id: 0, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
  { participant_id: 'red', token_id: 1, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
  { participant_id: 'red', token_id: 2, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
  { participant_id: 'red', token_id: 3, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
  { participant_id: 'yellow', token_id: 0, color: 'YELLOW', node_id: 'TRACK_17', steps_from_salida: 0 },
  { participant_id: 'yellow', token_id: 1, color: 'YELLOW', node_id: 'TRACK_17', steps_from_salida: 0 },
  { participant_id: 'yellow', token_id: 2, color: 'YELLOW', node_id: 'TRACK_17', steps_from_salida: 0 },
  { participant_id: 'yellow', token_id: 3, color: 'YELLOW', node_id: 'TRACK_17', steps_from_salida: 0 },
  { participant_id: 'blue', token_id: 0, color: 'BLUE', node_id: 'TRACK_00', steps_from_salida: 17 },
  { participant_id: 'blue', token_id: 1, color: 'BLUE', node_id: 'TRACK_00', steps_from_salida: 17 },
  { participant_id: 'blue', token_id: 2, color: 'BLUE', node_id: 'TRACK_34', steps_from_salida: 0 },
  { participant_id: 'blue', token_id: 3, color: 'BLUE', node_id: 'TRACK_34', steps_from_salida: 0 },
  { participant_id: 'green', token_id: 0, color: 'GREEN', node_id: 'TRACK_51', steps_from_salida: 0 },
  { participant_id: 'green', token_id: 1, color: 'GREEN', node_id: 'TRACK_51', steps_from_salida: 0 },
  { participant_id: 'green', token_id: 2, color: 'GREEN', node_id: 'TRACK_51', steps_from_salida: 0 },
  { participant_id: 'green', token_id: 3, color: 'GREEN', node_id: 'TRACK_51', steps_from_salida: 0 },
];

function BoardSandbox() {
  const [dice, setDice] = useState<[DieValue, DieValue]>([3, 5]);
  const [rolling, setRolling] = useState(false);

  const handleRoll = () => {
    setRolling(true);
    window.setTimeout(() => {
      const d1 = (Math.floor(Math.random() * 6) + 1) as DieValue;
      const d2 = (Math.floor(Math.random() * 6) + 1) as DieValue;
      setDice([d1, d2]);
      setRolling(false);
    }, 480);
  };

  return (
    <main
      style={{
        maxWidth: '1040px',
        margin: '0 auto',
        padding: '1.5rem 1rem',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) 310px',
        gap: '1rem',
        alignItems: 'start',
      }}
    >
      <BoardSvg
        tokens={SAMPLE_BOARD_TOKENS}
        localParticipantId="red"
        activeParticipantId="red"
        activeColor="RED"
        turnPhase="WAIT_ACTION"
        pendingDice={dice}
        diceOverlay={dice}
        isDiceRolling={rolling}
        onMoveTokens={() => {}}
      />
      <DiceControls
        isConnected
        localParticipantId="red"
        activeParticipantId="red"
        activeParticipantName="Jugador Rojo"
        turnPhase="WAIT_ROLL"
        turnDeadlineMs={Date.now() + 45_000}
        clockOffsetMs={0}
        pendingDice={dice}
        consecutivePairs={0}
        jailAttemptsLeft={3}
        pendingInitialIds={[]}
        initialRolls={{}}
        participants={[]}
        localTokens={SAMPLE_BOARD_TOKENS.slice(0, 4)}
        jailSingleMoveActive={false}
        isRolling={rolling}
        recommendation={null}
        onRollInitial={() => {}}
        onRollDice={handleRoll}
        onJailExitAll={() => {}}
        onToggleJailSingleMove={() => {}}
        onCrownToken={() => {}}
      />
    </main>
  );
}

const isBoardSandbox =
  new URLSearchParams(window.location.search).get('board') === '1';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('No se encontró el elemento #root para montar la aplicación.');
}

createRoot(rootElement).render(
  <StrictMode>{isBoardSandbox ? <BoardSandbox /> : <App />}</StrictMode>,
);
