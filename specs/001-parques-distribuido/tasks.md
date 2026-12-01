---

description: "Task list for Sistema de Parqués Distribuido separated by Backend (Python) and Frontend (React) layers"
---

# Tasks: Sistema de Parqués Distribuido

**Input**: Design documents from `/specs/001-parques-distribuido/`

**Prerequisites**: [plan.md](plan.md) (required), [spec.md](spec.md) (required), [research.md](research.md), [data-model.md](data-model.md), [contracts/events-protocol.md](contracts/events-protocol.md), [contracts/events.schema.json](contracts/events.schema.json), [quickstart.md](quickstart.md)

**Tests**: Se incluyen tareas de pruebas automatizadas en `backend/tests/` y `frontend/tests/` porque las puertas de calidad de [constitution.md](../../.specify/memory/constitution.md) exigen verificación reproducible de grafo, reglas, concurrencia, sincronización y contratos.

**Organization**: Las tareas están agrupadas por Historia de Usuario (`US1`–`US5`) para mantener trazabilidad funcional, y **dentro de cada fase están separadas en dos carriles independientes (`Capa Backend` en Python y `Capa Frontend` en React + TypeScript)** para que ambos desarrolladores trabajen de punta a punta sin bloqueos mutuos durante las Fases 1–7 (validando contra `contracts/events.schema.json` y `mockServer.ts`) y realicen **un único empalme final en la Fase 8**.

## Format: `[ID] [P?] [Story?] Description`

- **[P]**: Ejecutable en paralelo (archivos distintos, sin dependencia de tareas incompletas)
- **[Story]**: Historia de usuario asociada (`US1`–`US5`)
- **Capa explícita**: Cada tarea indica al inicio de su descripción `Backend:` o `Frontend:` (o `Docs:`/`E2E:` en cierre transversal) y su ruta exacta de archivo.

## Path Conventions

