# Especificación de Modificaciones a Reglas de Juego y Contratos de Eventos
**Proyecto**: Parqués Distribuido  
**Fecha de actualización**: 2026-11-30  
**Propósito**: Documentar formalmente las correcciones y precisiones a las reglas tradicionales del Parqués Colombiano y sus implicaciones directas en la capa de contratos WebSocket, el motor de reglas del backend (Python) y el cliente interactivo (React + TypeScript).

---

## 1. Resumen Ejecutivo de Modificaciones

| # | Área / Regla | Comportamiento Inicial (Contratos v1) | Comportamiento Corregido (Reglas Parqués Colombiano) |
|---|---|---|---|
| **1** | **Captura en Casilla de Salida** | Casilla de salida 100% inmune (`isSafeNode`). Nunca había capturas en salida. | **Excepción fundamental**: La salida es segura para avances ordinarios por el tablero, pero **cuando el dueño de la salida sale de la cárcel con pares, captura automáticamente a todas las fichas rivales** que estén en su salida en ese momento. |
| **2** | **Intentos en Cárcel (3 tiros)** | 3 intentos únicamente si el jugador tenía exactamente 4 fichas en cárcel (`in_jail == 4`). | **3 intentos** siempre que **todas las fichas activas no coronadas estén en cárcel** (`in_play == 0 && in_jail > 0`), por ejemplo con 3 fichas en cielo/meta y 1 en cárcel. |
| **3** | **Salida de Cárcel con 1 Ficha vs. 2+ Fichas** | Al pulsar la cárcel con 1 ficha se disparaba `EXIT_ALL`, terminando la fase de movimiento sin usar el segundo dado. | Con 1 ficha en cárcel y fichas en juego, salir de cárcel consume 1 dado y **deja disponible el segundo dado para mover cualquier otra ficha en el tablero** (`EXIT_ONE_AND_MOVE`). Con 2+ fichas, salir consume ambos dados (`EXIT_ALL`) y concluye el movimiento. |
| **4** | **3 Pares Consecutivos y Coronación** | Coronar una ficha pasaba el turno al siguiente jugador (`reason = "NORMAL"`). | **No pasa el turno**: al coronar por 3 pares, el jugador conserva el turno (`reason = "PAIRS_RETAIN"`), el contador de pares se reinicia a 0 y sigue lanzando. Si logra 6, 9 o 12 pares seguidos, puede seguir coronando fichas. |
| **5** | **Interfaz del Tablero (UX)** | Píldora flotante `"Primer dado (+X) aplicado..."` sobre el borde inferior del SVG tapando casillas. | Se elimina la píldora flotante del tablero para no tapar casillas. El botón "Deshacer movimiento" se ubica en el panel lateral de controles y atajo con `Escape`. |
| **6** | **Obligación de ambos dados y Exceso a META** | Se permitía seleccionar y mover un solo dado voluntariamente aunque la suma fuera legal. | **Forzado a mover ambos dados** si es legalmente posible (`MOVE_SUM` o `MOVE_SPLIT`). **Excepción**: Si la suma se pasa de `META`, se autoriza usar un solo dado que entre o se acerque sin pasarse (`MOVE_SINGLE`), perdiéndose el otro dado. |
| **7** | **Tirada de 1 solo dado en Recta Final (Schema Change)** | El esquema exigía estrictamente 2 dados (`minItems: 2, maxItems: 2`). | **Modificación en esquema JSON**: `"minItems": 1, "maxItems": 2` en `dice` de `match.dice_rolled` y `match.move_recommendation`. Aplica cuando quedan 3 fichas en `META` y la última está a $\le 6$ casillas de coronar. |
| **8** | **Primer par para salir de cárcel la primera vez** | Se contabilizaba como 1er par de la racha hacia la meta (`consecutive_pairs = 1`). | **NO CUENTA para los 3 pares seguidos hacia la meta**: el par de apertura inicial solo libera las 4 fichas a Salida (`consecutive_pairs = 0`). La racha hacia la meta se acumula a partir de los tiros siguientes con fichas en juego. |

---

## 2. Detalle de Cambios a las Reglas de Negocio

### 2.1. Regla de Salida y Excepción de Salida de Cárcel (Captura en Salida)
- **Regla general de Seguro**:
  - Las casillas de Salida (`TRACK_00` para Rojo, `TRACK_17` para Amarillo, `TRACK_34` para Azul y `TRACK_51` para Verde) pertenecen a la categoría de casillas con seguro contra avances normales.
  - Si cualquier jugador (incluso el dueño de la salida) cae en esa casilla o pasa por ella avanzando mediante dados regulares a lo largo del tablero, **no puede capturar** a ninguna ficha rival presente allí. Las fichas de distintos jugadores coexisten pacíficamente en la salida ante avances normales.
