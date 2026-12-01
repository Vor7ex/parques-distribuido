# Data Model & Directed Graph Specification: Sistema de Parqués Distribuido

**Feature**: `001-parques-distribuido` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

## 1. Modelo del Tablero: Grafo Dirigido con Listas de Adyacencia (`FR-008`)

El tablero autoritativo reside exclusivamente en el servidor Python como un **grafo dirigido** $G = (V, E)$ de **101 nodos** y listas de adyacencia etiquetadas por color. El orden de cuadrantes, recorrido de fichas y rotación de turnos hacia la derecha sigue exactamente la secuencia:

$$\text{RED } (0) \rightarrow \text{YELLOW } (1) \rightarrow \text{BLUE } (2) \rightarrow \text{GREEN } (3) \rightarrow \text{RED } (0)$$

### 1.1. Conjunto de Nodos ($|V| = 101$)

| Rango / ID | Cantidad | `node_type` | `is_safe` | `owner_color` | Descripción |
|---|---:|---|---|---|---|
| `TRACK_00` .. `TRACK_67` | 68 | `SALIDA` / `SEGURO` / `ORDINARY` | Ver tabla abajo | `None` (o color de `SALIDA`) | Anillo externo común (4 cuadrantes × 17 casillas) |
| `HOME_RED_0` .. `HOME_RED_6` | 7 | `HOME_LANE` | `True` | `RED` | Pasillo de llegada rojo |
| `HOME_YELLOW_0` .. `HOME_YELLOW_6` | 7 | `HOME_LANE` | `True` | `YELLOW` | Pasillo de llegada amarillo |
| `HOME_BLUE_0` .. `HOME_BLUE_6` | 7 | `HOME_LANE` | `True` | `BLUE` | Pasillo de llegada azul |
| `HOME_GREEN_0` .. `HOME_GREEN_6` | 7 | `HOME_LANE` | `True` | `GREEN` | Pasillo de llegada verde |
| `JAIL_RED`, `JAIL_YELLOW`, `JAIL_BLUE`, `JAIL_GREEN` | 4 | `JAIL` | `True` | Color propio | Cárcel inicial de 4 fichas por color |
| `META` | 1 | `META` | `True` | `None` (compartido) | Nodo central sumidero común de llegada |

#### Detalle exacto de los 4 cuadrantes del anillo externo (`TRACK_00`..`TRACK_67`)

Para cada cuadrante $q \in \{0:\text{RED}, 1:\text{YELLOW}, 2:\text{BLUE}, 3:\text{GREEN}\}$ con índice $i = 17q + k$ ($k \in [0..16]$):

| Offset $k$ | `node_type` | `is_safe` | Mapeo exacto por color |
|---:|---|---|---|
| `0` | `SALIDA` | `True` | `TRACK_00` (Red), `TRACK_17` (Yellow), `TRACK_34` (Blue), `TRACK_51` (Green) |
| `1..6` | `ORDINARY` | `False` | 6 casillas blancas curvas entre `SALIDA` de $q$ y `SEGURO` lateral de $(q+1)\bmod 4$ |
| `7` | `SEGURO` | `True` | `TRACK_07` (brazo Yellow), `TRACK_24` (brazo Blue), `TRACK_41` (brazo Green), `TRACK_58` (brazo Red) |
| `8..11` | `ORDINARY` | `False` | 4 casillas blancas rectas entre `SEGURO` lateral y punta del brazo $(q+1)\bmod 4$ |
| `12` | `SEGURO` | `True` | `TRACK_12` (punta Yellow), `TRACK_29` (punta Blue), `TRACK_46` (punta Green), `TRACK_63` (punta Red) |
| `13..16` | `ORDINARY` | `False` | 4 casillas blancas rectas entre punta del brazo $(q+1)\bmod 4$ y `SALIDA` de $(q+1)\bmod 4$ |

Totales verificados:
- **Anillo externo**: `4` Salidas + `8` Seguros + `56` Ordinarias = **`68` casillas**.
- **Pasillos**: $4 \times 7 = \mathbf{28\text{ casillas}}$.
- **Casillas de recorrido**: $68 + 28 = \mathbf{96\text{ casillas}}$.
- **Nodos extremos**: `4` cárceles + `1` nodo central `META`.

### 1.2. Listas de Adyacencia ($E$) y Regla Determinista de Avance

Cada arista dirigida tiene forma `BoardEdge(target_node_id, allowed_colors, edge_kind)`:

1. **Cárcel → Salida (`edge_kind = JAIL_EXIT`)**:
   - `adj["JAIL_RED"] = [Edge("TRACK_00", {RED}, JAIL_EXIT)]`
   - `adj["JAIL_YELLOW"] = [Edge("TRACK_17", {YELLOW}, JAIL_EXIT)]`
   - `adj["JAIL_BLUE"] = [Edge("TRACK_34", {BLUE}, JAIL_EXIT)]`
   - `adj["JAIL_GREEN"] = [Edge("TRACK_51", {GREEN}, JAIL_EXIT)]`
2. **Anillo externo común (`edge_kind = NORMAL` / `HOME_ENTRY`)**:
   - Para nodos sin bifurcación ($i \notin \{12, 29, 46, 63\}$):
     `adj[TRACK_i] = [Edge(TRACK_{(i+1) % 68}, ALL_COLORS, NORMAL)]`
   - Para los 4 nodos `SEGURO` de punta (bifurcación condicionada por color):
     - `adj["TRACK_63"] = [Edge("HOME_RED_0", {RED}, HOME_ENTRY), Edge("TRACK_64", {YELLOW, BLUE, GREEN}, NORMAL)]`
     - `adj["TRACK_12"] = [Edge("HOME_YELLOW_0", {YELLOW}, HOME_ENTRY), Edge("TRACK_13", {RED, BLUE, GREEN}, NORMAL)]`
     - `adj["TRACK_29"] = [Edge("HOME_BLUE_0", {BLUE}, HOME_ENTRY), Edge("TRACK_30", {RED, YELLOW, GREEN}, NORMAL)]`
     - `adj["TRACK_46"] = [Edge("HOME_GREEN_0", {GREEN}, HOME_ENTRY), Edge("TRACK_47", {RED, YELLOW, BLUE}, NORMAL)]`
3. **Pasillos hacia la victoria (`edge_kind = HOME_STEP` / `GOAL_ENTRY`)**:
   - Para cada color $c$:
     - `adj["HOME_<c>_j"] = [Edge("HOME_<c>_{j+1}", {c}, HOME_STEP)]` para $j \in [0..5]$
     - `adj["HOME_<c>_6"] = [Edge("META", {c}, GOAL_ENTRY)]`
4. **Nodo sumidero central**:
   - `adj["META"] = []`

> **Propiedad determinista**: Para todo nodo $u \neq \text{META}$ y todo color $c$, existe exactamente una única arista saliente aplicable en movimiento normal (`NORMAL` / `HOME_ENTRY` / `HOME_STEP` / `GOAL_ENTRY`). Cada ficha recorre exactamente **71 pasos** desde su `SALIDA` hasta `META` (`63` sobre el anillo externo + `7` por su pasillo + `1` hacia `META`). Si un movimiento de $k$ pasos excede a `META` (no hay arista saliente desde `META`), el movimiento es ilegal por conteo exacto (`RF-06`).

---

## 2. Entidades del Dominio y Atributos

### 2.1. `PlayerAccount` (Persistente — `RF-01`, `RF-13`, `RNF-01`)

| Campo | Tipo | Restricciones | Descripción |
|---|---|---|---|
| `user_id` | `str` (UUID) | PK, inmutable | Identificador interno único |
| `username` | `str` | Único insensible a mayúsculas (comparado en minúsculas sin espacios externos), `3..24` chars `[a-zA-Z0-9_-]` | Nombre visible de jugador |
| `password_hash` | `str` | PBKDF2-HMAC-SHA256 hex (`310_000` iteraciones) sobre contraseña de `6..128` chars, no nulo | Hash criptográfico irreversible |
| `password_salt` | `str` | Hex de 16 bytes aleatorios por usuario | Salt criptográfico único |
| `matches_played` | `int` | `>= 0`, default `0` | Total histórico de partidas concluidas |
| `matches_won` | `int` | `>= 0`, `<= matches_played`, default `0` | Total histórico de partidas ganadas |
| `created_at_ms` | `int` | Epoch UTC ms | Fecha de creación |

### 2.2. `ClientSession` (En memoria del servidor — vinculada a hilo/socket)