- **Backend**: `backend/src/`, `backend/tests/`
- **Frontend**: `frontend/src/`, `frontend/tests/`
- **Documentación transversal**: `docs/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Inicializar los dos proyectos hermanos (`backend/` y `frontend/`) y la estructura de documentación exigida por la constitución.

### Capa Backend (Desarrollador Backend — Python)

- [X] T001 Backend: Crear estructura de paquetes `backend/src/` (`network/`, `domain/`, `sync/`, `ai/`, `repositories/`, `services/`) y `backend/tests/` (`unit/`, `integration/`, `contract/`) con archivo inicial en `backend/src/__init__.py`
- [X] T002 [P] Backend: Crear archivos de dependencias y configuración base (`host`, `port`, ruta SQLite y timeout 60s) en `backend/requirements.txt`, `backend/requirements-dev.txt` y `backend/src/config.py`

### Capa Frontend (Desarrollador Frontend — React + TypeScript)

- [X] T003 [P] Frontend: Inicializar proyecto React 19 + TypeScript + Vite + Vitest en `frontend/package.json`, `frontend/tsconfig.json`, `frontend/vite.config.ts` y `frontend/index.html`
- [X] T004 [P] Frontend: Crear punto de entrada raíz y hoja de estilos base en `frontend/src/main.tsx`, `frontend/src/App.tsx` y `frontend/src/styles/app.css`

### Documentación Transversal

- [ ] T005 [P] Docs: Inicializar estructura base de diagramas (`Nota 3`) y registro de asistencia IA (`Nota 4`, `2.4`) en `docs/architecture.md` y `docs/ai-traceability.md`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Infraestructura bloqueante común (contratos, transporte WebSocket/TCP por hilos, entidades, repositorio desacoplado y store React + mock local) antes de implementar las historias `US1`–`US5`.

**⚠️ CRITICAL**: Completar esta fase habilita el trabajo 100% paralelo de Backend y Frontend en `US1`–`US5`.

### Capa Backend (Desarrollador Backend — Python)

- [X] T006 Backend: Definir enumeraciones `PlayerColor`, `RoomStatus`, `TurnPhase`, `NodeType` y `ErrorCode` en `backend/src/domain/enums.py`, y crear la excepción base `DomainError(code: ErrorCode, message: str)` en `backend/src/domain/exceptions.py`
- [X] T007 Backend: Implementar modelos base en `backend/src/domain/entities.py` aplicando tipos y restricciones de `data-model.md` (`PlayerAccount.user_id`, `PlayerAccount.username`, `PlayerAccount.password_hash`, `PlayerAccount.password_salt`, `PlayerAccount.matches_played`, `PlayerAccount.matches_won`, `PlayerAccount.created_at_ms`, `ClientSession.session_token`, `ClientSession.user_id`, `ClientSession.username`, `ClientSession.socket_id`, `ClientSession.clock_offset_ms`, `ClientSession.last_seen_ms`, `GameRoom.room_id`, `GameRoom.status`, `GameRoom.host_user_id`, `GameRoom.participants`, `GameRoom.turn_order`, `GameRoom.active_turn_index`, `GameRoom.turn_phase`, `GameRoom.turn_deadline_ms`, `GameRoom.initial_rolls`, `GameRoom.pending_dice`, `GameRoom.consecutive_pairs`, `GameRoom.jail_attempts_left`, `GameRoom.synced_epoch_offset_ms`, `GameRoom.match_id`, `GameRoom.started_at_ms`, `Participant.participant_id`, `Participant.display_name`, `Participant.is_bot`, `Participant.color`, `Participant.connection_status`, `Participant.tokens`, `Token.token_id`, `Token.owner_color`, `Token.node_id`, `Token.steps_from_salida`, `Token.is_finished`, `MoveRecommendation.recommendation_id`, `MoveRecommendation.participant_id`, `MoveRecommendation.dice`, `MoveRecommendation.action_kind`, `MoveRecommendation.moves`, `MoveRecommendation.justification`, `MoveRecommendation.score`, `MatchRecord.match_id`, `MatchRecord.started_at_ms`, `MatchRecord.ended_at_ms`, `MatchRecord.winner_user_id`, `MatchRecord.winner_name`, `MatchRecord.winner_color`, `MatchRecord.finish_reason`, `MatchParticipantRecord.match_id`, `MatchParticipantRecord.user_id`, `MatchParticipantRecord.display_name`, `MatchParticipantRecord.color`, `MatchParticipantRecord.is_bot`, `MatchParticipantRecord.tokens_in_meta`, `MatchParticipantRecord.captures_made`, `MatchParticipantRecord.final_status`)
- [X] T008 [P] Backend: Definir interfaces abstractas `UserRepository` y `MatchRepository` (`RD-01`) en `backend/src/repositories/base.py`
- [X] T009 [P] Backend: Implementar repositorios en memoria y SQLite en `backend/src/repositories/memory_repo.py` y `backend/src/repositories/sqlite_repo.py` traduciendo errores técnicos de SQLite/BD (p. ej. `sqlite3.IntegrityError`, `sqlite3.OperationalError`) a `DomainError` y preservando restricciones de `data-model.md` (`PlayerAccount.user_id`, `PlayerAccount.username`, `PlayerAccount.password_hash`, `PlayerAccount.password_salt`, `PlayerAccount.matches_played`, `PlayerAccount.matches_won`, `PlayerAccount.created_at_ms`, `MatchRecord.match_id`, `MatchRecord.started_at_ms`, `MatchRecord.ended_at_ms`, `MatchRecord.winner_user_id`, `MatchRecord.winner_name`, `MatchRecord.winner_color`, `MatchRecord.finish_reason`, `MatchParticipantRecord.match_id`, `MatchParticipantRecord.user_id`, `MatchParticipantRecord.display_name`, `MatchParticipantRecord.color`, `MatchParticipantRecord.is_bot`, `MatchParticipantRecord.tokens_in_meta`, `MatchParticipantRecord.captures_made`, `MatchParticipantRecord.final_status`)
- [X] T010 [P] Backend: Implementar handshake WebSocket RFC 6455 y lectura/escritura de tramas JSON sobre `socket` TCP en `backend/src/network/websocket_framing.py`
- [X] T011 Backend: Implementar hilo trabajador por cliente (`threading.Thread`) con limpieza segura `try/except/finally` y registro de sockets activos en `backend/src/network/client_thread.py`
- [X] T012 Backend: Implementar validación de sobres entrantes contra `contracts/events.schema.json`, enrutamiento `unicast`/`broadcast` y Global Exception Handler (interceptor centralizado `try/except` que captura `DomainError`, errores de esquema y `Exception` no controladas sanitizando stacktraces en logs del servidor para responder siempre `server.error` por `unicast` con su `request_id` sin cerrar la conexión WebSocket) en `backend/src/network/dispatcher.py` y bucle `accept()` CLI en `backend/src/server.py`
- [X] T013 [P] Backend: Escribir pruebas de contrato contra `contracts/events.schema.json` y pruebas de transporte `unicast`/`broadcast` y del Global Exception Handler (captura de `DomainError`, errores de esquema y `Exception` no controladas devolviendo `server.error` por `unicast` con `request_id`, mensaje sanitizado y conexión WebSocket abierta) en `backend/tests/contract/test_event_schemas.py` y `backend/tests/integration/test_websocket_unicast_broadcast.py`

### Capa Frontend (Desarrollador Frontend — React + TypeScript)

- [X] T014 [P] Frontend: Crear tipos estrictos TypeScript para los 16 eventos entrantes y 16 eventos salientes (`unicast` / `broadcast`) de `contracts/events.schema.json` en `frontend/src/contracts/events.ts`
- [X] T015 [P] Frontend: Implementar cliente WebSocket nativo con emisión de payload mínimo y selección automática por `VITE_WS_URL` en `frontend/src/services/wsClient.ts`
- [X] T016 [P] Frontend: Implementar simulador local de servidor orientado a eventos (`unicast` / `broadcast`) activado cuando `VITE_USE_MOCK=true` o sin `VITE_WS_URL` en `frontend/src/services/mockServer.ts`
- [X] T017 Frontend: Implementar contexto y reductor central de estado (`session`, `room`, `board`, `errors`, `notices`, `clockOffsetMs`) en `frontend/src/state/gameStore.tsx`
- [X] T018 [P] Frontend: Escribir pruebas unitarias de conformidad de eventos y estado base del store en `frontend/tests/contractEvents.test.ts` y `frontend/tests/gameStore.test.ts`

**Checkpoint**: Transporte WebSocket/TCP, repositorios, tipos compartidos, `wsClient` y `mockServer` operativos. Backend y Frontend pueden avanzar en paralelo sobre cada historia.

---

## Phase 3: User Story 1 - Registro, Autenticación y Gestión de Sala de Parqués (Priority: P1) 🎯 MVP

**Goal**: Permitir registro e inicio de sesión seguro (`RF-01`, `RNF-01`), acceso a la sala única global con rol de anfitrión reasignable, selección de color único entre 2 y 4 participantes y bloqueo de nuevos ingresos cuando inicia la partida (`RF-02`).

**Independent Test**: Registrar 2+ usuarios, verificar rechazo `unicast` de contraseñas erróneas o colores ocupados, comprobar visualización compartida `broadcast` de participantes y validar rechazo `ROOM_LOCKED` al iniciar.

### Capa Backend (Desarrollador Backend — Python)

- [X] T019 [P] [US1] Backend: Crear pruebas unitarias de registro, hashing con salt, autenticación, sala única global, reasignación de anfitrión y bloqueo de sala en `backend/tests/unit/test_auth_stats.py`
- [X] T020 [US1] Backend: Implementar registro, login (`pbkdf2_hmac` SHA-256 + salt aleatorio) y gestión de sesiones en `backend/src/services/auth_service.py` aplicando `data-model.md` (`PlayerAccount.user_id`, `PlayerAccount.username`, `PlayerAccount.password_hash`, `PlayerAccount.password_salt`, `PlayerAccount.created_at_ms`, `ClientSession.session_token`, `ClientSession.user_id`, `ClientSession.username`, `ClientSession.socket_id`, `ClientSession.last_seen_ms`)
- [X] T021 [US1] Backend: Implementar gestión de sala única `"global"`, rol de anfitrión reasignable, selección de color único y bloqueo al iniciar en `backend/src/services/room_service.py` aplicando `data-model.md` (`GameRoom.room_id`, `GameRoom.status`, `GameRoom.host_user_id`, `GameRoom.participants`, `Participant.participant_id`, `Participant.display_name`, `Participant.is_bot`, `Participant.color`, `Participant.connection_status`)
- [X] T022 [US1] Backend: Enlazar eventos `auth.register`, `auth.login`, `auth.logout`, `room.join`, `room.leave` y `room.select_color` con respuestas `unicast` y `room.state_updated` (`broadcast`) en `backend/src/network/dispatcher.py`

### Capa Frontend (Desarrollador Frontend — React + TypeScript)

- [X] T023 [P] [US1] Frontend: Construir componente de registro e inicio de sesión con manejo de errores `unicast` en `frontend/src/components/AuthPanel.tsx`
- [X] T024 [P] [US1] Frontend: Construir sala de espera única con listado en tiempo real de participantes, insignia de anfitrión, selector de color único y botón "Iniciar partida" en `frontend/src/components/LobbyPanel.tsx`
- [X] T025 [US1] Frontend: Conectar `AuthPanel` y `LobbyPanel` en `frontend/src/state/gameStore.tsx` y `frontend/src/App.tsx`

**Checkpoint**: User Story 1 (MVP de acceso y sala) funcional y verificable de forma independiente.

---

## Phase 4: User Story 2 - Partida Centralizada por Turnos, Reglas de Parqués y Victoria (Priority: P1)

**Goal**: Sincronizar relojes con Algoritmo de Berkeley (`RF-03`), determinar primer turno hacia la derecha, aplicar semaforización y timeout de 60s (`RF-04`), modelar el grafo dirigido de 101 nodos (`68 + 28 + 4 + 1`) y ejecutar deterministamente las reglas de cárcel, dados, capturas solo en destino final, 3 pares y victoria (`RF-05`–`RF-08`, `RF-10`).

**Independent Test**: Completar una partida de 2 a 4 jugadores humanos desde Berkeley y tirada inicial hasta llevar 4 fichas a `META`, validando turnos, 60s timeout, salidas de cárcel, capturas en destino final e inmunidades.

### Capa Backend (Desarrollador Backend — Python)

- [X] T026 [P] [US2] Backend: Crear pruebas unitarias del grafo dirigido de 101 nodos (`68` externos, `28` pasillos, `4` cárceles, `1` `META`), bifurcaciones por color y conteo exacto de `71` pasos en `backend/tests/unit/test_board_graph.py`
- [X] T027 [P] [US2] Backend: Crear pruebas unitarias del motor de reglas (tirada inicial 2 dados y empates, cárcel 4/3/1-2 fichas con `EXIT_ALL` único en 3, suma/división/dado único parcial, captura solo destino final, zonas inmunes, 3 pares y meta) en `backend/tests/unit/test_rules_engine.py`
- [X] T028 [P] [US2] Backend: Crear pruebas de integración para sincronización temporal Berkeley y expiración de turno a los 60s sin jugada automática en `backend/tests/integration/test_berkeley_sync.py`
- [X] T029 [US2] Backend: Implementar grafo dirigido de 101 nodos y listas de adyacencia por color en `backend/src/domain/board_graph.py` aplicando `data-model.md` (`Token.token_id`, `Token.owner_color`, `Token.node_id`, `Token.steps_from_salida`, `Token.is_finished`)
- [X] T030 [US2] Backend: Implementar `TurnSemaphore` (`threading.Semaphore(1)` + `RLock` corto) y `TurnTimer` de 60s con paso automático sin movimientos en `backend/src/domain/turn_semaphore.py` aplicando `data-model.md` (`GameRoom.turn_order`, `GameRoom.active_turn_index`, `GameRoom.turn_phase`, `GameRoom.turn_deadline_ms`)
- [X] T031 [US2] Backend: Implementar coordinador de sincronización temporal Algoritmo de Berkeley (`time.sync_request`, `time.sync_client_time`, `time.sync_adjustment`) en `backend/src/sync/berkeley.py` aplicando `data-model.md` (`ClientSession.clock_offset_ms`, `GameRoom.synced_epoch_offset_ms`, `GameRoom.started_at_ms`)
- [X] T032 [US2] Backend: Implementar motor de reglas del Parqués con RNG centralizado (`secrets.SystemRandom`) en `backend/src/domain/rules_engine.py` aplicando `data-model.md` (`GameRoom.initial_rolls`, `GameRoom.pending_dice`, `GameRoom.consecutive_pairs`, `GameRoom.jail_attempts_left`, `Participant.tokens`, `Token.token_id`, `Token.owner_color`, `Token.node_id`, `Token.steps_from_salida`, `Token.is_finished`)
- [X] T033 [US2] Backend: Implementar orquestación de partida, persistencia al ganar y eventos `room.start_match`, `match.roll_initial`, `match.roll_dice`, `match.move_token`, `match.jail_choice` y `match.crown_token` en `backend/src/services/match_service.py` y `backend/src/network/dispatcher.py` (consumiendo `disp.current_session` bajo `requires_auth=True` y conectando el módulo en `create_server()` de `backend/src/server.py`) aplicando `data-model.md` (`GameRoom.match_id`, `MatchRecord.match_id`, `MatchRecord.started_at_ms`, `MatchRecord.ended_at_ms`, `MatchRecord.winner_user_id`, `MatchRecord.winner_name`, `MatchRecord.winner_color`, `MatchRecord.finish_reason`, `MatchParticipantRecord.match_id`, `MatchParticipantRecord.user_id`, `MatchParticipantRecord.display_name`, `MatchParticipantRecord.color`, `MatchParticipantRecord.is_bot`, `MatchParticipantRecord.tokens_in_meta`, `MatchParticipantRecord.captures_made`, `MatchParticipantRecord.final_status`)

### Capa Frontend (Desarrollador Frontend — React + TypeScript)

- [X] T034 [P] [US2] Frontend: Definir coordenadas SVG de los 101 `node_id` (`68` externas, `28` pasillos, `4` cárceles y `META` central) en `frontend/src/contracts/boardLayout.ts` y pruebas unitarias en `frontend/tests/boardLayout.test.ts`
- [X] T035 [US2] Frontend: Implementar tablero SVG interactivo de 4 colores con selección por clic y arrastre (*drag & drop*) de fichas hacia `to_node_id` en `frontend/src/components/BoardSvg.tsx`
- [X] T036 [P] [US2] Frontend: Implementar controles de tirada inicial, lanzamiento de dados, contador sincronizado de 60s, elección de salida de cárcel y selección de ficha para coronar por 3 pares en `frontend/src/components/DiceControls.tsx`
- [X] T037 [US2] Frontend: Integrar sincronización Berkeley (`time.sync_request` → `time.sync_client_time`), actualización `broadcast` de tablero/turnos y pantalla de victoria en `frontend/src/state/gameStore.tsx` y `frontend/src/App.tsx`

**Checkpoint**: Juego completo de Parqués distribuido de 2 a 4 jugadores humanos funcional de principio a fin.

---

## Phase 5: User Story 3 - Tolerancia a Desconexiones y Recuperación de Partida (Priority: P2)

**Goal**: Retirar fichas de jugadores que pierden conexión definitiva, liberar semáforo si tenían turno activo, continuar la rotación sin interbloqueo o declarar ganador por defecto si queda 1 activo (`RF-09`, `RNF-02`).

**Independent Test**: Desconectar abruptamente un jugador fuera de turno y otro con el turno activo en partidas de 2 y 3 jugadores, comprobando limpieza, avance de turno y victoria por defecto en `< 5s`.

### Capa Backend (Desarrollador Backend — Python)

- [X] T038 [P] [US3] Backend: Crear pruebas de integración de desconexión abrupta (fuera de turno, con turno activo y reducción a 1 jugador) verificando ausencia de deadlock en `backend/tests/integration/test_disconnect_concurrency.py`
- [X] T039 [US3] Backend: Implementar manejo de desconexión definitiva en sala y partida activa (retiro de fichas, liberación inmediata del semáforo/timer de turno, reasignación de anfitrión o victoria por defecto `DEFAULT_DISCONNECT`) en `backend/src/services/match_service.py` y `backend/src/network/client_thread.py` aplicando `data-model.md` (`Participant.connection_status`, `GameRoom.host_user_id`, `MatchRecord.finish_reason`, `MatchParticipantRecord.final_status`)

### Capa Frontend (Desarrollador Frontend — React + TypeScript)

- [X] T040 [US3] Frontend: Procesar evento `match.player_disconnected` (`broadcast`) y estado de cierre `DEFAULT_DISCONNECT` en `frontend/src/state/gameStore.tsx` y `frontend/src/components/TurnNoticesPanel.tsx`

**Checkpoint**: Tolerancia a fallos y recuperación sin deadlock verificada independientemente.

---

## Phase 6: User Story 4 - Asistencia de Jugada Recomendada y Participación de Bots (Priority: P2)

**Goal**: Entregar recomendación heurística privada (`unicast`) con justificación textual tras cada tirada humana (`RF-11`), e incorporar Bots autónomos controlados en servidor con avisos visibles sin chat libre (`RF-12`).

**Independent Test**: Iniciar partida humano + Bot, verificar recepción `unicast` de `match.move_recommendation` solo para el jugador activo y ejecución autónoma de turnos legales del Bot reflejados por `broadcast`.

### Capa Backend (Desarrollador Backend — Python)

- [X] T041 [P] [US4] Backend: Crear pruebas unitarias del recomendador heurístico (captura, entrada a seguro/pasillo, salida de cárcel, meta y justificación textual) y del Bot autónomo en `backend/tests/unit/test_recommender_bot.py`
- [X] T042 [US4] Backend: Implementar evaluador heurístico sobre el grafo y envío `unicast` de `match.move_recommendation` en `backend/src/ai/recommender.py` y `backend/src/services/match_service.py` aplicando `data-model.md` (`MoveRecommendation.recommendation_id`, `MoveRecommendation.participant_id`, `MoveRecommendation.dice`, `MoveRecommendation.action_kind`, `MoveRecommendation.moves`, `MoveRecommendation.justification`, `MoveRecommendation.score`)
- [X] T043 [US4] Backend: Implementar jugador Bot autónomo (`room.add_bot`, `room.remove_bot`, ejecución de turno con pausa breve y avisos de turno/jugada) en `backend/src/ai/bot_player.py`, `backend/src/services/room_service.py`, `backend/src/services/match_service.py` y `backend/src/network/dispatcher.py` (consumiendo `disp.current_session` bajo `requires_auth=True` y conectado en `create_server()` de `backend/src/server.py`) aplicando `data-model.md` (`Participant.is_bot`, `Participant.display_name`)

### Capa Frontend (Desarrollador Frontend — React + TypeScript)

- [X] T044 [P] [US4] Frontend: Construir panel privado de jugada recomendada y justificación textual (`match.move_recommendation`) en `frontend/src/components/RecommendationPanel.tsx`
- [X] T045 [P] [US4] Frontend: Construir panel de avisos visibles de turnos, capturas y acciones autónomas de Bots en `frontend/src/components/TurnNoticesPanel.tsx`
- [X] T046 [US4] Frontend: Agregar controles de anfitrión para añadir/quitar Bots en `frontend/src/components/LobbyPanel.tsx` e integrar `RecommendationPanel` y `TurnNoticesPanel` en `frontend/src/App.tsx`

**Checkpoint**: Recomendador justificado y Bots autónomos integrados sin romper partidas humanas previas.

---

## Phase 7: User Story 5 - Historial Personal, Clasificación Global y Probabilidad de Victoria (Priority: P3)

**Goal**: Permitir a usuarios autenticados consultar de forma privada (`unicast`) su historial de últimas partidas, la tabla global de ganadores y la probabilidad histórica de victoria de un jugador (`RF-13`).

**Independent Test**: Concluir al menos una partida y consultar `stats.query` → `stats.response` validando historial personal, leaderboard ordenado y probabilidad para jugador con y sin historial previo.

### Capa Backend (Desarrollador Backend — Python)

- [X] T047 [P] [US5] Backend: Ampliar pruebas unitarias para historial reciente (máx. 10), Top 10 leaderboard y cálculo de probabilidad (incluyendo jugador con 0 partidas) en `backend/tests/unit/test_auth_stats.py`
- [X] T048 [US5] Backend: Implementar servicio de estadísticas (`stats.query` → `stats.response` `unicast`, últimos 10 y Top 10) en `backend/src/services/stats_service.py`, conectarlo en `backend/src/network/dispatcher.py` (consumiendo `disp.current_session` bajo `requires_auth=True`) y en `create_server()` de `backend/src/server.py` aplicando `data-model.md` (`PlayerAccount.matches_played`, `PlayerAccount.matches_won`, `MatchRecord.winner_user_id`, `MatchRecord.winner_name`, `MatchRecord.ended_at_ms`, `MatchParticipantRecord.tokens_in_meta`, `MatchParticipantRecord.captures_made`)

### Capa Frontend (Desarrollador Frontend — React + TypeScript)

- [ ] T049 [US5] Frontend: Construir modal/vista de historial personal, leaderboard y buscador de probabilidad de victoria (`stats.query`) en `frontend/src/components/StatsModal.tsx` e integrarlo en `frontend/src/App.tsx`

**Checkpoint**: Todas las historias de usuario (`US1`–`US5`) completas y verificables de forma independiente.

---

## Phase 8: Empalme Único Frontend–Backend, Polish & Cross-Cutting Concerns

**Purpose**: **Única fase de empalme e integración real entre `frontend/` y `backend/`**, verificación de rendimiento (`<= 500 ms`), entregables académicos obligatorios (`Nota 3`, `Nota 4`) y validación E2E completa.

### Capa Backend (Desarrollador Backend — Python)

- [ ] T050 [P] Backend: Verificar mediante pruebas de integración latencia `<= 500 ms` (`RR-02`), concurrencia de 2–4 clientes (`RR-01`) y portabilidad de rutas/sockets (`RNF-03`) en `backend/tests/integration/test_websocket_unicast_broadcast.py`

### Capa Frontend (Desarrollador Frontend — React + TypeScript)

- [ ] T051 [P] Frontend: Completar todos los escenarios `US1`–`US5` en `frontend/src/services/mockServer.ts` y ampliar pruebas de store y accesibilidad en `frontend/tests/gameStore.test.ts`

### Empalme Único, Documentación Obligatoria e Integración E2E

- [ ] T052 E2E: Empalmar `frontend/src/services/wsClient.ts` con `backend/src/server.py` en modo real (desactivando `mockServer` vía `VITE_WS_URL`) y ajustar compatibilidad final de eventos `unicast`/`broadcast` en `frontend/src/state/gameStore.tsx` y `backend/src/network/dispatcher.py`
- [ ] T053 [P] Docs: Documentar diagramas finales de arquitectura distribuida y de clases sincronizados con el código (`Nota 3`) en `docs/architecture.md`
- [ ] T054 [P] Docs: Completar registro detallado de archivos, módulos y fragmentos asistidos por IA (`Nota 4`, sección `2.4`) en `docs/ai-traceability.md`
- [ ] T055 E2E: Ejecutar suite completa (`backend`: `pytest -v`, `frontend`: `npm test`) y validar en vivo los 6 escenarios de `specs/001-parques-distribuido/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)** y **Phase 2 (Foundational)**: Inicializan la base y el contrato común (`contracts/events.schema.json`). Una vez definidas `T006`–`T018` en cada capa, ambos desarrolladores avanzan **de forma totalmente independiente** en sus carriles hasta completar la Fase 7.
- **Phase 3 (US1, P1)** → **Phase 4 (US2, P1)** → **Phase 5 (US3, P2)** y **Phase 6 (US4, P2)** → **Phase 7 (US5, P3)**:
  - Dentro de cada carril (`Backend` con `pytest`, `Frontend` con `mockServer.ts` + `vitest`), cada desarrollador avanza en sus historias sin esperar al otro.
  - `US1` (Auth/Sala) precede internamente a `US2` (Tablero/Reglas); `US3` (Desconexiones) y `US4` (Recomendador/Bots) dependen de `US2`; `US5` (Estadísticas) depende de `US1` y `US2`.
