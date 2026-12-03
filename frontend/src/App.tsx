import { useState } from 'react';
import { AuthPanel } from './components/AuthPanel';
import { LobbyPanel } from './components/LobbyPanel';
import { MatchView } from './components/MatchView';
import { StatsModal } from './components/StatsModal';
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

interface NavbarProps {
  session: { username: string } | null;
  isConnected: boolean;
  showStatsButton: boolean;
  onOpenStats: () => void;
  onLogout: () => void;
  isCompact?: boolean;
}

function Navbar({
  session,
  isConnected,
  showStatsButton,
  onOpenStats,
  onLogout,
  isCompact,
}: NavbarProps) {
  return (
    <header
      className={`${styles.navbar} ${isCompact ? styles.navbarCompact : ''}`}
      role="banner"
    >
      <div
        className={`${styles.navContainer} ${
          session ? styles.navContainerWithSession : ''
        }`}
      >
        <div className={styles.navBrand}>
          <h1 className={styles.logo} aria-label="Parqués">
            {TITLE_LETTERS.map((letter, index) => (
              <span
                key={letter.id}
                className={styles.legoLetter}
                style={{ '--letter-index': index } as React.CSSProperties}
                aria-hidden="true"
              >
                {letter.char}
              </span>
            ))}
          </h1>
        </div>
        {session && (
          <div className={styles.navUserSection}>
            <div className={styles.sessionIdentity}>
              <span
                className={`tactile-dot ${
                  isConnected ? 'tactile-dot--success' : 'tactile-dot--warning'
                }`}
                aria-hidden="true"
              />
              <span className={styles.sessionName}>{session.username}</span>
            </div>
            <div className={styles.navActions}>
              {showStatsButton && (
                <button
                  type="button"
                  disabled={!isConnected}
                  className={`tactile-btn tactile-btn--secondary ${styles.logoutButton}`}
                  onClick={onOpenStats}
                >
                  Estadísticas
                </button>
              )}
              <button
                type="button"
                disabled={!isConnected}
                className={`tactile-btn tactile-btn--secondary ${styles.logoutButton}`}
                onClick={onLogout}
              >
                Cerrar sesión
              </button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}

function AppContent() {
  const { state, sendEvent } = useGameStore();
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const isConnected = state.connectionStatus === 'connected';
  const showMatchView =
    state.session !== null &&
    state.match.matchId !== null &&
    state.match.turnOrder.includes(state.session.userId);

  if ((!state.session || showMatchView) && isStatsOpen) {
    setIsStatsOpen(false);
  }

  const shellClassName = showMatchView
    ? `${styles.shell} ${styles.shellMatch}`
    : styles.shell;
  const mainClassName = showMatchView
    ? `${styles.main} ${styles.mainMatch}`
    : styles.main;

  return (
    <div className={styles.appRoot}>
      <Navbar
        session={state.session}
        isConnected={isConnected}
        showStatsButton={Boolean(state.session && !showMatchView)}
        onOpenStats={() => setIsStatsOpen(true)}
        onLogout={() => {
          setIsStatsOpen(false);
          sendEvent('auth.logout', {});
        }}
        isCompact={showMatchView}
      />
      <div className={styles.navbarShadow} aria-hidden="true" />
      <div className={shellClassName}>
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
      {state.session && !showMatchView && isStatsOpen && (
        <StatsModal
          isOpen={isStatsOpen}
          onClose={() => setIsStatsOpen(false)}
        />
      )}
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
