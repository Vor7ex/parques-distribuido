# Contrato de Eventos Cliente-Servidor: Sistema de Parqués Distribuido

**Feature**: `001-parques-distribuido` | **Version**: `1.1.0` | **Spec**: [../spec.md](../spec.md) | **Data Model**: [../data-model.md](../data-model.md) | **Modificaciones de Reglas y Contratos**: [../../../docs/cambios_reglas_y_contratos.md](../../../docs/cambios_reglas_y_contratos.md)

## 1. Convenciones de Transporte y Enrutamiento (`IE-02`, `Principio II`)

- **Transporte**: WebSocket (RFC 6455) sobre TCP/IP con frames de texto UTF-8 en formato JSON.
- **Desacoplamiento por Eventos**:
  - **Cliente (React) → Servidor (Python)**: Solo envía el mínimo payload requerido para autenticar o expresar la intención del usuario en la sala (`"global"`). Nunca envía tiradas de dados ni calcula resultados/capturas.
  - **Servidor (Python) → Cliente (React)**: Responde explícitamente clasificado por el campo `"delivery"`:
    - `"unicast"`: enviado exclusivamente al socket del cliente solicitante o afectado (sesión, errores, recomendaciones privadas, sincronización de reloj, estadísticas).
    - `"broadcast"`: enviado a todos los clientes humanos conectados dentro de la sala `"global"` (estado de sala, lanzamientos, movimientos del tablero, turnos, avisos de Bot, desconexiones y victoria).

### 1.1. Sobre Estándar de Mensajes (Envelope)

**Cliente → Servidor**:

```json
{
  "event": "match.move_token",
  "request_id": "req-104",
  "session_token": "tok_abc123",
  "room_id": "global",
  "payload": {
    "moves": [{ "token_id": 0, "to_node_id": "TRACK_09" }]
  }
}
```

*(Nota: `session_token` y `room_id` se omiten en `auth.register` y `auth.login`; `room_id` se omite en `stats.query` y `auth.logout`).*

**Servidor → Cliente**:

```json
{
  "event": "match.board_updated",
  "delivery": "broadcast",
  "timestamp_ms": 1795980000123,
  "room_id": "global",
  "request_id": "req-104",
  "payload": {}
}
```

*(Nota: `request_id` se incluye en respuestas originadas por una petición directa del cliente para facilitar correlación en pruebas y UI; en eventos iniciados por temporizador o Bot va como `null`).*

---

## 2. Eventos Entrantes: Frontend React → Backend Python

