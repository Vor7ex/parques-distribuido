import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  buildClientEnvelope,
  type ClientEventName,
  type ClientPayloadByEvent,
  type ClientToServerEnvelope,
  type PublicAuthEventName,
  type RoomEventName,
  type SessionOnlyEventName,
} from '../contracts/events';
import {
  createGameTransport,
  type GameTransport,
} from '../services/wsClient';
import {
  gameReducer,
  initialGameState,
  type GameState,
} from './gameReducer';

export interface GameContextValue {
  state: GameState;
  sendEvent: <K extends ClientEventName>(
    event: K,
    payload: ClientPayloadByEvent[K],
  ) => void;
  clearError: () => void;
  dismissMatch: () => void;
}

const GameContext = createContext<GameContextValue | null>(null);

const PUBLIC_AUTH_EVENTS: ReadonlySet<ClientEventName> =
  new Set<PublicAuthEventName>(['auth.register', 'auth.login']);

const SESSION_ONLY_EVENTS: ReadonlySet<ClientEventName> =
  new Set<SessionOnlyEventName>(['auth.logout', 'stats.query']);

function createEnvelopeForState<K extends ClientEventName>(
  event: K,
  payload: ClientPayloadByEvent[K],
  sessionToken: string | null,
): ClientToServerEnvelope {
  if (PUBLIC_AUTH_EVENTS.has(event)) {
    return buildClientEnvelope(
      event as PublicAuthEventName,
      payload as ClientPayloadByEvent[PublicAuthEventName],
    );
  }
  if (!sessionToken) {
    throw new Error(`El evento ${event} requiere una sesión activa.`);
  }
  if (SESSION_ONLY_EVENTS.has(event)) {
    return buildClientEnvelope(
      event as SessionOnlyEventName,
      payload as ClientPayloadByEvent[SessionOnlyEventName],
      { sessionToken },
    );
  }
  return buildClientEnvelope(
    event as RoomEventName,
    payload as ClientPayloadByEvent[RoomEventName],
    { sessionToken },
  );
}

export interface GameProviderProps {
  children: ReactNode;
  transport?: GameTransport;
}

export function GameProvider({ children, transport }: GameProviderProps) {
  const [fallbackTransport] = useState<GameTransport>(
    () => transport ?? createGameTransport(),
  );
  const activeTransport = transport ?? fallbackTransport;

  const [state, dispatch] = useReducer(gameReducer, initialGameState);
  const sessionTokenRef = useRef<string | null>(null);
  const pendingRegisterRef = useRef<{ username: string; password: string } | null>(
    null,
  );

  useEffect(() => {
    sessionTokenRef.current = state.session?.sessionToken ?? null;
  }, [state.session?.sessionToken]);

  useEffect(() => {
    const unsubscribeStatus = activeTransport.onStatusChange((status) => {
      dispatch({ type: 'CONNECTION_CHANGED', status });
    });

    const unsubscribeMessages = activeTransport.subscribe((envelope) => {
      if (envelope.event === 'auth.authenticated') {
        sessionTokenRef.current = envelope.payload.session_token;
        pendingRegisterRef.current = null;
      } else if (envelope.event === 'auth.logged_out') {
        sessionTokenRef.current = null;
        pendingRegisterRef.current = null;
      } else if (envelope.event === 'server.error') {
        if (envelope.payload.code === 'UNAUTHENTICATED') {
          sessionTokenRef.current = null;
          pendingRegisterRef.current = null;
        } else if (envelope.payload.related_event === 'auth.register') {
          pendingRegisterRef.current = null;
        }
      }

      dispatch({ type: 'SERVER_EVENT', envelope });

      if (
        envelope.event === 'auth.registered' &&
        pendingRegisterRef.current &&
        pendingRegisterRef.current.username.toLowerCase() ===
          envelope.payload.username.toLowerCase()
      ) {
        const credentials = pendingRegisterRef.current;
        pendingRegisterRef.current = null;
        activeTransport.send(buildClientEnvelope('auth.login', credentials));
      }

      if (envelope.event === 'time.sync_request' && sessionTokenRef.current) {
        activeTransport.send(
          buildClientEnvelope(
            'time.sync_client_time',
            {
              sync_id: envelope.payload.sync_id,
              client_time_ms: Date.now(),
            },
            { sessionToken: sessionTokenRef.current },
          ),
        );
      }
    });

    activeTransport.connect();

    return () => {
      unsubscribeMessages();
      unsubscribeStatus();
      activeTransport.disconnect();
    };
  }, [activeTransport]);

  const sendEvent = useCallback(
    <K extends ClientEventName>(
      event: K,
      payload: ClientPayloadByEvent[K],
    ): void => {
      dispatch({ type: 'CLEAR_ERROR' });
      if (event === 'auth.register') {
        const registerPayload = payload as ClientPayloadByEvent['auth.register'];
        pendingRegisterRef.current = {
          username: registerPayload.username,
          password: registerPayload.password,
        };
      } else if (event === 'auth.login' || event === 'auth.logout') {
        pendingRegisterRef.current = null;
      }
      const envelope = createEnvelopeForState(
        event,
        payload,
        sessionTokenRef.current,
      );
      activeTransport.send(envelope);
    },
    [activeTransport],
  );

  const clearError = useCallback((): void => {
    dispatch({ type: 'CLEAR_ERROR' });
  }, []);

  const dismissMatch = useCallback((): void => {
    dispatch({ type: 'DISMISS_MATCH' });
  }, []);

  const value = useMemo<GameContextValue>(
    () => ({ state, sendEvent, clearError, dismissMatch }),
    [state, sendEvent, clearError, dismissMatch],
  );

  return <GameContext.Provider value={value}>{children}</GameContext.Provider>;
}

export function useGameStore(): GameContextValue {
  const ctx = useContext(GameContext);
  if (!ctx) {
    throw new Error('useGameStore debe usarse dentro de un GameProvider.');
  }
  return ctx;
}