| Campo | Tipo | Restricciones | Descripción |
|---|---|---|---|
| `session_token` | `str` | Aleatorio CSPRNG (`secrets.token_urlsafe(32)`), único | Token de sesión devuelto tras login (`unicast`) |
| `user_id` | `str` | FK → `PlayerAccount.user_id` | Usuario autenticado |
| `username` | `str` | No vacío | Nombre cacheado en sesión |
| `socket_id` | `str` | Único por conexión activa | Canal para enrutamiento `unicast` |
| `clock_offset_ms` | `int` | Default `0`, actualizado por Berkeley (`RF-03`) | Desfase calculado frente al reloj sincronizado |
| `last_seen_ms` | `int` | Epoch ms | Última actividad observada |

### 2.3. `GameRoom` (Singleton en memoria: `room_id = "global"` — `RF-02`, `RF-03`, `RF-04`)

| Campo | Tipo | Restricciones | Descripción |
|---|---|---|---|
| `room_id` | `str` | Constante `"global"` | Identificador de la sala única |
| `status` | `RoomStatus` | `WAITING \| SYNCING \| INITIAL_ROLL \| IN_PROGRESS \| FINISHED` | Estado global de la sala |
| `host_user_id` | `str \| None` | Debe existir entre participantes humanos conectados | Anfitrión con permiso de Bots e inicio |
| `participants` | `list[Participant]` | Longitud `0..4`, colores únicos | Participantes humanos y Bots en orden de llegada |
| `turn_order` | `list[str]` | `participant_id` en orden `RED → YELLOW → BLUE → GREEN` | Orden de rotación hacia la derecha |
| `active_turn_index` | `int` | `0 <= idx < len(turn_order)` cuando `IN_PROGRESS` | Índice del participante con semáforo activo |
| `turn_phase` | `TurnPhase` | `WAIT_INITIAL_ROLL \| WAIT_ROLL \| WAIT_ACTION \| WAIT_CROWN_CHOICE` | Subestado del turno actual |
| `turn_deadline_ms` | `int \| None` | `now_synced + 60_000` en turnos de humano | Límite de 60s (`FR-004`) |
| `initial_rolls` | `dict[str, int]` | Suma de 2 dados por participante (incluye desempates) | Desempate del primer turno (`RF-04`) |
| `pending_dice` | `tuple[int, int] \| None` | Valores `[1..6, 1..6]` | Dados vigentes del turno actual |
| `consecutive_pairs` | `int` | `0..3` | Pares consecutivos en el turno actual (`RF-07`) |
| `jail_attempts_left` | `int` | `0..3` | Intentos restantes cuando las 4 fichas están en cárcel (`RF-05`) |
| `synced_epoch_offset_ms` | `int` | Calculado al iniciar partida | Referencia de reloj común tras Berkeley |
| `match_id` | `str \| None` | UUID al iniciar partida | Identificador de la partida en curso |
| `started_at_ms` | `int \| None` | Epoch sincronizado | Marca temporal de inicio |

### 2.4. `Participant` & `Token`

**`Participant`**:
- `participant_id: str` (para humanos: `user_id`; para Bots: `bot_<color>` o UUID corto)
- `display_name: str` (para Bots: p. ej. `"Bot Rojo"`, `"Bot Amarillo"`, etc.)
- `is_bot: bool`
- `color: PlayerColor` (`RED | YELLOW | BLUE | GREEN`, único en la sala; nullable solo mientras un humano aún no selecciona color en `WAITING`)
- `connection_status: ConnectionStatus` (`CONNECTED | DISCONNECTED`)
- `tokens: list[Token]` (exactamente 4 fichas `token_id: 0..3`)

**`Token`**:
- `token_id: int` (`0..3`)
- `owner_color: PlayerColor`
- `node_id: str` (ID válido en $V$: inicialmente `JAIL_<COLOR>`)
- `steps_from_salida: int` (`-1` si en cárcel; `0..70` en recorrido; `71` si en `META`)
- `is_finished: bool` (`node_id == "META"`)

### 2.5. `MoveRecommendation` (`RF-11`)

- `recommendation_id: str`
- `participant_id: str`
- `dice: tuple[int, int]`
- `action_kind: ActionKind` (`JAIL_EXIT_ALL | JAIL_EXIT_ONE_AND_MOVE | MOVE_SUM | MOVE_SPLIT | MOVE_SINGLE | CROWN | PASS`)
- `moves: list[PlannedStep]` (`token_id`, `from_node`, `to_node`, `steps`)
- `justification: str` (texto claro en español explicando la razón táctica)
- `score: float` (puntaje heurístico interno; opcional omitirlo o mostrarlo en explicación)

### 2.6. `MatchRecord` & `MatchParticipantRecord` (Persistente — `RF-10`, `RF-13`)