- **Phase 8 (Empalme Único y Cierre)**: Es el **único punto de empalme obligatorio** (`T052` + `T055`) donde se conectan `frontend/` y `backend/` reales una vez completadas las Fases 1–7 en ambos carriles.

### División Paralela por Desarrollador (Carriles Independientes → Empalme Único)

| Fase | Carril Desarrollador Backend (Python + `pytest`) | Carril Desarrollador Frontend (React + `mockServer` + `vitest`) | ¿Requiere empalme en vivo? |
|---|---|---|---|
| **Phase 1: Setup** | `T001`–`T002` | `T003`–`T004` | No (solo contrato ya congelado) |
| **Phase 2: Foundational** | `T006`–`T013` | `T014`–`T018` | No (cada capa valida `events.schema.json`) |
| **Phase 3: US1 (Auth/Sala)** | `T019`–`T022` | `T023`–`T025` | No (Frontend usa `mockServer.ts`) |
| **Phase 4: US2 (Juego Core)** | `T026`–`T033` | `T034`–`T037` | No (Frontend usa `mockServer.ts`) |
| **Phase 5: US3 (Desconexiones)** | `T038`–`T039` | `T040` | No (Frontend usa `mockServer.ts`) |
| **Phase 6: US4 (Recomendador/Bot)** | `T041`–`T043` | `T044`–`T046` | No (Frontend usa `mockServer.ts`) |
| **Phase 7: US5 (Estadísticas)** | `T047`–`T048` | `T049` | No (Frontend usa `mockServer.ts`) |
| **Phase 8: Empalme Único & Cierre** | `T050` | `T051` | **Sí — Empalme único (`T052` + `T055`) y Docs (`T053`–`T054`)** |

