import { AuthPanel } from './components/AuthPanel';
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

function AppContent() {
  const { state } = useGameStore();

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <h1 className={styles.logo} aria-label="Parqués">
          {TITLE_LETTERS.map((letter) => (
            <span key={letter.id} className={styles.legoLetter} aria-hidden="true">
              {letter.char}
            </span>
          ))}
        </h1>
      </header>
      <main className={styles.main}>
        {!state.session ? <AuthPanel /> : null}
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