**`MatchRecord`**:
- `match_id: str` (PK, UUID)
- `started_at_ms: int`
- `ended_at_ms: int`
- `winner_user_id: str | None` (nulo si ganó un Bot, pero `winner_name` siempre presente)
- `winner_name: str`
- `winner_color: PlayerColor`
- `finish_reason: FinishReason` (`FOUR_TOKENS_META | DEFAULT_DISCONNECT`)

**`MatchParticipantRecord`**:
- `match_id: str` (FK → `MatchRecord.match_id`)
- `user_id: str | None` (FK → `PlayerAccount.user_id`, nulo si Bot)
- `display_name: str`
- `color: PlayerColor`
- `is_bot: bool`
- `tokens_in_meta: int` (`0..4`)
- `captures_made: int` (`>= 0`)
- `final_status: ParticipantOutcome` (`WON | LOST | DISCONNECTED`)

**Límites de consulta estadística (`RF-13`)**:
- Historial personal (`personal_history`): hasta las **últimas 10** partidas concluidas del usuario ordenadas de la más reciente a la más antigua (`ended_at_ms DESC`).
- Clasificación global (`leaderboard`): **Top 10** cuentas con mayor `matches_won` (desempatando por mayor `win_rate_pct` y luego `matches_played`).

---

## 3. Reglas de Validación y Máquinas de Estado

### 3.1. Ciclo de Vida de `GameRoom`

```text
[WAITING] --(host pulsa iniciar con 2..4 participantes y colores únicos)--> [SYNCING]
[SYNCING] --(Berkeley completado o timeout 1.5s)--> [INITIAL_ROLL]
[INITIAL_ROLL] --(ganador único de mayor dado)--> [IN_PROGRESS]
[IN_PROGRESS] --(4 fichas en META de 1 jugador O queda 1 activo tras desconexión)--> [FINISHED]
[FINISHED] --(persistencia completada + limpieza de sala)--> [WAITING]
```

### 3.2. Reglas de Validación de Movimiento (`FR-004`..`FR-008`)

1. **Bloqueo de ingreso (`RF-02`)**: Si `status != WAITING` (y también si `len(connected_humans + bots) == 4` en `WAITING`), cualquier nuevo intento de unión a la sala responde `unicast` con error `ROOM_LOCKED` o `ROOM_FULL`.
2. **Permiso de turno / Semaforización (`RF-04`)**: Solo el `participant_id == turn_order[active_turn_index]` puede enviar `match.roll_dice`, `match.move_token`, `match.jail_choice` o `match.crown_token`. Cualquier otro cliente recibe `unicast` `NOT_YOUR_TURN`.
3. **Límite de 60s (`FR-004`)**: Al habilitar `turn_phase` para un humano, el servidor programa un `TurnTimer` a 60s. Si expira antes de completarse el turno, el servidor **cancela/limpia la jugada pendiente sin mover fichas**, incrementa/rota `active_turn_index` hacia la derecha y difunde `match.turn_changed` (`reason = "TIMEOUT"`).
4. **Salida de cárcel (`FR-005`)**:
   - Contando `in_jail = sum(t.node_id.startswith("JAIL_") for t in participant.tokens)` y `in_play = sum(t.steps_from_salida >= 0 and t.node_id != "META" for t in participant.tokens)`:
   - `in_jail > 0 and in_play == 0`: cuando todas las fichas activas restantes del jugador están en la cárcel (ej. las 4 fichas en cárcel, o 3 en META y 1 en cárcel), dispone de hasta 3 intentos por turno (`jail_attempts_left = 3`). Si `d1 == d2`, salen las fichas disponibles a `SALIDA_<color>` (reseteando `steps_from_salida = 0`). El primer par obtenido para salir de la cárcel la primera vez al iniciar la partida NO CUENTA para la racha de pares hacia la coronación (`consecutive_pairs = 0`), pero repite turno (`WAIT_ROLL`) para comenzar a mover en el tablero. Si los 3 intentos fallan sin pares, pasa el turno.
   - `in_jail == 1 and in_play >= 1`: al obtener pares (`d1 == d2`), el jugador saca la ficha de la cárcel a `SALIDA_<color>` y utiliza el valor del otro dado para mover cualquier otra ficha ya en juego en el tablero (`EXIT_ONE_AND_MOVE`), conservando el turno (`WAIT_ROLL`) por pares.
   - `in_jail >= 2`: al obtener pares (`d1 == d2`), la salida de fichas a `SALIDA_<color>` consume ambos dados (`EXIT_ALL`), concluyendo las jugadas de fichas del turno y conservando el turno para volver a lanzar dados (`WAIT_ROLL`) por pares.