---

## Parallel Example: Desarrollo Paralelo en Phase 4 (US2)

```bash
# Desarrollador Backend (Python) ejecuta pruebas + grafo + reglas en paralelo inicial:
Task: "T026 [P] [US2] Backend: Pruebas grafo 101 nodos en backend/tests/unit/test_board_graph.py"
Task: "T027 [P] [US2] Backend: Pruebas motor de reglas en backend/tests/unit/test_rules_engine.py"
Task: "T028 [P] [US2] Backend: Pruebas Berkeley y timeout 60s en backend/tests/integration/test_berkeley_sync.py"

# Al mismo tiempo, Desarrollador Frontend (React) construye tablero y controles usando mockServer:
Task: "T034 [P] [US2] Frontend: Mapa SVG 101 node_id en frontend/src/contracts/boardLayout.ts"
Task: "T036 [P] [US2] Frontend: Controles dados y contador 60s en frontend/src/components/DiceControls.tsx"
```

---

## Implementation Strategy

### Carriles Independientes + Empalme Único (2 Desarrolladores)

1. **Contrato congelado desde el inicio**: Ambos desarrolladores respetan estrictamente [contracts/events-protocol.md](contracts/events-protocol.md), [contracts/events.schema.json](contracts/events.schema.json) y [data-model.md](data-model.md).
2. **Carril Backend continuo (`T001`–`T002`, `T006`–`T013`, `T019`–`T022`, `T026`–`T033`, `T038`–`T039`, `T041`–`T043`, `T047`–`T048`, `T050`)**: Implementa y prueba toda la lógica, WebSocket/TCP, grafo y BD con `pytest`.
3. **Carril Frontend continuo (`T003`–`T004`, `T014`–`T018`, `T023`–`T025`, `T034`–`T037`, `T040`, `T044`–`T046`, `T049`, `T051`)**: Implementa y prueba toda la UI React + tablero SVG contra `mockServer.ts` y `vitest`.
4. **Único Empalme en Phase 8 (`T052`–`T055`)**: Se conectan `wsClient.ts` y `server.py` en vivo una sola vez, se documentan `docs/architecture.md` y `docs/ai-traceability.md`, y se validan los 6 escenarios E2E de `quickstart.md`.