- **Excepción crítica por Salida de Cárcel**:
  - Cuando el dueño del color correspondiente a esa casilla de Salida obtiene pares y saca fichas de su cárcel (mediante `JAIL_EXIT_ALL` o la ficha que sale en `JAIL_EXIT_ONE_AND_MOVE`), el acto de salir de la cárcel otorga el **derecho automático de capturar a todas las fichas rivales** que estén ocupando su casilla de salida en ese instante.
  - **Múltiples rivales**: Si en la casilla de salida hay varias fichas rivales (por ejemplo, 2 amarillas y 1 azul en la salida roja), el jugador que sale de la cárcel se come a **todas** las fichas rivales simultáneamente, enviándolas de regreso a sus respectivas cárceles.
  - **Ajuste en Backend**: La función `applyJailExitCaptures(actor_id, salida_node_id)` debe ejecutarse en el servicio de partidas tanto para `JAIL_EXIT_ALL` como para la salida de ficha de `JAIL_EXIT_ONE_AND_MOVE`, poblando el arreglo `captures` del evento `match.board_updated` e incrementando `captures_made` del actor.

### 2.2. Tres Intentos de Salida de Cárcel con Fichas en el Cielo/Meta
- **Condición**: Un jugador no tiene fichas en el recorrido del tablero (`on_board == 0`), pero tiene fichas en la cárcel (`in_jail > 0`).
  - Ejemplo común: El jugador ya coronó 3 fichas en el cielo/meta (`node_id == 'META'`) y su cuarta ficha fue enviada a la cárcel.
- **Comportamiento**:
  - Como el jugador no tiene ningún movimiento legal posible en el tablero sin sacar pares de la cárcel, dispone de **hasta 3 intentos de lanzamiento de dados en su turno** (`jail_attempts_left = 3`, 2, 1, 0).
  - En cada tiro sin pares, `jail_attempts_left` se reduce en 1 y se conserva `turn_phase = 'WAIT_ROLL'`.
  - Solo cuando `jail_attempts_left == 0` (tras fallar los 3 tiros) se rota el turno al siguiente jugador con `match.turn_changed` (`reason = 'NO_LEGAL_MOVES'`).
  - Si en cualquiera de los 3 intentos saca pares, sale de la cárcel a su casilla de Salida y conserva el turno por haber sacado pares (`reason = 'PAIRS_RETAIN'`).

### 2.3. Salida de Cárcel con 1 Ficha vs. 2 o más Fichas
- **Caso 1: 1 Ficha en Cárcel y Fichas en Juego**:
  - Si un jugador tiene 1 ficha en la cárcel y 1 o más fichas en juego en el tablero y saca pares, la acción legal correspondiente es `JAIL_EXIT_ONE_AND_MOVE`.
  - La ficha en cárcel sale a `SALIDA_<color>` consumiendo el primer dado.
  - El valor del segundo dado (que es igual al primero por ser par) queda libre para ser aplicado sobre **cualquier otra ficha en juego** del participante en el tablero.
  - En el cliente web: hacer clic en la cárcel no concluye el turno; preselecciona la salida de la ficha a Salida y resalta los destinos válidos para mover la segunda ficha.
- **Caso 2: 2 o más Fichas en Cárcel**:
  - Si el jugador tiene 2 o más fichas en la cárcel (ej. 2, 3 o 4) y saca pares, la salida consume ambos dados a la Salida (`JAIL_EXIT_ALL`).
  - En este caso, **sí se da por concluido el movimiento de fichas al salir**, conservando el turno para volver a lanzar los dados por pares.
- **Caso 3: 1 Ficha en Cárcel y 0 Fichas en Juego (3 en cielo)**:
  - Al no haber fichas en el tablero para mover, la salida de la única ficha a Salida concluye el movimiento y permite volver a lanzar dados por el par.

### 2.4. Tres Pares Consecutivos y Coronación al Cielo sin Pérdida de Turno
- **Primer par para salir de la cárcel inicial NO cuenta**:
  - El par obtenido para salir de la cárcel por primera vez al iniciar la partida (liberar las 4 fichas a Salida) no cuenta para la racha de 3 pares seguidos para coronar al cielo (`consecutive_pairs` permanece en 0).
  - El jugador conserva el turno por haber sacado pares (`reason = 'PAIRS_RETAIN'`), pero el conteo hacia la meta comenzará a acumularse únicamente a partir de sus siguientes lanzamientos con fichas en juego.
