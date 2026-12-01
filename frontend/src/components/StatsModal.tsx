import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ParticipantOutcome, PlayerColor } from '../contracts/events';
import { useGameStore } from '../state/gameStore';
import styles from './StatsModal.module.css';

type StatsTab = 'personal' | 'global';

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

const OUTCOME_META: Record<
  ParticipantOutcome,
  { label: string; badgeClass: string }
> = {
  WON: { label: 'Victoria', badgeClass: 'tactile-badge--success' },
  LOST: { label: 'Derrota', badgeClass: 'tactile-badge--warning' },
  DISCONNECTED: { label: 'Desconectado', badgeClass: 'tactile-badge--danger' },
};

const USERNAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

function validateTargetUsername(raw: string): string | null {
  if (raw.length === 0) {
    return null;
  }
  if (raw.length < 3 || raw.length > 24) {
    return 'El usuario debe tener entre 3 y 24 caracteres.';
  }
  if (!USERNAME_PATTERN.test(raw)) {
    return 'Solo letras, números, guion (-) y guion bajo (_).';
  }
  return null;
}

function formatMatchDate(timestampMs: number): string {
  try {
    return new Intl.DateTimeFormat('es-CO', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(timestampMs));
  } catch {
    return new Date(timestampMs).toLocaleString();
  }
}

export interface StatsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function StatsModal({ isOpen, onClose }: StatsModalProps) {
  const { state, sendEvent, clearError } = useGameStore();
  const isConnected = state.connectionStatus === 'connected';
  const sessionUsername = state.session?.username ?? null;
  const stats = state.stats;
  const statsServerError =
    state.lastError?.related_event === 'stats.query'
      ? state.lastError.message
      : null;

