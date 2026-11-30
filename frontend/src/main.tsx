import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { BoardSvg } from './components/BoardSvg';
import { DiceControls } from './components/DiceControls';
import type { DieValue, PlayerColor, TokenSnapshot } from './contracts/events';
import './styles/app.css';

const SANDBOX_PLAYERS: ReadonlyArray<{
  id: string;
  color: PlayerColor;
  name: string;
}> = [
  { id: 'red', color: 'RED', name: 'Jugador Rojo' },
  { id: 'yellow', color: 'YELLOW', name: 'Jugador Amarillo' },
  { id: 'blue', color: 'BLUE', name: 'Jugador Azul' },
  { id: 'green', color: 'GREEN', name: 'Jugador Verde' },
];

const SAMPLE_BOARD_TOKENS: TokenSnapshot[] = SANDBOX_PLAYERS.flatMap((player) =>
  [0, 1, 2, 3].map((tokenId) => ({
    participant_id: player.id,
    token_id: tokenId as 0 | 1 | 2 | 3,
    color: player.color,
    node_id: `JAIL_${player.color}`,
    steps_from_salida: -1,
  })),
);

function BoardSandbox() {
  const [dice, setDice] = useState<[DieValue, DieValue]>([3, 5]);
  const [rolling, setRolling] = useState(false);
  const [turnIndex, setTurnIndex] = useState(0);
  const activePlayer = SANDBOX_PLAYERS[turnIndex];

  const handleRoll = () => {
    setRolling(true);
    window.setTimeout(() => {
      const d1 = (Math.floor(Math.random() * 6) + 1) as DieValue;
      const d2 = (Math.floor(Math.random() * 6) + 1) as DieValue;
      setDice([d1, d2]);
      setRolling(false);
    }, 480);
  };

  const handleNextTurn = () => {
    setTurnIndex((prev) => (prev + 1) % SANDBOX_PLAYERS.length);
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
        localParticipantId={activePlayer.id}
        activeParticipantId={activePlayer.id}
        activeColor={activePlayer.color}
        turnPhase="WAIT_ACTION"
        pendingDice={dice}
        diceOverlay={dice}
        isDiceRolling={rolling}
        onMoveTokens={() => {}}
      />
      <div style={{ display: 'grid', gap: '0.75rem' }}>
        <DiceControls
          isConnected
          localParticipantId={activePlayer.id}
          activeParticipantId={activePlayer.id}
          activeParticipantName={activePlayer.name}
          turnPhase="WAIT_ROLL"
          turnDeadlineMs={Date.now() + 45_000}
          clockOffsetMs={0}
          pendingDice={dice}
          consecutivePairs={0}
          jailAttemptsLeft={3}
          pendingInitialIds={[]}
          initialRolls={{}}
          participants={[]}
          localTokens={SAMPLE_BOARD_TOKENS.filter(
            (token) => token.participant_id === activePlayer.id,
          )}
          jailSingleMoveActive={false}
          isRolling={rolling}
          recommendation={null}
          onRollInitial={() => {}}
          onRollDice={handleRoll}
          onJailExitAll={() => {}}
          onToggleJailSingleMove={() => {}}
          onCrownToken={() => {}}
        />
        <button
          type="button"
          onClick={handleNextTurn}
          style={{
            padding: '0.6rem 0.9rem',
            borderRadius: '8px',
            border: '1px solid #cbd5e1',
            background: '#ffffff',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Siguiente turno ({activePlayer.color})
        </button>
      </div>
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