- **Comportamiento al alcanzar 3 pares**:
  - Al obtener el tercer par consecutivo en el mismo turno, `turn_phase` pasa a `WAIT_CROWN_CHOICE`.
  - El jugador selecciona cualquier ficha no coronada para enviarla directamente a `META`.
- **Comportamiento posterior a la coronación**:
  - **No se pasa al siguiente turno**.
  - Por haber sacado pares, el jugador conserva el turno (`reason = 'PAIRS_RETAIN'`, `turn_phase = 'WAIT_ROLL'`).
  - El contador de pares consecutivos se reinicia a cero (`consecutive_pairs = 0`).
  - El jugador lanza nuevamente los dados. Si vuelve a sacar pares consecutivamente (completando 6, 9 o 12 pares seguidos en la misma racha), el sistema vuelve a activar `WAIT_CROWN_CHOICE`, permitiéndole coronar fichas adicionales al cielo y seguir jugando.

### 2.5. Obligación de Usar Ambos Dados y Excepción de Exceso a META
- **Regla general de forzado**:
  - En el Parqués colombiano no es legal "desperdiciar" un dado voluntariamente por conveniencia táctica (ej. para no salir de un seguro).
  - Si el jugador tiene una sola ficha en juego y la suma `d1 + d2` es legal sin sobrepasar `META`, **está forzado a mover ambos dados** (`MOVE_SUM`).
  - Si el jugador tiene varias fichas y puede mover ambas fichas con cada dado, está forzado a usar ambos dados (`MOVE_SPLIT` o `MOVE_SUM`).
- **Excepción 1: Exceso al entrar a META**:
  - Si una ficha está cerca de meta y la suma `d1 + d2` sobrepasa la meta (`steps + d1 + d2 > 71`), no está obligada a mover ambos dados.
  - Se permite utilizar el valor de un solo dado (`d1` o `d2`) si este permite entrar exactamente a `META` o acercarse sin pasarse (`MOVE_SINGLE`), perdiéndose el valor del segundo dado.
  - Si ambos dados por separado se pasan de meta y no hay otra ficha para mover en el tablero, el jugador pierde el turno (`NO_LEGAL_MOVES`).
- **Excepción 2: Pares con 3 fichas en cárcel y 1 en tablero**:
  - Si se obtienen pares, la prioridad/opción principal es sacar fichas de la cárcel (`JAIL_EXIT_ALL`). Solo si no se sacan pares, la única ficha en el tablero está obligada a mover ambos dados con la suma.

### 2.6. Tirada de Un Solo Dado en la Recta Final con la Última Ficha
- **Condición estricta**:
  - Aplica **únicamente** cuando se cumplen simultáneamente dos condiciones:
    1. Queda exactamente **1 sola ficha en juego** (las otras 3 fichas ya están coronadas en `META`, `tokens_in_meta == 3`).
    2. Esa última ficha se encuentra en la **recta final a 6 o menos casillas de coronar** (`71 - steps_from_salida <= 6`, es decir `steps_from_salida >= 65`, correspondiente a las casillas `HOME_<color>_1` hasta `HOME_<color>_6`).
- **Fundamentación matemática y equilibrio de juego**:
  - Si se obligara a usar la suma de dos dados sin excepción, sería matemáticamente imposible coronar cuando la ficha está a 1 casilla de meta (la suma mínima de 2 dados es 2).
  - Si se lanzaran 2 dados permitiendo descartar el sobrante, la probabilidad de sacar el número exacto subiría a $11/36 \approx 30.6\%$, otorgando una ventaja desmedida frente al juego limpio.
  - Lanzar **un solo dado** (`dice: [d]`) resuelve el problema de forma impecable: la probabilidad de coronar es exactamente $1/6 \approx 16.7\%$, evitando el bloqueo y manteniendo la emoción de la partida.
- **Comportamiento**:
  - El servidor genera 1 solo dado `d in [1..6]`.
  - Si `steps + d == 71`: entra exactamente a `META` y el participante gana la partida (`FOUR_TOKENS_META`).
  - Si `steps + d < 71`: avanza $d$ casillas hacia la meta.
  - Si `steps + d > 71`: se pasa de la meta, no puede mover y pasa el turno (`NO_LEGAL_MOVES`). No existen pares al tirar un solo dado (`is_pair = false`).

