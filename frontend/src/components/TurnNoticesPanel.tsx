import { useCallback, useLayoutEffect, useRef, useState } from 'react';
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
  const listRef = useRef<HTMLUListElement>(null);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);

  // Los eventos se ordenan de abajo hacia arriba (más antiguos arriba, nuevos abajo emergiendo)
  const orderedNotices = [...notices];
  const latestNotice = notices[notices.length - 1] ?? null;
  const latestText = latestNotice
    ? formatFriendlyNotice(latestNotice.text)
    : null;
  const latestTone = latestText ? resolveNoticeTone(latestText) : 'normal';

  const scrollToBottom = useCallback(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
    if (typeof bottomAnchorRef.current?.scrollIntoView === 'function') {
      bottomAnchorRef.current.scrollIntoView({ block: 'end' });
    }
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) {
      return;
    }
    scrollToBottom();
    const rafId = requestAnimationFrame(scrollToBottom);
    return () => cancelAnimationFrame(rafId);
  }, [isOpen, notices.length, scrollToBottom]);

  return (
    <section
      className={`tactile-card ${styles.panel} ${isOpen ? styles.panelOpen : ''}`}
      aria-label="Bitácora de partida"
    >
      {isOpen &&
        (orderedNotices.length === 0 ? (
          <p className={styles.empty}>Sin eventos registrados todavía.</p>
        ) : (
          <div className={styles.listWrapper}>
            <ul
              ref={listRef}
              className={styles.list}
              aria-label="Eventos recientes de la partida"
            >
              <div className={styles.topSpacer} aria-hidden="true" />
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
              <div
                ref={bottomAnchorRef}
                className={styles.bottomAnchor}
                aria-hidden="true"
              />
            </ul>
          </div>
        ))}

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
            <polyline points="18 15 12 9 6 15" />
          </svg>
        </span>
      </button>
    </section>
  );
}
