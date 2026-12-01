import type { ParticipantInfo, PlayerColor } from '../contracts/events';
import { useGameStore } from '../state/gameStore';
import { ConnectionAlerts } from './ConnectionAlerts';
import styles from './LobbyPanel.module.css';

interface ColorOption {
  value: PlayerColor;
  label: string;
  swatchClass: string;
  buttonClass: string;
  rowClass: string;
  chipClass: string;
}

const COLOR_META: Record<PlayerColor, ColorOption> = {
  RED: {
    value: 'RED',
    label: 'Rojo',
    swatchClass: styles.swatchRED,
    buttonClass: styles.colorBtnRED,
    rowClass: styles.participantRowRED,
    chipClass: styles.previewChipRED,
  },
  YELLOW: {
    value: 'YELLOW',
    label: 'Amarillo',
    swatchClass: styles.swatchYELLOW,
    buttonClass: styles.colorBtnYELLOW,
    rowClass: styles.participantRowYELLOW,
    chipClass: styles.previewChipYELLOW,
  },
  BLUE: {
    value: 'BLUE',
    label: 'Azul',
    swatchClass: styles.swatchBLUE,
    buttonClass: styles.colorBtnBLUE,
    rowClass: styles.participantRowBLUE,
    chipClass: styles.previewChipBLUE,
  },
  GREEN: {
    value: 'GREEN',
    label: 'Verde',
    swatchClass: styles.swatchGREEN,
    buttonClass: styles.colorBtnGREEN,
    rowClass: styles.participantRowGREEN,
    chipClass: styles.previewChipGREEN,
  },
};

const COLOR_OPTIONS: readonly ColorOption[] = [
  COLOR_META.RED,
  COLOR_META.YELLOW,
  COLOR_META.BLUE,
  COLOR_META.GREEN,
];

function HostBadge() {
  return (
    <span
      className={`${styles.tag} ${styles.tagHost}`}
      aria-label="Anfitrión"
      title="Anfitrión"
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="var(--status-warning)"
        stroke="var(--ink)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
      <span className={styles.srOnly}>Anfitrión</span>
    </span>
  );
}

interface JoinRoomViewProps {
  participants: ParticipantInfo[];
  hostUserId: string | null;
  isConnected: boolean;
  isLocked: boolean;
  onJoin: () => void;
}

function JoinRoomView({
  participants,
  hostUserId,
  isConnected,
  isLocked,
  onJoin,
}: JoinRoomViewProps) {
  const isFull = participants.length >= 4;
  const emptyCount = Math.max(0, 4 - participants.length);
  const emptySlots = Array.from({ length: emptyCount }, (_, index) => index);
  let blockReason: string | null = null;
  if (isLocked) {
    blockReason = 'Hay una partida en curso en este momento.';
  } else if (isFull) {
    blockReason = 'La sala está llena (máximo 4 participantes).';
  }

  return (
    <div className={styles.joinBox}>
      {participants.length === 0 ? (
        <p className={styles.hint}>
          La mesa está libre. Entrarás como anfitrión.
        </p>
      ) : (
        <div className={styles.section}>
          <h3 className={styles.sectionTitle}>En la mesa ahora</h3>
          <div className={styles.previewGrid}>
            {participants.map((participant) => {
              const colorMeta = participant.color
                ? COLOR_META[participant.color]
                : null;
              const chipClass = colorMeta
                ? `${styles.previewChip} ${colorMeta.chipClass}`
                : styles.previewChip;
              const swatchClass = colorMeta
                ? colorMeta.swatchClass
                : styles.swatchNone;
              const isHost = participant.participant_id === hostUserId;

              return (
                <div key={participant.participant_id} className={chipClass}>
                  <span className={styles.previewMain}>
                    <span
                      className={`${styles.swatchDot} ${swatchClass}`}
                      aria-hidden="true"
                    />
                    <span className={styles.previewName}>
                      {participant.display_name}
                    </span>
                  </span>
                  {(isHost || participant.is_bot) && (
                    <span className={styles.previewMain}>
                      {isHost && <HostBadge />}
                      {participant.is_bot && <span className={styles.tag}>Bot</span>}
                    </span>
                  )}
                </div>
              );
            })}
            {emptySlots.map((slot) => (
              <div key={`empty-${slot}`} className={styles.emptySeat}>
                Disponible
              </div>
            ))}
          </div>
        </div>
      )}
      {blockReason && <p className={styles.hint}>{blockReason}</p>}
      <button
        type="button"
        disabled={!isConnected || isLocked || isFull}
        className={`tactile-btn tactile-btn--primary ${styles.joinAction}`}
        onClick={onJoin}
      >
        Entrar a la sala
      </button>
    </div>
  );
}