---

## 3. Impacto en Contratos WebSocket y Esquemas

### 3.1. Evento `match.board_updated`
- **Cambio**: El campo `captures` ahora puede contener registros de captura cuando `action_kind == "JAIL_EXIT_ALL"` o `"JAIL_EXIT_ONE_AND_MOVE"` si había fichas rivales en la casilla de salida del actor:
```json
{
  "event": "match.board_updated",
  "delivery": "broadcast",
  "timestamp_ms": 1795980005000,
  "room_id": "global",
  "payload": {
    "actor_participant_id": "u-1",
    "is_bot": false,
    "action_kind": "JAIL_EXIT_ALL",
    "moved_tokens": [
      {
        "participant_id": "u-1",
        "token_id": 0,
        "color": "RED",
        "from_node_id": "JAIL_RED",
        "to_node_id": "TRACK_00",
        "steps_from_salida": 0
      }
    ],
    "captures": [
      {
        "victim_participant_id": "u-2",
        "victim_token_id": 0,
        "victim_color": "YELLOW",
        "sent_from_node_id": "TRACK_00",
        "sent_to_node_id": "JAIL_YELLOW"
      },
      {
        "victim_participant_id": "u-3",
        "victim_token_id": 1,
        "victim_color": "BLUE",
        "sent_from_node_id": "TRACK_00",
        "sent_to_node_id": "JAIL_BLUE"
      }
    ],
    "tokens_snapshot": [ ... ],
    "notice_text": "¡Ana salió de la cárcel y capturó 2 ficha(s) rival(es) en su salida!"
  }
}
```

### 3.2. Evento `match.turn_changed` tras Coronación por 3 Pares
- **Cambio**: Al recibir `match.crown_token`, el backend no debe emitir `reason: "NORMAL"` hacia el siguiente jugador, sino `reason: "PAIRS_RETAIN"` manteniendo a `active_participant_id` igual al jugador que coronó y reseteando `consecutive_pairs` a `0`:
```json
{
  "event": "match.turn_changed",
  "delivery": "broadcast",
  "timestamp_ms": 1795980006000,
  "room_id": "global",
  "payload": {
    "active_participant_id": "u-1",
    "active_color": "RED",
    "turn_phase": "WAIT_ROLL",
    "turn_deadline_ms": 1795980066000,
    "jail_attempts_left": 3,
    "consecutive_pairs": 0,
    "reason": "PAIRS_RETAIN",
    "notice_text": "Turno de Ana. ¡Conserva el turno por pares!"
  }
}
```

### 3.3. Evento `match.dice_rolled` ante 3 intentos en cárcel
- **Cambio**: Cuando todas las fichas en juego están en cárcel (`on_board == 0 && in_jail > 0`), si el jugador saca dados sin pares (`d1 != d2`), se decrementa `jail_attempts_left` y se conserva `turn_phase: "WAIT_ROLL"` hasta que `jail_attempts_left == 0`:
```json
{
  "event": "match.dice_rolled",
  "delivery": "broadcast",
  "timestamp_ms": 1795980007000,
  "room_id": "global",
  "payload": {
    "participant_id": "u-1",
    "is_bot": false,
    "dice": [5, 2],
    "is_pair": false,
    "consecutive_pairs": 0,
    "jail_attempts_left": 2,
    "has_legal_moves": false,
    "turn_phase": "WAIT_ROLL",
    "notice_text": "Ana sacó 5-2 sin pares (quedan 2 intentos)."
  }
}
```

### 3.4. Modificación al Esquema JSON (`events.schema.json`): Array `dice` de 1 a 2 elementos
- **Cambio crítico en esquema**:
  - En `contracts/events.schema.json`, el atributo `dice` en `match.dice_rolled` y `match.move_recommendation` se actualizó de:
    `"minItems": 2, "maxItems": 2`
    a:
    `"minItems": 1, "maxItems": 2`
  - Esto permite la transmisión formal de tiradas de un solo dado `[d]` cuando la última ficha está en la recta final ($\le 6$ casillas de meta).
  - Nota: `match.initial_roll_result` se mantiene en exactamente 2 dados (`minItems: 2, maxItems: 2`) ya que la tirada inicial siempre se realiza con 2 dados.