| Evento | Cuándo se emite | Payload mínimo requerido | Notas de validación en servidor |
|---|---|---|---|
| `auth.register` | Registro de cuenta (`RF-01`) | `{ "username": "ana", "password": "***" }` | `username` único insensible a mayúsculas (`3..24` chars), contraseña de `6..128` chars. |
| `auth.login` | Inicio de sesión (`RF-01`) | `{ "username": "ana", "password": "***" }` | Verifica hash PBKDF2-SHA256 con salt; emite `session_token`. |
| `auth.logout` | Cierre explícito de sesión | `{}` (con `session_token`) | Revoca sesión; si estaba en sala aplica salida/desconexión limpia. |
| `room.join` | Entrar a la sala única (`RF-02`) | `{}` (con `session_token`, `room_id: "global"`) | Rechaza si `status != WAITING` (`ROOM_LOCKED`) o ya hay 4 (`ROOM_FULL`). |
| `room.leave` | Salir de sala en espera | `{}` (con `session_token`, `room_id: "global"`) | Solo en `WAITING`; si era anfitrión reasigna `host_user_id`. |
| `room.select_color` | Elegir color de ficha (`RF-02`) | `{ "color": "RED" \| "YELLOW" \| "BLUE" \| "GREEN" }` | Color libre en `WAITING`. |
| `room.add_bot` | Agregar Bot (`RF-12`) | `{ "color": "YELLOW" }` *(opcional: autoasigna libre si se omite)* | Solo `host_user_id` en `WAITING` con `< 4` participantes. |
| `room.remove_bot` | Retirar Bot (`RF-12`) | `{ "participant_id": "bot_1" }` | Solo `host_user_id` en `WAITING`. |
| `room.start_match` | Iniciar partida (`RF-02`) | `{}` (con `session_token`, `room_id: "global"`) | Solo `host_user_id`, entre 2 y 4 participantes, todos con color asignado. |
| `time.sync_client_time` | Respuesta a Berkeley (`RF-03`) | `{ "sync_id": "s1", "client_time_ms": 1795980000050 }` | Calcula offset frente al servidor. |
| `match.roll_initial` | Tirada inicial de 2 dados y desempates (`RF-04`) | `{}` | Solo en `INITIAL_ROLL` por participantes pendientes o empatados. |
| `match.roll_dice` | Lanzar dados en turno (`RF-05`/`RF-06`) | `{}` | Solo jugador con semáforo activo en `turn_phase == WAIT_ROLL` (si tiene 4 fichas en cárcel y saca pares, salen las 4 automáticamente). |
| `match.move_token` | Mover 1 ficha (suma o 1 dado único válido) o 2 fichas (dividido) (`RF-06`) | `{ "moves": [{ "token_id": 0, "to_node_id": "TRACK_09" }] }` | Solo jugador activo en `WAIT_ACTION`; 1 o 2 movimientos validados contra `pending_dice` y grafo (1 dado parcial solo si no hay jugada de ambos dados). |
| `match.jail_choice` | Elegir salida de cárcel con pares (`RF-05`) | `{ "choice": "EXIT_ALL" \| "EXIT_ONE_AND_MOVE", "move": { "token_id": 2, "to_node_id": "TRACK_19" } }` | Solo jugador activo cuando sacó pares con 1–3 fichas en cárcel (`EXIT_ALL` permitido para `1..3`; `EXIT_ONE_AND_MOVE` permitido únicamente para `1..2` con `move` obligatorio). |
| `match.crown_token` | Elegir ficha a coronar tras 3 pares (`RF-07`) | `{ "token_id": 1 }` | Solo jugador activo en `WAIT_CROWN_CHOICE` con ficha no finalizada. |
| `stats.query` | Consultar historial, leaderboard y probabilidad (`RF-13`) | `{ "target_username": "ana" }` *(si se omite, consulta al propio usuario)* | Requiere `session_token` válido. |

---

## 3. Eventos Salientes: Backend Python → Frontend React

### 3.1. Eventos `unicast` (Privados a un cliente)

| Evento | Disparador | Payload |
|---|---|---|
| `auth.registered` | Registro exitoso (`RF-01`) | `{ "user_id": "uuid", "username": "ana" }` |
| `auth.authenticated` | Login válido (`RF-01`) | `{ "session_token": "tok_...", "user_id": "uuid", "username": "ana" }` |
| `auth.logged_out` | Logout exitoso | `{ "username": "ana" }` |
| `time.sync_request` | Inicio de fase `SYNCING` (`RF-03`) | `{ "sync_id": "s1", "server_t0_ms": 1795980000000 }` |
| `time.sync_adjustment` | Cálculo Berkeley completado (`RF-03`) | `{ "sync_id": "s1", "offset_ms": -12, "synced_epoch_ms": 1795980000040, "rtt_ms": 18 }` |
| `match.move_recommendation` | Tras `match.dice_rolled` si es turno de humano con jugadas legales (`RF-11`). `dice` contiene 2 dados `[d1, d2]` o 1 dado `[d]` en recta final. | `{ "recommendation_id": "rec-1", "dice": [4, 2], "action_kind": "MOVE_SUM" \| "MOVE_SPLIT" \| "MOVE_SINGLE" \| "JAIL_EXIT_ALL" \| "JAIL_EXIT_ONE_AND_MOVE" \| "CROWN", "suggested_moves": [{ "token_id": 0, "from_node_id": "TRACK_03", "to_node_id": "TRACK_09", "steps": 6 }], "justification": "Captura la ficha rival en TRACK_09 y avanza 6 casillas." }` |
| `stats.response` | Respuesta a `stats.query` (`RF-13`; máx. 10 en historial y Top 10 en leaderboard) | `{ "personal_history": [{ "match_id": "m1", "ended_at_ms": 1795979000000, "color": "RED", "outcome": "WON", "winner_name": "ana", "tokens_in_meta": 4 }], "leaderboard": [{ "username": "ana", "matches_won": 5, "matches_played": 7, "win_rate_pct": 71.43 }], "target_probability": { "username": "ana", "matches_played": 7, "matches_won": 5, "win_probability_pct": 71.43, "has_history": true } }` |
| `server.error` | Error de validación, turno o permiso | `{ "code": "NOT_YOUR_TURN", "message": "No es tu turno en este momento.", "related_event": "match.roll_dice" }` |

