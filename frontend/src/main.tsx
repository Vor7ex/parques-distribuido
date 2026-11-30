import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { BoardSvg } from './components/BoardSvg';
import type { TokenSnapshot } from './contracts/events';
import './styles/app.css';

const SAMPLE_BOARD_TOKENS: TokenSnapshot[] = [
  { participant_id: 'red', token_id: 0, color: 'RED', node_id: 'JAIL_RED', steps_from_salida: -1 },
  { participant_id: 'red', token_id: 1, color: 'RED', node_id: 'TRACK_00', steps_from_salida: 0 },
  { participant_id: 'red', token_id: 2, color: 'RED', node_id: 'HOME_RED_3', steps_from_salida: 67 },
  { participant_id: 'red', token_id: 3, color: 'RED', node_id: 'META', steps_from_salida: 71 },
  { participant_id: 'yellow', token_id: 0, color: 'YELLOW', node_id: 'JAIL_YELLOW', steps_from_salida: -1 },
  { participant_id: 'yellow', token_id: 1, color: 'YELLOW', node_id: 'TRACK_17', steps_from_salida: 0 },
  { participant_id: 'yellow', token_id: 2, color: 'YELLOW', node_id: 'TRACK_24', steps_from_salida: 7 },
  { participant_id: 'yellow', token_id: 3, color: 'YELLOW', node_id: 'HOME_YELLOW_5', steps_from_salida: 69 },
  { participant_id: 'blue', token_id: 0, color: 'BLUE', node_id: 'JAIL_BLUE', steps_from_salida: -1 },
  { participant_id: 'blue', token_id: 1, color: 'BLUE', node_id: 'JAIL_BLUE', steps_from_salida: -1 },
  { participant_id: 'blue', token_id: 2, color: 'BLUE', node_id: 'TRACK_34', steps_from_salida: 0 },
  { participant_id: 'blue', token_id: 3, color: 'BLUE', node_id: 'TRACK_46', steps_from_salida: 12 },
  { participant_id: 'green', token_id: 0, color: 'GREEN', node_id: 'JAIL_GREEN', steps_from_salida: -1 },
  { participant_id: 'green', token_id: 1, color: 'GREEN', node_id: 'TRACK_51', steps_from_salida: 0 },
  { participant_id: 'green', token_id: 2, color: 'GREEN', node_id: 'TRACK_58', steps_from_salida: 7 },
  { participant_id: 'green', token_id: 3, color: 'GREEN', node_id: 'META', steps_from_salida: 71 },
];

const isBoardSandbox =
  new URLSearchParams(window.location.search).get('board') === '1';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('No se encontró el elemento #root para montar la aplicación.');
}

createRoot(rootElement).render(
  <StrictMode>
    {isBoardSandbox ? (
      <main style={{ padding: '1.5rem 1rem' }}>
        <BoardSvg
          tokens={SAMPLE_BOARD_TOKENS}
          localParticipantId="red"
          activeParticipantId="red"
          activeColor="RED"
          turnPhase="WAIT_ACTION"
          pendingDice={[3, 5]}
          onMoveTokens={() => {}}
        />
      </main>
    ) : (
      <App />
    )}
  </StrictMode>,
);