5. **Movimiento regular, dados y captura (`FR-006`, `FR-008`)**:
   - **Tirada de 1 solo dado en recta final**: Cuando al jugador le queda 1 sola ficha en juego (`tokens_in_meta == 3`) y esta se encuentra a $\le 6$ casillas de coronar (`steps_from_salida >= 65`), el servidor lanza un solo dado (`dice: [d]`), avanzando exactamente $d$ pasos si no excede META ($steps + d \le 71$), o perdiendo el turno si se pasa.
   - Con 2 dados lanzados (`d1`, `d2`):
     - **Obligación de ambos dados**: El jugador está obligado a utilizar el valor de ambos dados (`MOVE_SUM` o `MOVE_SPLIT`) siempre que exista una combinación legal para hacerlo. No es permitido mover un solo dado voluntariamente si la suma o división es legal.
     - Opción suma (`MOVE_SUM`): 1 ficha avanza `d1 + d2` aristas en el grafo (`steps_from_salida + d1 + d2 <= 71`). Solo se evalúa captura en el nodo destino final.
     - Opción dividida (`MOVE_SPLIT`): ficha A avanza `d1` aristas y ficha B (`A != B`) avanza `d2` aristas (ambas `<= 71`). Se evalúa captura únicamente en el nodo destino final de A y en el nodo destino final de B.
     - **Excepción de exceso a META (`MOVE_SINGLE`)**: Si una ficha está cerca de meta y la suma `d1 + d2` sobrepasa la meta (`steps + d1 + d2 > 71`), y no existe otra ficha que pueda absorber el segundo dado, se permite mover un solo dado (`d1` o `d2`) que no sobrepase la meta ($steps + d_i \le 71$), perdiéndose el segundo dado. Si ambos dados por separado se pasan de meta, se pierde el turno (`NO_LEGAL_MOVES`).
   - Captura en nodo destino $v$: si `v.node_type == ORDINARY`, todas las fichas con `owner_color != active_color` actualmente en $v$ vuelven a su `JAIL_<owner_color>` (`steps_from_salida = -1`). Si `v.node_type in {SALIDA, SEGURO, HOME_LANE, META}`, no hay captura ante avances por el tablero.
   - **Excepción de captura en Salida**: Cuando el jugador sale de la cárcel hacia `SALIDA_<active_color>` (ya sea por `JAIL_EXIT_ALL` o la ficha que sale en `JAIL_EXIT_ONE_AND_MOVE`), captura automáticamente a **todas** las fichas rivales ubicadas en dicha casilla de Salida en ese instante, enviándolas a su respectiva cárcel. Si el dueño simplemente cae o pasa por su Salida avanzando normalmente, no captura.
   - No hay bloqueos de paso en ninguna casilla.
6. **3 Pares Consecutivos y Coronación al Cielo (`RF-07`)**:
   - Cuando `consecutive_pairs == 3`, el servidor pasa `turn_phase = WAIT_CROWN_CHOICE` y permite al jugador elegir una ficha no finalizada para moverla directamente a `META` (`steps_from_salida = 71`). Tras coronar la ficha, **no se pasa al siguiente turno**: el jugador conserva el turno por haber obtenido pares (`reason = "PAIRS_RETAIN"`, `turn_phase = "WAIT_ROLL"`), el contador de pares para salir al cielo se reinicia a 0 (`consecutive_pairs = 0`) y el jugador continúa lanzando dados; si acumula 6, 9 o 12 pares seguidos, puede seguir sacando fichas directamente a la meta.
7. **Desconexión abrupta (`RF-09`, `RNF-02`)**:
   - Si ocurre en `WAITING`: se retira al jugador de la sala; si era el anfitrión, se reasigna `host_user_id` al siguiente humano conectado en orden de llegada.
   - Si ocurre en `INITIAL_ROLL` o `IN_PROGRESS`: todas sus fichas se retiran del tablero (`connection_status = DISCONNECTED`), se recalcula la lista activa, si quedan `== 1` jugador activo se declara ganador por defecto (`FINISH_REASON = DEFAULT_DISCONNECT`), y si era el jugador en turno se libera el turno inmediatamente y avanza hacia el siguiente activo.