**Ejemplo de payload con 1 solo dado (`match.dice_rolled`)**:
```json
{
  "event": "match.dice_rolled",
  "delivery": "broadcast",
  "timestamp_ms": 1795980008000,
  "room_id": "global",
  "payload": {
    "participant_id": "u-1",
    "is_bot": false,
    "dice": [4],
    "is_pair": false,
    "consecutive_pairs": 0,
    "jail_attempts_left": 3,
    "has_legal_moves": true,
    "turn_phase": "WAIT_ACTION",
    "notice_text": "¡Sacaste el número exacto para coronar en la meta!"
  }
}
```

**Ejemplo de recomendación con 1 solo dado (`match.move_recommendation`)**:
```json
{
  "event": "match.move_recommendation",
  "delivery": "unicast",
  "timestamp_ms": 1795980008010,
  "room_id": "global",
  "payload": {
    "recommendation_id": "rec-single-1",
    "dice": [4],
    "action_kind": "MOVE_SINGLE",
    "suggested_moves": [
      {
        "token_id": 3,
        "from_node_id": "HOME_RED_3",
        "to_node_id": "META",
        "steps": 4
      }
    ],
    "justification": "Lleva tu última ficha directamente a la meta para ganar la partida."
  }
}
```

---

## 4. Guía de Implementación para el Backend (Python)

Cuando se implemente el motor de reglas en `backend/src/domain/rules_engine.py` y `backend/src/services/match_service.py`:

1. **En `rules_engine.py`**:
   - `apply_captures(board, mover_id, target_node, is_jail_exit=False)`:
     - Si `is_jail_exit == True` y `target_node == SALIDA_NODE[mover_color]`: capturar a **todas** las fichas rivales presentes en dicha casilla y enviarlas a sus respectivas cárceles.
     - Si `is_jail_exit == False`: Si `target_node in SAFE_NODES` (incluyendo cualquier casilla de salida), retornar lista vacía de capturas (`[]`).
     - Si `target_node` es una casilla ordinaria: capturar todas las fichas rivales presentes.
   - `validate_moves(participant, pending_dice, moves)`:
     - Si `len(pending_dice) == 1`: validar que `len(moves) == 1`, que corresponda a la última ficha en juego en recta final y que avance exactamente `pending_dice[0]` pasos.
     - Si `len(pending_dice) == 2`:
       - Si `len(moves) == 2`: validar división legal (`MOVE_SPLIT`) con dos fichas distintas en juego.
       - Si `len(moves) == 1`:
         - Verificar si la suma `d1 + d2` es legal sin pasarse de `META`. Si es legal y no hay otra ficha para mover, **rechazar jugadas de un solo dado con `ILLEGAL_MOVE`**: el jugador está obligado a mover la suma.
         - Solo aceptar `MOVE_SINGLE` con un solo dado si la suma `d1 + d2` sobrepasa la meta (`Exceso al entrar a META`) y ninguna otra ficha puede absorber el segundo dado.
2. **En `turn_manager.py` / `match_service.py`**:
   - Al procesar `match.roll_dice`:
     - Calcular `in_meta = sum(t.is_finished for t in participant.tokens)`.
     - Si `in_meta == 3` y la ficha restante está a $\le 6$ pasos de `META` (`steps_from_salida >= 65`):
       - Generar **1 solo dado** `dice = [random_die()]`.
       - Establecer `is_pair = False`.
       - Evaluar si `steps + dice[0] <= 71`. Si se pasa, `has_legal_moves = False` y avanzar turno (`NO_LEGAL_MOVES`).
     - Si no: generar 2 dados `dice = [random_die(), random_die()]`.
     - Calcular `all_in_jail = in_jail > 0 and on_board == 0`. Si `all_in_jail`, gestionar hasta 3 intentos con `jail_attempts_left`.
   - Al procesar `match.crown_token`:
     - Colocar ficha en `META` (`steps_from_salida = 71`).
     - Si todas las 4 fichas están en `META`: declarar victoria (`FOUR_TOKENS_META`).
     - Si no: `room.consecutive_pairs = 0`, reiniciar timer de 60s y emitir `match.turn_changed` con `reason = "PAIRS_RETAIN"` y `turn_phase = "WAIT_ROLL"`.
   - Al procesar `match.jail_choice`:
     - Si `choice == "EXIT_ALL"`: sacar fichas a Salida, ejecutar `apply_captures(..., is_jail_exit=True)` y conservar turno (`PAIRS_RETAIN`).
     - Si `choice == "EXIT_ONE_AND_MOVE"`: sacar 1 ficha a Salida ejecutando `apply_captures(..., is_jail_exit=True)`, mover la otra ficha ejecutando `apply_captures(..., is_jail_exit=False)` y conservar turno (`PAIRS_RETAIN`).