  const [activeTab, setActiveTab] = useState<StatsTab>('personal');
  const [targetInput, setTargetInput] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadedStatsRef, setLoadedStatsRef] = useState(stats);
  const [seenErrorRef, setSeenErrorRef] = useState(state.lastError);

  if (stats !== loadedStatsRef) {
    setLoadedStatsRef(stats);
    if (isLoading) {
      setIsLoading(false);
    }
  }

  if (state.lastError !== seenErrorRef) {
    setSeenErrorRef(state.lastError);
    if (state.lastError?.related_event === 'stats.query' && isLoading) {
      setIsLoading(false);
    }
  }

  if (!isConnected && isLoading) {
    setIsLoading(false);
  }

  const handleClose = useCallback(() => {
    setValidationError(null);
    clearError();
    onClose();
  }, [clearError, onClose]);

  useEffect(() => {
    if (!isOpen || !isConnected || !sessionUsername) {
      return;
    }
    setActiveTab('personal');
    setIsLoading(true);
    sendEvent('stats.query', {});
  }, [isOpen, isConnected, sessionUsername, sendEvent]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleClose]);

  const queryPlayer = (rawName: string) => {
    if (!isConnected) {
      return;
    }
    const trimmed = rawName.trim();
    const error = validateTargetUsername(trimmed);
    if (error) {
      setValidationError(error);
      return;
    }
    setValidationError(null);
    setIsLoading(true);
    sendEvent('stats.query', trimmed ? { target_username: trimmed } : {});
  };

  const handleTabChange = (nextTab: StatsTab) => {
    setActiveTab(nextTab);
    setValidationError(null);
    if (
      nextTab === 'personal' &&
      isConnected &&
      sessionUsername &&
      stats?.target_probability &&
      stats.target_probability.username.toLowerCase() !==
        sessionUsername.toLowerCase()
    ) {
      setIsLoading(true);
      sendEvent('stats.query', {});
    }
  };

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    queryPlayer(targetInput);
  };

  if (!isOpen) {
    return null;
  }

  const activeError = validationError ?? statsServerError;

  return (
    <div
      className={styles.overlay}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          handleClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="stats-modal-title"
        className={`tactile-card ${styles.dialog}`}
      >
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <h2 id="stats-modal-title" className={styles.title}>
              Estadísticas
            </h2>
            {isLoading && (
              <span className={styles.loadingText} aria-live="polite">
                Cargando estadísticas…
              </span>
            )}
          </div>
          <div className={styles.headerActions}>
            <button
              type="button"
              aria-label="Actualizar"
              title="Actualizar"
              disabled={!isConnected}
              className={`tactile-btn tactile-btn--secondary ${styles.iconBtn}`}
              onClick={() =>
                queryPlayer(activeTab === 'global' ? targetInput : '')
              }
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.3"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Cerrar"
              title="Cerrar"
              className={`tactile-btn tactile-btn--secondary ${styles.iconBtn}`}
              onClick={handleClose}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </header>

        <div className={styles.tabsWrap}>
          <div className={styles.tabs} role="tablist" aria-label="Vistas de estadísticas">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'personal'}
              className={styles.tab}
              onClick={() => handleTabChange('personal')}
            >
              Mis estadísticas
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'global'}
              className={styles.tab}
              onClick={() => handleTabChange('global')}
            >
              Clasificación y jugadores
            </button>
          </div>
        </div>

        <div className={styles.body}>
          {!isConnected && (
            <div className="tactile-alert tactile-alert--warning">
              <span
                className="tactile-dot tactile-dot--warning"
                aria-hidden="true"
              />
              <span>Sin conexión. Reconecta para consultar estadísticas.</span>
            </div>
          )}

          {activeTab === 'personal' ? (
            <>
              <section
                aria-label="Probabilidad de victoria"
                className={styles.section}
              >
                <h3 className={styles.sectionTitle}>Probabilidad de victoria</h3>
                {stats?.target_probability ? (
                  <div className={styles.probabilityCard}>
                    <div className={styles.probabilityHeader}>
                      <span className={styles.probabilityUser}>
                        {stats.target_probability.username}
                      </span>
                      <span className={styles.probabilityPct}>
                        {stats.target_probability.win_probability_pct}%
                      </span>
                    </div>
                    {stats.target_probability.has_history ? (
                      <p className={styles.probabilityMeta}>
                        {stats.target_probability.matches_won} ganadas de{' '}
                        {stats.target_probability.matches_played} partidas
                      </p>
                    ) : (
                      <p className={styles.probabilityMeta}>
                        Sin historial previo (0 partidas jugadas)
                      </p>
                    )}
                  </div>
                ) : (
                  <p className={styles.emptyText}>
                    Sin datos de probabilidad disponibles.
                  </p>
                )}
              </section>

              <section aria-label="Historial personal" className={styles.section}>
                <h3 className={styles.sectionTitle}>
                  Historial personal (Últimas 10)
                </h3>
                {stats && stats.personal_history.length > 0 ? (
                  <ul className={styles.list}>
                    {stats.personal_history.map((item) => {
                      const outcome = OUTCOME_META[item.outcome];
                      return (
                        <li
                          key={item.match_id}
                          className={`${styles.listRow} ${styles.historyRow}`}
                        >
                          <span
                            className={`tactile-badge ${outcome.badgeClass} ${styles.outcomeBadge}`}
                          >
                            {outcome.label}
                          </span>
                          <span className={styles.colorTag}>
                            <span
                              className={`${styles.colorDot} ${COLOR_DOT_CLASSES[item.color]}`}
                              aria-hidden="true"
                            />
                            <span>{COLOR_LABELS[item.color]}</span>
                          </span>
                          <span className={styles.rowMeta}>
                            Ganador: {item.winner_name}
                          </span>
                          <span className={styles.rowMeta}>
                            {item.tokens_in_meta} / 4
                          </span>
                          <span className={styles.rowDate}>
                            {formatMatchDate(item.ended_at_ms)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className={styles.emptyText}>
                    Aún no tienes partidas concluidas.
                  </p>
                )}
              </section>
            </>
          ) : (
            <>
              <section
                aria-label="Probabilidad de victoria"
                className={styles.section}
              >
                <h3 className={styles.sectionTitle}>
                  Consultar jugador
                </h3>
                <form className={styles.searchForm} onSubmit={handleSearchSubmit}>
                  <label
                    htmlFor="stats-target-username"
                    className={styles.srOnly}
                  >
                    Consultar jugador
                  </label>
                  <input
                    id="stats-target-username"
                    type="text"
                    className={styles.searchInput}
                    placeholder="Buscar jugador (vacío = tú)"
                    value={targetInput}
                    onChange={(event) => {
                      setTargetInput(event.target.value);
                      if (validationError) {
                        setValidationError(null);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    disabled={!isConnected}
                    className="tactile-btn tactile-btn--primary"
                  >
                    Consultar
                  </button>
                </form>

                {activeError && (
                  <div
                    role="alert"
                    className="tactile-alert tactile-alert--danger"
                  >
                    <span
                      className="tactile-dot tactile-dot--danger"
                      aria-hidden="true"
                    />
                    <span>{activeError}</span>
                  </div>
                )}

                {stats?.target_probability ? (
                  <div className={styles.probabilityCard}>
                    <div className={styles.probabilityHeader}>
                      <span className={styles.probabilityUser}>
                        {stats.target_probability.username}
                      </span>
                      <span className={styles.probabilityPct}>
                        {stats.target_probability.win_probability_pct}%
                      </span>
                    </div>
                    {stats.target_probability.has_history ? (
                      <p className={styles.probabilityMeta}>
                        {stats.target_probability.matches_won} ganadas de{' '}
                        {stats.target_probability.matches_played} partidas
                      </p>
                    ) : (
                      <p className={styles.probabilityMeta}>
                        Sin historial previo (0 partidas jugadas)
                      </p>
                    )}
                  </div>
                ) : (
                  <p className={styles.emptyText}>
                    Sin datos de probabilidad disponibles.
                  </p>
                )}
              </section>

              <section
                aria-label="Clasificación global"
                className={styles.section}
              >
                <h3 className={styles.sectionTitle}>
                  Clasificación global (Top 10)
                </h3>
                {stats && stats.leaderboard.length > 0 ? (
                  <ol className={styles.list}>
                    {stats.leaderboard.map((entry, index) => {
                      const isSelf =
                        sessionUsername !== null &&
                        entry.username.toLowerCase() ===
                          sessionUsername.toLowerCase();
                      return (
                        <li key={entry.username} className={styles.listRow}>
                          <span className={styles.rank}>#{index + 1}</span>
                          <span className={styles.rowMain}>
                            <button
                              type="button"
                              disabled={!isConnected}
                              className={styles.playerLink}
                              onClick={() => {
                                setTargetInput(entry.username);
                                queryPlayer(entry.username);
                              }}
                            >
                              {entry.username}
                            </button>
                            {isSelf && (
                              <span
                                className={`tactile-badge ${styles.selfTag}`}
                              >
                                Tú
                              </span>
                            )}
                          </span>
                          <span className={styles.rowMeta}>
                            {entry.matches_won}V / {entry.matches_played}P
                          </span>
                          <span className={styles.rowPct}>
                            {entry.win_rate_pct}%
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className={styles.emptyText}>
                    Aún no hay jugadores en la clasificación.
                  </p>
                )}
              </section>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
