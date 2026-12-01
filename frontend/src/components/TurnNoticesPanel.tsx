import { useState } from 'react';
import type { NoticeEntry } from '../state/gameReducer';
import { formatFriendlyNotice } from './noticeFormatter';
import styles from './TurnNoticesPanel.module.css';

export interface TurnNoticesPanelProps {
  notices: readonly NoticeEntry[];
}

function resolveNoticeTone(text: string): 'disconnect' | 'capture' | 'normal' {
  const normalized = text.toLowerCase();
  if (normalized.includes('desconect')) {
    return 'disconnect';
  }
  if (normalized.includes('captur')) {
    return 'capture';
  }
  return 'normal';
}

export function TurnNoticesPanel({ notices }: TurnNoticesPanelProps) {
  const [isOpen, setIsOpen] = useState(false);

  const orderedNotices = [...notices].reverse();
  const latestNotice = orderedNotices[0] ?? null;
  const latestText = latestNotice
    ? formatFriendlyNotice(latestNotice.text)
    : null;
  const latestTone = latestText ? resolveNoticeTone(latestText) : 'normal';

  return (
    <section
      className={`tactile-card ${styles.panel}`}
      aria-label="Bitácora de partida"
    >
      <button
        type="button"
        aria-expanded={isOpen}
        className={styles.toggleBtn}
        onClick={() => setIsOpen((prev) => !prev)}
      >
        <span className={styles.headingGroup}>
          <span className={styles.title}>Bitácora de partida</span>
          <span className={styles.countBadge}>{notices.length}</span>
          {!isOpen && latestTone === 'disconnect' && (
            <span className={`${styles.toneBadge} ${styles.toneDisconnect}`}>
              Desconexión
            </span>
          )}
          {!isOpen && latestTone === 'capture' && (
            <span className={`${styles.toneBadge} ${styles.toneCapture}`}>
              Captura
            </span>
          )}
        </span>
        <span className={styles.chevron}>
          <span>{isOpen ? 'Ocultar' : 'Ver'}</span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={`${styles.chevronIcon} ${isOpen ? styles.chevronOpen : ''}`}
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </button>

      {isOpen &&
        (orderedNotices.length === 0 ? (
          <p className={styles.empty}>Sin eventos registrados todavía.</p>
        ) : (
          <ul
            className={styles.list}
            aria-label="Eventos recientes de la partida"
          >
            {orderedNotices.map((entry) => {
              const friendly = formatFriendlyNotice(entry.text);
              const tone = resolveNoticeTone(friendly);
              const itemClass =
                tone === 'disconnect'
                  ? `${styles.item} ${styles.itemDisconnect}`
                  : tone === 'capture'
                    ? `${styles.item} ${styles.itemCapture}`
                    : styles.item;
              return (
                <li key={entry.id} className={itemClass}>
                  {friendly}
                </li>
              );
            })}
          </ul>
        ))}
    </section>
  );
}
