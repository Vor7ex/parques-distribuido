import { AuthPanel } from './components/AuthPanel';
import { LobbyPanel } from './components/LobbyPanel';
import { MatchView } from './components/MatchView';
import type { GameTransport } from './services/wsClient';
import { GameProvider, useGameStore } from './state/gameStore';
import styles from './App.module.css';

const TITLE_LETTERS = [
  { id: 'letter-p', char: 'P' },
  { id: 'letter-a', char: 'A' },
  { id: 'letter-r', char: 'R' },
  { id: 'letter-q', char: 'Q' },
  { id: 'letter-u', char: 'U' },
  { id: 'letter-e', char: 'É' },
  { id: 'letter-s', char: 'S' },
] as const;

interface SessionBarProps {
  username: string;
  isConnected: boolean;
  onLogout: () => void;
}

function SessionBar({ username, isConnected, onLogout }: SessionBarProps) {
  return (
    <div className={`tactile-card ${styles.sessionBar}`}>
      <div className={styles.sessionIdentity}>
        <span
          className={`tactile-dot ${
            isConnected ? 'tactile-dot--success' : 'tactile-dot--warning'
          }`}
          aria-hidden="true"
        />
        <span className={styles.sessionName}>{username}</span>
      </div>
      <button
        type="button"
        disabled={!isConnected}
        className={`tactile-btn tactile-btn--secondary ${styles.logoutButton}`}
        onClick={onLogout}
      >
        Cerrar sesión
      </button>
    </div>
  );
}

function AppContent() {
  const { state, sendEvent } = useGameStore();
  const isConnected = state.connectionStatus === 'connected';
  const showMatchView =
    state.session !== null &&
    state.match.matchId !== null &&
    state.match.turnOrder.includes(state.session.userId);

  const shellClassName = showMatchView
    ? `${styles.shell} ${styles.shellMatch}`
    : styles.shell;
  const headerClassName = [
    styles.header,
    state.session ? styles.headerWithSession : '',
    showMatchView ? styles.headerCompact : '',
  ]
    .filter(Boolean)
    .join(' ');
  const mainClassName = showMatchView
    ? `${styles.main} ${styles.mainMatch}`
    : styles.main;

  return (
    <div className={shellClassName}>
      <header className={headerClassName}>
        <h1 className={styles.logo} aria-label="Parqués">
          {TITLE_LETTERS.map((letter) => (
            <span key={letter.id} className={styles.legoLetter} aria-hidden="true">
              {letter.char}
            </span>
          ))}
        </h1>
        {state.session && (
          <SessionBar
            username={state.session.username}
            isConnected={isConnected}
            onLogout={() => sendEvent('auth.logout', {})}
          />
        )}
      </header>
      <main className={mainClassName}>
        {!state.session ? (
          <AuthPanel />
        ) : showMatchView ? (
          <MatchView />
        ) : (
          <LobbyPanel />
        )}
      </main>
    </div>
  );
}

export interface AppProps {
  transport?: GameTransport;
}

export function App({ transport }: AppProps) {
  return (
    <GameProvider transport={transport}>
      <AppContent />
    </GameProvider>
  );
}