interface ParticipantListProps {
  participants: ParticipantInfo[];
  hostUserId: string | null;
  currentUserId: string | null;
  isHost: boolean;
  canManageBots: boolean;
  onRemoveBot: (participantId: string) => void;
}

function ParticipantList({
  participants,
  hostUserId,
  currentUserId,
  isHost,
  canManageBots,
  onRemoveBot,
}: ParticipantListProps) {
  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Jugadores en la mesa</h3>
      <ul className={styles.list} aria-label="Participantes">
        {participants.map((participant) => {
          const isHostParticipant = participant.participant_id === hostUserId;
          const isSelf = participant.participant_id === currentUserId;
          const colorMeta = participant.color
            ? COLOR_META[participant.color]
            : null;
          const colorLabel = colorMeta ? colorMeta.label : 'Sin color';
          const swatchClass = colorMeta
            ? colorMeta.swatchClass
            : styles.swatchNone;
          const rowClass = colorMeta
            ? `${styles.participantRow} ${colorMeta.rowClass}`
            : styles.participantRow;

          return (
            <li
              key={participant.participant_id}
              data-color={participant.color ?? undefined}
              className={rowClass}
            >
              <div className={styles.participantIdentity}>
                <span className={styles.participantName}>
                  {participant.display_name}
                </span>
                {isSelf && <span className={`${styles.tag} ${styles.tagSelf}`}>Tú</span>}
                {isHostParticipant && <HostBadge />}
                {participant.is_bot && <span className={styles.tag}>Bot</span>}
                {participant.connection_status === 'DISCONNECTED' && (
                  <span className={`${styles.tag} ${styles.tagOffline}`}>
                    Desconectado
                  </span>
                )}
              </div>
              <div className={styles.rowActions}>
                <span className={styles.colorTag}>
                  <span
                    className={`${styles.swatchDot} ${swatchClass}`}
                    aria-hidden="true"
                  />
                  <span>{colorLabel}</span>
                </span>
                {isHost && participant.is_bot && (
                  <button
                    type="button"
                    disabled={!canManageBots}
                    aria-label={`Quitar Bot ${participant.display_name}`}
                    className={`tactile-btn tactile-btn--secondary ${styles.removeBotBtn}`}
                    onClick={() => onRemoveBot(participant.participant_id)}
                  >
                    Quitar
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface ColorSelectorProps {
  participants: ParticipantInfo[];
  currentUserId: string | null;
  myColor: PlayerColor | null;
  disabled: boolean;
  onSelectColor: (color: PlayerColor) => void;
}

function ColorSelector({
  participants,
  currentUserId,
  myColor,
  disabled,
  onSelectColor,
}: ColorSelectorProps) {
  const ownersByColor = new Map<PlayerColor, ParticipantInfo>();
  for (const participant of participants) {
    if (participant.color !== null) {
      ownersByColor.set(participant.color, participant);
    }
  }

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Elige tu color</h3>
      <div
        className={styles.colorGrid}
        role="group"
        aria-label="Selector de color"
      >
        {COLOR_OPTIONS.map((option) => {
          const owner = ownersByColor.get(option.value);
          const isMine = myColor === option.value;
          const takenByOther =
            owner !== undefined && owner.participant_id !== currentUserId;
          let statusText = 'Libre';
          if (isMine) {
            statusText = 'Tu color';
          } else if (takenByOther) {
            statusText = owner.display_name;
          }

          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isMine}
              disabled={disabled || takenByOther}
              className={`${styles.colorBtn} ${option.buttonClass}`}
              onClick={() => onSelectColor(option.value)}
            >
              <span className={styles.colorBtnMain}>
                <span
                  className={`${styles.swatchDot} ${option.swatchClass}`}
                  aria-hidden="true"
                />
                <span>{option.label}</span>
              </span>
              <span className={styles.colorBtnStatus}>{statusText}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface LobbyActionsProps {
  isHost: boolean;
  isConnected: boolean;
  isWaiting: boolean;
  participantCount: number;
  allHaveColor: boolean;
  onAddBot: () => void;
  onStartMatch: () => void;
  onLeaveRoom: () => void;
}

function LobbyActions({
  isHost,
  isConnected,
  isWaiting,
  participantCount,
  allHaveColor,
  onAddBot,
  onStartMatch,
  onLeaveRoom,
}: LobbyActionsProps) {
  let hostBlockReason: string | null = null;
  if (isHost) {
    if (participantCount < 2) {
      hostBlockReason = 'Necesitas al menos 2 participantes para iniciar.';
    } else if (!allHaveColor) {
      hostBlockReason = 'Todos deben elegir un color antes de iniciar.';
    }
  }

  const canAddBot =
    isHost && isConnected && isWaiting && participantCount < 4;
  const canStart =
    isHost &&
    isConnected &&
    isWaiting &&
    participantCount >= 2 &&
    allHaveColor;

  return (
    <div className={styles.section}>
      {isHost && hostBlockReason && (
        <p className={styles.hint}>{hostBlockReason}</p>
      )}
      {!isHost && (
        <p className={styles.hint}>
          Esperando a que el anfitrión inicie la partida.
        </p>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          disabled={!isConnected || !isWaiting}
          className={`tactile-btn tactile-btn--secondary ${styles.secondaryAction}`}
          onClick={onLeaveRoom}
        >
          Salir de la sala
        </button>
        {isHost && (
          <button
            type="button"
            disabled={!canAddBot}
            className={`tactile-btn tactile-btn--secondary ${styles.secondaryAction}`}
            onClick={onAddBot}
          >
            Agregar Bot
          </button>
        )}
        {isHost && (
          <button
            type="button"
            disabled={!canStart}
            className={`tactile-btn tactile-btn--primary ${styles.primaryAction}`}
            onClick={onStartMatch}
          >
            Iniciar partida
          </button>
        )}
      </div>
    </div>
  );
}

export function LobbyPanel() {
  const { state, sendEvent } = useGameStore();
  const isConnected = state.connectionStatus === 'connected';
  const currentUserId = state.session?.userId ?? null;
  const { status, locked, hostUserId, participants } = state.room;

  let selfParticipant: ParticipantInfo | undefined;
  if (currentUserId !== null) {
    for (const participant of participants) {
      if (participant.participant_id === currentUserId) {
        selfParticipant = participant;
        break;
      }
    }
  }

  const isHost = currentUserId !== null && currentUserId === hostUserId;
  const isWaiting = status === 'WAITING';
  const isRoomLocked = locked || !isWaiting;
  const allHaveColor = participants.every((p) => p.color !== null);

  return (
    <section
      className={`tactile-card ${styles.panel}`}
      aria-label="Sala de espera"
    >
      <div className={styles.header}>
        <h2 className={styles.title}>Sala de espera</h2>
        <span className={styles.capacity}>{participants.length} / 4</span>
      </div>

      <ConnectionAlerts
        isConnected={isConnected}
        serverErrorMessage={
          state.lastError?.related_event === 'stats.query'
            ? null
            : (state.lastError?.message ?? null)
        }
      />

      {!selfParticipant ? (
        <JoinRoomView
          participants={participants}
          hostUserId={hostUserId}
          isConnected={isConnected}
          isLocked={isRoomLocked}
          onJoin={() => sendEvent('room.join', {})}
        />
      ) : (
        <>
          <ParticipantList
            participants={participants}
            hostUserId={hostUserId}
            currentUserId={currentUserId}
            isHost={isHost}
            canManageBots={isHost && isConnected && isWaiting}
            onRemoveBot={(participantId) =>
              sendEvent('room.remove_bot', { participant_id: participantId })
            }
          />
          <ColorSelector
            participants={participants}
            currentUserId={currentUserId}
            myColor={selfParticipant.color}
            disabled={!isConnected || !isWaiting}
            onSelectColor={(color) => sendEvent('room.select_color', { color })}
          />
          <LobbyActions
            isHost={isHost}
            isConnected={isConnected}
            isWaiting={isWaiting}
            participantCount={participants.length}
            allHaveColor={allHaveColor}
            onAddBot={() => sendEvent('room.add_bot', {})}
            onStartMatch={() => sendEvent('room.start_match', {})}
            onLeaveRoom={() => sendEvent('room.leave', {})}
          />
        </>
      )}
    </section>
  );
}