#### Códigos estándar de `server.error.code`

`INVALID_PAYLOAD`, `UNAUTHENTICATED`, `INVALID_CREDENTIALS`, `USERNAME_TAKEN`, `USER_NOT_FOUND`, `ROOM_LOCKED`, `ROOM_FULL`, `ALREADY_IN_ROOM`, `COLOR_TAKEN`, `FORBIDDEN_NOT_HOST`, `NOT_ENOUGH_PLAYERS`, `COLOR_REQUIRED`, `NOT_YOUR_TURN`, `INVALID_PHASE`, `ILLEGAL_MOVE`.

### 3.2. Eventos `broadcast` (Compartidos a toda la sala `"global"`)

| Evento | Disparador | Payload |
|---|---|---|
| `room.state_updated` | Cambio en sala (`join`, `leave`, `select_color`, `add_bot`, `remove_bot`, liberación tras fin) | `{ "status": "WAITING" \| "SYNCING" \| "INITIAL_ROLL" \| "IN_PROGRESS" \| "FINISHED", "locked": false, "host_user_id": "uuid", "participants": [{ "participant_id": "uuid", "display_name": "ana", "is_bot": false, "color": "RED", "connection_status": "CONNECTED" }] }` |
| `match.started` | Fin de `SYNCING` → inicio de `INITIAL_ROLL` | `{ "match_id": "m2", "started_at_ms": 1795980000100, "phase": "INITIAL_ROLL", "turn_order": ["p1", "bot_1"], "tokens_snapshot": [{ "participant_id": "p1", "token_id": 0, "color": "RED", "node_id": "JAIL_RED", "steps_from_salida": -1 }] }` |
| `match.initial_roll_result` | Cada tirada inicial de `INITIAL_ROLL` (`RF-04`) | `{ "participant_id": "p1", "display_name": "ana", "dice": [5, 4], "total": 9, "tie_break_round": 0, "pending_participants": ["bot_1"], "winner_participant_id": null }` |
| `match.turn_changed` | Cambio de turno, inicio tras `INITIAL_ROLL`, retención por pares / tras coronar por 3 pares, sin jugadas o timeout 60s (`FR-004`, `RF-07`) | `{ "active_participant_id": "p1", "active_color": "RED", "turn_phase": "WAIT_ROLL" \| "WAIT_ACTION" \| "WAIT_CROWN_CHOICE", "turn_deadline_ms": 1795980060200, "jail_attempts_left": 3, "consecutive_pairs": 0, "reason": "INITIAL_WINNER" \| "NORMAL" \| "PAIRS_RETAIN" \| "NO_LEGAL_MOVES" \| "TIMEOUT" \| "DISCONNECT", "notice_text": "Turno de ana (Rojo)." }` |
| `match.dice_rolled` | Lanzamiento válido de dados en turno (`RF-05`, `RF-06`). `dice` entrega `[d1, d2]` (2 dados) o `[d]` (1 dado cuando la última ficha está en recta final `<= 6` casillas de meta y las otras 3 en `META`). | `{ "participant_id": "p1", "is_bot": false, "dice": [3, 3], "is_pair": true, "consecutive_pairs": 1, "jail_attempts_left": 2, "has_legal_moves": true, "turn_phase": "WAIT_ACTION" \| "WAIT_CROWN_CHOICE", "notice_text": "ana sacó pares (3-3)." }` |
| `match.board_updated` | Movimiento, salida de cárcel o coronación ejecutada por humano o Bot (`RF-05`–`RF-08`). En salidas de cárcel (`JAIL_EXIT_ALL` o `JAIL_EXIT_ONE_AND_MOVE`), el dueño captura automáticamente a todas las fichas rivales en su casilla de Salida. | `{ "actor_participant_id": "p1", "is_bot": false, "action_kind": "JAIL_EXIT_ALL" \| "JAIL_EXIT_ONE_AND_MOVE" \| "MOVE_SUM" \| "MOVE_SPLIT" \| "MOVE_SINGLE" \| "CROWN", "moved_tokens": [{ "participant_id": "p1", "token_id": 0, "color": "RED", "from_node_id": "JAIL_RED", "to_node_id": "TRACK_00", "steps_from_salida": 0 }], "captures": [{ "victim_participant_id": "p2", "victim_token_id": 1, "victim_color": "YELLOW", "sent_from_node_id": "TRACK_09", "sent_to_node_id": "JAIL_YELLOW" }], "tokens_snapshot": [...], "notice_text": "ana movió ficha #1 a TRACK_09." }` |
| `match.player_disconnected` | Desconexión definitiva en partida activa (`RF-09`) | `{ "disconnected_participant_id": "p2", "display_name": "carlos", "removed_tokens": [{ "token_id": 0, "from_node_id": "TRACK_21" }], "new_host_user_id": "p1", "remaining_active_count": 2, "notice_text": "carlos se desconectó; sus fichas fueron retiradas." }` |
| `match.finished` | Victoria normal o por defecto (`RF-09`, `RF-10`) | `{ "match_id": "m2", "winner_participant_id": "p1", "winner_name": "ana", "winner_color": "RED", "finish_reason": "FOUR_TOKENS_META" \| "DEFAULT_DISCONNECT", "summary": [{ "participant_id": "p1", "display_name": "ana", "color": "RED", "is_bot": false, "tokens_in_meta": 4, "captures_made": 2, "final_status": "WON" }], "room_unlocked": true }` |

---

## 4. Guía para Desarrollo Paralelo Frontend / Backend

1. **Equipo Frontend (React)**:
   - Implementa la capa `WebSocketClient` tipada contra [events.schema.json](events.schema.json) y un servidor mock local (`mockServer.ts`) que reproduzca secuencias `unicast`/`broadcast` de este documento.
   - Conmutación por configuración: usa `mockServer.ts` cuando `VITE_USE_MOCK=true` (o sin `VITE_WS_URL`) y `wsClient.ts` real cuando `VITE_WS_URL` apunta al servidor Python (`ws://...`).
   - Mapea los 101 `node_id` del tablero (`TRACK_00`..`TRACK_67`, `HOME_<COLOR>_0`..`6`, `JAIL_<COLOR>`, `META`) directamente a coordenadas SVG.
2. **Equipo Backend (Python)**:
   - Valida todo frame entrante contra las reglas del grafo y el esquema en [events.schema.json](events.schema.json), emitiendo siempre el campo `"delivery"` correcto (`"unicast"` vs `"broadcast"`).
3. **Regla de Cambio**: Ningún campo o nombre de evento se modifica sin actualizar primero este archivo y [events.schema.json](events.schema.json).
